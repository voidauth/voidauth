import { exit } from 'node:process'
import { readFileSync } from 'node:fs'
import { booleanString } from './util'
import { logger } from './logger'
import * as psl from 'psl'
import type { ClientResponse } from '@shared/api-response/ClientResponse.js'
import Docker from 'dockerode'
import { clientUpsertValidator } from '@shared/api-request/admin/ClientUpsert'
import { urlFromWildcardHref } from '@shared/url'
import zod from 'zod'
import type { SecureVersion } from 'node:tls'
import { randomBytes } from 'node:crypto'
import { parseDN } from '../ldap/util'
import { CLIENT_DEFAULTS } from '@shared/constants'

// basic config for app
class Config {
  APP_TITLE = 'VoidAuth'
  APP_URL = ''
  APP_PORT: number | string = 3000
  TRUSTED_PROXIES: string | boolean = 'loopback, linklocal, uniquelocal'

  SESSION_DOMAIN?: string

  SIGNUP = false
  SIGNUP_REQUIRES_APPROVAL = true
  EMAIL_VERIFICATION: boolean | null = null
  MFA_REQUIRED: boolean = false
  DISABLE_FILE_UPLOADS: boolean = false
  DISABLE_USER_AVATAR_UPLOADS: boolean = false

  APP_COLOR = '#906bc7'
  APP_FONT = ''

  // Database config
  DB_ADAPTER = 'postgres'
  DB_PASSWORD?: string // checked for validity
  DB_HOST?: string
  DB_PORT?: number
  DB_USER?: string
  DB_NAME?: string
  DB_SSL: boolean = false
  DB_SSL_VERIFICATION: boolean = true

  // Database migration config
  MIGRATE_TO_DB_ADAPTER = 'postgres'
  MIGRATE_TO_DB_PASSWORD?: string
  MIGRATE_TO_DB_HOST?: string
  MIGRATE_TO_DB_PORT?: number
  MIGRATE_TO_DB_USER?: string
  MIGRATE_TO_DB_NAME?: string
  MIGRATE_TO_DB_SSL: boolean = false
  MIGRATE_TO_DB_SSL_VERIFICATION: boolean = true

  // required and checked for validity
  STORAGE_KEY: string = ''

  // Optional
  STORAGE_KEY_SECONDARY?: string
  PASSWORD_STRENGTH = 3
  API_RATELIMIT = 60
  DEFAULT_REDIRECT?: string
  CONTACT_EMAIL?: string
  ADMIN_EMAILS?: number
  DEFAULT_USER_EXPIRES_IN?: number

  // SMTP
  SMTP_HOST?: string
  SMTP_FROM?: string
  SMTP_PORT = 587
  SMTP_SECURE = false
  SMTP_USER?: string
  SMTP_PASS?: string
  SMTP_NOAUTH: boolean = false
  SMTP_IGNORE_CERT: boolean = false
  SMTP_TLS_CIPHERS?: string
  SMTP_TLS_MIN_VERSION?: SecureVersion

  // LDAP
  LDAP_ENABLED: boolean = false
  LDAP_PORT: number = 3890
  LDAP_BASE_DN = 'dc=voidauth'
  LDAP_BIND_DN = 'cn=ldap_bind,dc=voidauth'
  LDAP_BIND_PASSWORD?: string
  LDAP_TLS_CERT_FILE?: string
  LDAP_TLS_KEY_FILE?: string

  DECLARED_CLIENTS = new Map<string, ClientResponse>()
}

const appConfig = new Config()

function assignConfigValue(key: keyof Config, value: string | undefined) {
  switch (key) {
    // positive ints
    case 'SMTP_PORT':
    case 'PASSWORD_STRENGTH':
    case 'API_RATELIMIT':
    case 'LDAP_PORT':
      appConfig[key] = posInt(value) ?? appConfig[key]
      break

    // APP_PORT must be a positive integer or a non-empty string (for unix socket)
    case 'APP_PORT':
      appConfig[key] = posInt(value) ?? (stringOnly(value) || null) ?? appConfig[key]
      break

    case 'ADMIN_EMAILS':
      appConfig[key] = stringDuration(value) ?? posInt(value) ?? (booleanString(value) === false ? null : 3600) ?? appConfig[key]
      break

    case 'DEFAULT_USER_EXPIRES_IN':
      appConfig[key] = stringDuration(value) ?? posInt(value) ?? appConfig[key]
      break

    case 'TRUSTED_PROXIES':
      // Can be a boolean or a string of comma-separated IPs/CIDRs/special values (loopback, linklocal, uniquelocal)
      appConfig[key] = booleanString(value) ?? (value || null) ?? appConfig[key]
      break

    // booleans
    case 'SMTP_SECURE':
    case 'SMTP_NOAUTH':
    case 'SMTP_IGNORE_CERT':
    case 'SIGNUP':
    case 'SIGNUP_REQUIRES_APPROVAL':
    case 'MFA_REQUIRED':
    case 'DISABLE_FILE_UPLOADS':
    case 'DISABLE_USER_AVATAR_UPLOADS':
    case 'DB_SSL':
    case 'DB_SSL_VERIFICATION':
    case 'MIGRATE_TO_DB_SSL':
    case 'MIGRATE_TO_DB_SSL_VERIFICATION':
    case 'LDAP_ENABLED':
      appConfig[key] = booleanString(value) ?? appConfig[key]
      break

    case 'EMAIL_VERIFICATION':
      appConfig[key] = booleanString(value) ?? appConfig[key]
      break

    // non default variables
    case 'SESSION_DOMAIN':
    case 'STORAGE_KEY_SECONDARY':
    case 'DEFAULT_REDIRECT':
    case 'CONTACT_EMAIL':
    case 'DB_HOST':
    case 'DB_PASSWORD':
    case 'DB_NAME':
    case 'DB_USER':
    case 'MIGRATE_TO_DB_PASSWORD':
    case 'MIGRATE_TO_DB_HOST':
    case 'MIGRATE_TO_DB_USER':
    case 'MIGRATE_TO_DB_NAME':
    case 'SMTP_HOST':
    case 'SMTP_FROM':
    case 'SMTP_USER':
    case 'SMTP_PASS':
    case 'SMTP_TLS_CIPHERS':
    case 'LDAP_BIND_PASSWORD':
    case 'LDAP_TLS_CERT_FILE':
    case 'LDAP_TLS_KEY_FILE':
      appConfig[key] = stringOnly(value) ?? appConfig[key]
      break

    case 'SMTP_TLS_MIN_VERSION':
      appConfig[key] = ['TLSv1.3', 'TLSv1.2', 'TLSv1.1', 'TLSv1'].includes(stringOnly(value) as SecureVersion)
        ? value as SecureVersion
        : appConfig[key]
      break

    // non default pos int variables
    case 'DB_PORT':
    case 'MIGRATE_TO_DB_PORT':
      appConfig[key] = posInt(value) ?? appConfig[key]
      break

    case 'DECLARED_CLIENTS':
      break

    // The default case for all string config values
    default:
      appConfig[key] = stringOnly(value) ?? appConfig[key]
      break
  }
}

let dockerConnected: boolean | undefined
async function refreshDeclaredClients() {
  const clients = new Map<string, ClientResponse>()

  try {
    const docker = new Docker()
    // Inspect docker container labels to find OIDC client configs
    const containers = await docker.listContainers()
    for (const { Id } of containers) {
      try {
        const info = await docker.getContainer(Id).inspect()
        if (!info.State.Running || info.Config.Labels['voidauth.enable'] !== 'true') continue

        for (const [rawKey, value] of Object.entries(info.Config.Labels)) {
          const key = rawKey.toLowerCase()
          if (!key.startsWith('voidauth.oidc.')) continue
          const [, , client_id, variable] = key.split('.', 4)
          if (!client_id || !variable) continue
          registerClientVariable(clients, client_id, variable, value, 'label')
        }
      } catch {
        // Ignore individual errors
      }
    }
    // Todo: only replace existing docker label clients here
    if (dockerConnected !== true) {
      // Log that docker is connected
      logger({
        level: 'info',
        message: `Docker socket found and connected.`,
      })
    }
    dockerConnected = true
  } catch {
    if (dockerConnected !== false) {
      // Log that docker is not connected
      logger({
        level: 'info',
        message: `Docker socket not found or not connected.`,
      })
    }
    dockerConnected = false
  }

  // Inspect environment variables to find OIDC client configs
  Object.keys(process.env).forEach((key) => {
    const raw = key.split('_')
    if (raw.length < 3 || raw[0] !== 'OIDC') return

    const parts = [
      raw[0],
      raw[1],
      raw.slice(2).join('_'),
    ]

    const client_id = parts[1]
    const value = process.env[key]
    const variable = parts[2]
    if (client_id === undefined || variable === undefined || value === undefined) return

    registerClientVariable(clients, client_id, variable, value, 'env')
  })

  appConfig.DECLARED_CLIENTS = clients
}

function registerClientVariable(clients: Map<string, ClientResponse>,
  client_id: string,
  variable: string,
  value: string,
  source: 'env' | 'label') {
  // Skip when value is empty
  if (!value) {
    return
  }

  // Helper function to validate client variables
  const validateClientVar = <T, I extends string | string []>(input: I,
    validator: zod.ZodType<T, I | undefined | null>) => {
    const validated = validator.safeParse(input)
    if (validated.error) {
      throw new Error(zod.prettifyError(validated.error))
    }
    return validated.data
  }

  try {
    validateClientVar(client_id, clientUpsertValidator.client_id)

    let client = clients.get(client_id)
    if (!client) {
      client = {
        client_id: client_id,
        ...CLIENT_DEFAULTS,
        groups: [],
        skip_consent: false,
        hide_from_home: false,
        declared: source,
      }
      clients.set(client_id, client)
    }

    value = value.trim()

    // Check that the values are valid, and if so use them
    switch (variable.toUpperCase()) {
      case 'CLIENT_DISPLAY_NAME':
        client.client_name = validateClientVar(value, clientUpsertValidator.client_name)
        break
      case 'CLIENT_HOMEPAGE_URL':
        client.client_uri = validateClientVar(value, clientUpsertValidator.client_uri)
        break
      case 'CLIENT_BACKCHANNEL_LOGOUT_URI':
        client.backchannel_logout_uri = validateClientVar(value, clientUpsertValidator.backchannel_logout_uri)
        break
      case 'CLIENT_LOGO_URL':
        client.logo_uri = validateClientVar(value, clientUpsertValidator.logo_uri)
        break
      case 'CLIENT_SECRET':
        client.client_secret = validateClientVar(value, clientUpsertValidator.client_secret)
        break
      case 'CLIENT_AUTH_METHOD':
        client.token_endpoint_auth_method = validateClientVar(value, clientUpsertValidator.token_endpoint_auth_method)
        break
      case 'CLIENT_GROUPS':
        client.groups = validateClientVar(value.split(',').map(v => v.trim()), clientUpsertValidator.groups)
        break
      case 'CLIENT_REDIRECT_URLS': {
        const uris = validateClientVar(value.split(',').map(v => v.trim()), clientUpsertValidator.redirect_uris)
        // Mirror the admin upsert route: a custom redirect scheme (e.g.
        // myapp://callback) makes the client a native app, and mixing a
        // custom scheme with http is rejected. Declared clients otherwise
        // carry no application_type, defaulting to 'web' at flow time and
        // failing custom-scheme redirect URLs.
        let hasHttpProtocol = false
        let hasCustomProtocol = false
        for (const uri of uris) {
          const protocol = urlFromWildcardHref(uri)?.protocol
          hasHttpProtocol ||= protocol === 'http:'
          hasCustomProtocol ||= (protocol !== 'http:' && protocol !== 'https:')
        }
        if (hasCustomProtocol && hasHttpProtocol) {
          throw new Error('a client cannot mix custom-scheme and http redirect URLs')
        }
        client.redirect_uris = uris
        client.application_type = hasCustomProtocol ? 'native' : 'web'
        break
      }
      case 'CLIENT_RESPONSE_TYPES':
        client.response_types = validateClientVar(value.split(',').map(v => v.trim()), clientUpsertValidator.response_types)
        break
      case 'CLIENT_GRANT_TYPES':
        client.grant_types = validateClientVar(value.split(',').map(v => v.trim()), clientUpsertValidator.grant_types)
        break
      case 'CLIENT_POST_LOGOUT_URLS': {
        const urls = validateClientVar(value, clientUpsertValidator.post_logout_redirect_uri)
        client.post_logout_redirect_uris = urls ? [urls] : undefined
        break
      }
      case 'CLIENT_SKIP_CONSENT':
        client.skip_consent = validateClientVar(value, zod.stringbool())
        break
      case 'CLIENT_REQUIRE_MFA':
        client.require_mfa = validateClientVar(value, zod.stringbool())
        break
      case 'CLIENT_HIDE_FROM_HOME':
        client.hide_from_home = validateClientVar(value, zod.stringbool())
        break
    }
  } catch (e) {
    // Log error then continue. Mask secrets to avoid leaking client secrets in logs.
    const shouldMask = typeof variable === 'string' && ['SECRET', 'KEY'].some(k => variable.toUpperCase().includes(k))
    const loggedValue = shouldMask ? maskString(value) : value

    logger({
      level: 'error',
      message: 'Error processing declared client variable',
      declared_client: {
        client_id,
        source,
        variable,
        value: loggedValue,
      },
      errors: e instanceof Error ? [e] : [{ message: String(e) }],
    })
  }
}

function maskString(input: string | undefined) {
  if (!input) {
    return ''
  }
  return '***'
}

// functions to help format config
function stringOnly(value: unknown): string | null {
  if (typeof value === 'string') {
    return value
  }

  return null
}

function posInt(value: unknown): number | null {
  return typeof value === 'string' && Number.isInteger(Number.parseFloat(value)) && Number.parseInt(value) > 0
    ? Number.parseInt(value)
    : null
}

function stringDuration(durationStr: unknown) {
  if (typeof durationStr !== 'string') {
    return
  }

  // Mapping of time units to their equivalent in seconds
  const unitMap = {
    // Singular and plural forms
    minute: 60,
    hour: 3600,
    day: 86400,
    week: 604800,
    month: 2592000, // Approximating a month as 30 days
    year: 31536000, // Approximating a year as 365 days

    daily: 86400,
  } as const

  // Normalize the input string
  const normalized = durationStr.toLowerCase().trim()

  // Check for direct frequency matches
  if (Object.keys(unitMap).includes(normalized)) {
    return unitMap[normalized as keyof typeof unitMap]
  }

  // Parse numeric durations with units
  const matchNumeric = normalized.match(/(\d+)\s*(minute|hour|day|week|month|year)s?/)
  if (matchNumeric) {
    const [, numberStr, unit] = matchNumeric
    if (numberStr && unit) {
      const number = parseInt(numberStr, 10)

      if (Object.keys(unitMap).includes(unit)) {
        return number * unitMap[unit as keyof typeof unitMap]
      }
    }
  }

  // Parse unit durations directly, or ending with 'ly'
  const matchDirect = normalized.match(/(minute|hour|week|month|year)ly?/)
  if (matchDirect) {
    const [, unit] = matchDirect
    if (unit) {
      if (Object.keys(unitMap).includes(unit)) {
        return unitMap[unit as keyof typeof unitMap]
      }
    }
  }

  return
}

const configKeys = Object.getOwnPropertyNames(appConfig) as (keyof Config)[]

// read from process env vars or the given FILE__
for (const key of configKeys) {
  const envValue = process.env[key]
  const fileEnvKey = `FILE__${key}`
  const fileEnvKeyValue = process.env[fileEnvKey]

  // If both env and file env are set, log error and exit
  if (envValue && fileEnvKeyValue) {
    logger({
      level: 'error',
      message: `Environment variables ${key} and ${fileEnvKey} cannot both be set.`,
    })
    exit(1)
  } else if (fileEnvKeyValue) {
    // If FILE__* is set, must use that file value (do not fallback to regular env var)
    let fileValue: string | undefined = undefined
    try {
      fileValue = readFileSync(fileEnvKeyValue, 'utf8').trim()
    } catch (e) {
      // Log error and exit if file cannot be read
      logger({
        level: 'error',
        message: `Error reading file for environment variable ${fileEnvKey}.`,
        errors: e instanceof Error ? [e] : [{ message: String(e) }],
      })
      exit(1)
    }
    assignConfigValue(key, fileValue)
  } else {
    assignConfigValue(key, envValue)
  }
}

let declaredClientUpdateScheduled = true
void refreshDeclaredClients().finally(() => {
  declaredClientUpdateScheduled = false
})
setInterval (() => {
  if (!declaredClientUpdateScheduled) {
    declaredClientUpdateScheduled = true
    void refreshDeclaredClients().finally(() => {
      declaredClientUpdateScheduled = false
    })
  }
}, 60000) // one minute

/**
 * Validations and Coercions
 */

// make sure APP_URL does not have trailing slash(es)
appConfig.APP_URL = appConfig.APP_URL.replace(/\/+$/, '')

// check APP_URL is set
if (!appConfig.APP_URL || !URL.parse(appConfig.APP_URL)) {
  logger({
    level: 'error',
    message: 'APP_URL must be set and be a valid URL starting with http(s)://',
  })
  exit(1)
}

// If APP_URL hostname seems to be a private dns zone, debug log that
const pslParsedAppUrl = psl.parse(appUrl().hostname)
if ('listed' in pslParsedAppUrl && !pslParsedAppUrl.listed) {
  logger({
    level: 'debug',
    message: `APP_URL: '${appConfig.APP_URL}' appears to be in a private DNS zone.`,
  })
} else {
  logger({
    level: 'debug',
    message: `APP_URL: '${appConfig.APP_URL}'`,
  })
}

const calculatedSessionDomain = getSessionDomain()

if (calculatedSessionDomain) {
  logger({
    level: 'debug',
    message: `Session Domain: '${calculatedSessionDomain}'`,
  })
} else {
  logger({
    level: 'debug',
    message: 'Session Domain is empty, session cookies will be set for the exact host only.',
  })
}

// If SESSION_DOMAIN is set, make sure SESSION_DOMAIN cookies reach APP_URL
if (calculatedSessionDomain) {
  if (!sessionDomainReaches(appUrl().hostname)) {
    logger({
      level: 'error',
      message: 'If SESSION_DOMAIN is set, the APP_URL hostname must end with the SESSION_DOMAIN.',
    })
    exit(1)
  }
}

// check that TRUSTED_PROXIES is valid
if (typeof appConfig.TRUSTED_PROXIES === 'string') {
  // TRUSTED_PROXIES is a string, check that it is a comma-separated list of valid IPs/CIDRs/special values
  const trustedProxies = appConfig.TRUSTED_PROXIES.split(',').map(s => s.trim())
  const parsedProxies = zod.array(
    zod.union([zod.ipv4(), zod.ipv6(), zod.cidrv4(), zod.cidrv6(), zod.enum(['loopback', 'linklocal', 'uniquelocal'])]),
  ).safeParse(trustedProxies)

  if (!parsedProxies.success) {
    logger({
      level: 'error',
      message: `TRUSTED_PROXIES must be a boolean or a string of comma-separated IPs/CIDRs/special values (loopback, linklocal, uniquelocal).`,
    })
    exit(1)
  }
} else if (appConfig.TRUSTED_PROXIES) {
  logger({
    level: 'info',
    message: `TRUSTED_PROXIES is 'true', which may not be secure. Please set to the IP address or CIDR range of your proxy instead.`,
  })
} else {
  logger({
    level: 'info',
    message: `TRUSTED_PROXIES is 'false'. Rate limiting will be applied per-proxy IP address, which may cause denial of service to valid requests.`,
  })
}

// check DEFAULT_REDIRECT is valid if set
if (appConfig.DEFAULT_REDIRECT && !URL.parse(appConfig.DEFAULT_REDIRECT)) {
  logger({
    level: 'error',
    message: 'DEFAULT_REDIRECT must be a valid URL starting with http(s):// if it is set.',
  })
  exit(1)
}

// check that STORAGE_KEY is set
if (appConfig.STORAGE_KEY.length < 32) {
  logger({
    level: 'error',
    message: 'STORAGE_KEY must be set and be at least 32 characters long. Use something long and random like: '
      + randomBytes(24).toString('base64url'),
  })
  exit(1)
}

// check PASSWORD_STRENGTH is between 0 and 4
if (appConfig.PASSWORD_STRENGTH < 0 || appConfig.PASSWORD_STRENGTH > 4) {
  logger({
    level: 'error',
    message: 'PASSWORD_STRENGTH must be between 0 and 4.',
  })
  exit(1)
}

// If EMAIL_VERIFICATION is unset, give it a default value
if (appConfig.EMAIL_VERIFICATION == null) {
  appConfig.EMAIL_VERIFICATION = !!appConfig.SMTP_HOST
}

// If SMTP_NOAUTH is true, check that SMTP_USER and SMTP_PASS are not set
if (appConfig.SMTP_NOAUTH && (appConfig.SMTP_USER || appConfig.SMTP_PASS)) {
  logger({
    level: 'error',
    message: 'SMTP_USER and SMTP_PASS must not be set when SMTP_NOAUTH is true.',
  })
  exit(1)
}

// Make sure APP_FONT, if set, is in the proper format
appConfig.APP_FONT = appConfig.APP_FONT.trim()
if (appConfig.APP_FONT) {
  if (!appConfig.APP_FONT.endsWith(',')) {
    appConfig.APP_FONT += ','
  }
  appConfig.APP_FONT += ' '
}

if (appConfig.LDAP_ENABLED) {
  appConfig.LDAP_BASE_DN = appConfig.LDAP_BASE_DN.trim()

  if (!appConfig.LDAP_BASE_DN) {
    logger({
      level: 'error',
      message: 'LDAP_BASE_DN must be set and non-empty when LDAP_ENABLED is true.',
    })
    exit(1)
  }

  // Ensure correct format of LDAP_BASE_DN by trying to parse DN
  const invalidDnConfigs = [
    { key: 'LDAP_BASE_DN', value: appConfig.LDAP_BASE_DN },
  ].filter((config) => {
    try {
      return !parseDN(config.value)
    } catch {
      return true
    }
  })

  if (invalidDnConfigs[0]) {
    const firstInvalidConfig = invalidDnConfigs[0]
    logger({
      level: 'error',
      message: `Invalid LDAP DN format: ${firstInvalidConfig.key}='${firstInvalidConfig.value}'`,
    })
    exit(1)
  }

  // Check that a password is set
  if (!appConfig.LDAP_BIND_PASSWORD) {
    logger({
      level: 'error',
      message: 'LDAP_BIND_PASSWORD must be set when LDAP_ENABLED is true.',
    })
    exit(1)
  }

  if (!!appConfig.LDAP_TLS_CERT_FILE !== !!appConfig.LDAP_TLS_KEY_FILE) {
    logger({
      level: 'error',
      message: 'LDAP_TLS_CERT_FILE and LDAP_TLS_KEY_FILE must be set together.',
    })
    exit(1)
  }
}

//
// Exported Utility Functions
//

export function appUrl(): URL {
  return URL.parse(appConfig.APP_URL) as URL
}

export function basePath() {
  return appUrl().pathname.replace(/\/$/, '')
}

export function getSessionDomain(): string | undefined {
  // If empty string or 'null', return undefined so cookies will be set for the exact host only
  if (appConfig.SESSION_DOMAIN === '' || appConfig.SESSION_DOMAIN === 'null') {
    return undefined
  }
  return appConfig.SESSION_DOMAIN || getBaseDomain(appUrl().hostname)
}

export function sessionDomainReaches(hostName: string): boolean {
  const targetDomain = getBaseDomain(hostName)
  const sessionDomain = getSessionDomain()
  if (!sessionDomain) {
    return hostName === appUrl().hostname
  }

  // Add dot to start of sessionDomain if it doesn't already have one, to prevent false positives
  const dotSD = sessionDomain && !sessionDomain.startsWith('.') ? '.' + sessionDomain : sessionDomain
  return targetDomain === sessionDomain || !!(dotSD && hostName.endsWith(dotSD))
}

//
// Utility Functions
//

function getBaseDomain(hostname: string): string | undefined {
  const isIp = zod.union([zod.ipv4(), zod.ipv6()])
  if (isIp.safeParse(hostname).success) {
    return undefined
  }

  return psl.get(hostname) ?? undefined
}

//
// Default Export
//

export default appConfig
