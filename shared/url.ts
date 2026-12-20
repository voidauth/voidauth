import { stringCompare } from './utils'

type URLShape = {
  protocol: string
  username: string
  password: string
  hostname: string
  port: string
  pathname: string
  search: string
  hash: string
  href: string
}

const URLComponents = [
  'protocol',
  'username',
  'password',
  'hostname',
  'port',
  'pathname',
  'search',
  'hash',
] as const satisfies (readonly (keyof URLShape)[])

function calcHref(url: URLShape) {
  const specialProtocols = ['http:', 'https:', 'ftp:', 'ws:', 'wss:']
  const useProtoDelim = specialProtocols.includes(url.protocol) || !!url.hostname

  return url.protocol + ((url.protocol && useProtoDelim) ? '//' : '')
    + (url.username ? url.username + (url.password ? ':' + url.password : '') + '@' : '')
    + url.hostname + (url.port ? ':' + url.port : '') + url.pathname
    + url.search + url.hash
}

export function urlFromWildcardHref(input: string) {
  // escape any URLPattern special characters, except wildcards which will be replaced with regex equivalent
  // the wildcard replacement is never actually run, but it should be equivalent and non-representable after the
  // previous regex escape (it would have been escaped)
  const escaped = input.replaceAll(/([.*:+?^${}()|[\]\\])/g, '\\$1')
    .replaceAll(/\\\*/g, () => {
      return `(.{0,})`
    })
  let parsedPattern: URLPattern
  try {
    parsedPattern = new URLPattern(escaped)
  } catch {
    return null
  }

  const url = Object.fromEntries(
    URLComponents.map((comp) => {
      const defaultValue = comp === 'pathname' ? '/' : ''
      let compValue = parsedPattern[comp]
      if (compValue === '*') {
        compValue = defaultValue
      }
      compValue = compValue.replaceAll('(.{0,})', '*')
      if (comp === 'pathname') {
        compValue = compValue.replaceAll('\\\\', '/')
      }
      compValue = compValue.replaceAll('\\', '')
      return [comp, compValue]
    }),
  ) as URLShape

  const result = {
    protocol: url.protocol + ':',
    hostname: url.hostname,
    username: url.username,
    password: url.password,
    port: url.port,
    pathname: url.pathname,
    search: url.search ? '?' + url.search : '',
    hash: url.hash ? '#' + url.hash : '',
    href: input,
  }

  result.href = calcHref(result)

  return result satisfies URLShape
}

function cleanWildcardDomainInput(input: string) {
  // input should not include a protocol, but user might have mistakenly added a common one
  // Add protocol so it can be later safely removed
  if (!input.startsWith('http:') && !input.startsWith('https:')) {
    input = 'http:' + input
  }
  return input
}

const ambiguousEncodedPathCharacters = /%(?:2f|25|3b|3f|23|5c)/i
const ambiguousDecodedPathCharacters = /[;?#\\%]/

function hasControlCharacter(value: string) {
  for (const character of value) {
    const code = character.charCodeAt(0)
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      return true
    }
  }
  return false
}

function normalizePath(path: string) {
  if (ambiguousEncodedPathCharacters.test(path)) {
    throw new Error('Path contains ambiguous encoding')
  }

  let normalized: string
  try {
    normalized = decodeURIComponent(path)
  } catch {
    throw new Error('Path contains malformed or unsupported encoding')
  }

  if (ambiguousDecodedPathCharacters.test(normalized)) {
    throw new Error('Path contains ambiguous characters')
  }
  if (hasControlCharacter(normalized)) {
    throw new Error('Path contains control characters')
  }

  return normalized
}

export function urlFromWildcardDomain(input: string) {
  input = cleanWildcardDomainInput(input)

  const url = urlFromWildcardHref(input)

  if (!url || !url.hostname) {
    return null
  }

  if (url.pathname.endsWith('/')) {
    url.pathname += '*'
  }

  try {
    url.pathname = normalizePath(url.pathname)
  } catch { /* ignore */ }
  url.protocol = ''
  url.href = calcHref(url)

  return url
}

// Compare each component of the URL, allowing wildcards in the pattern
function matchComponent(patternComp?: string, candidateComp?: string, caseSensitive = true) {
  if (patternComp == null || candidateComp == null) {
    return patternComp === candidateComp
  }

  if (!caseSensitive) {
    patternComp = patternComp.toLowerCase()
    candidateComp = candidateComp.toLowerCase()
  }
  if (patternComp.includes('*')) {
    // use the new regex escape api
    const regex = new RegExp('^' + patternComp.split('*').map(s => RegExp.escape(s)).join('.*') + '$')
    return regex.test(candidateComp)
  }
  return patternComp === candidateComp
}

// Check if a path segment is ambiguous
function pathSegmentAmbiguous(segment: string, segmentIndex: number, segments: string[]) {
  try {
    // Check for malformed percent-encoding
    // If the segment contains a '%' character that is not followed by two hex digits
    if (/%(?![0-9a-f]{2})/i.test(segment)) {
      return true
    }

    let decodedSegment = segment
    while (/%[0-9a-f]{2}/i.test(decodedSegment)) {
      decodedSegment = decodeURIComponent(decodedSegment)
    }

    return decodedSegment.includes('/')
      || decodedSegment.includes(';')
      || decodedSegment.includes('?')
      || decodedSegment.includes('#')
      || decodedSegment === '.'
      || decodedSegment === '..'
      || (decodedSegment === '' && segmentIndex > 0 && segmentIndex < segments.length - 1)
  } catch {
    return true
  }
}

// Only checks for issues that hasAmbiguousUrl cannot
function hasAmbiguousRawUrl(rawUrl: string) {
  if (rawUrl.includes('\\')) {
    return true
  }

  const scheme = /^[a-z][a-z0-9+.-]*:\/?\/?/i.exec(rawUrl)
  if (!scheme) return false

  const sansScheme = rawUrl.slice(scheme[0].length)

  const afterAuthorityIndex = sansScheme.search(/[/?#]/)
  const authority = afterAuthorityIndex < 0 ? sansScheme : sansScheme.slice(0, afterAuthorityIndex)
  if (authority.includes('%')) return true
  if (afterAuthorityIndex < 0) return false
  if (sansScheme[afterAuthorityIndex] !== '/') return false

  const path = sansScheme.slice(afterAuthorityIndex)

  const queryIndex = path.indexOf('?')
  const fragmentIndex = path.indexOf('#')
  const pathEnd = Math.min(...[queryIndex, fragmentIndex, path.length].filter(position => position >= 0))

  return path.slice(0, pathEnd).split('/').some(pathSegmentAmbiguous)
}

export function hasAmbiguousUrl(rawUrl: string): boolean {
  if (hasAmbiguousRawUrl(rawUrl)) {
    return true
  }

  const url = URL.parse(rawUrl)
  if (!url) return false

  // Split the pathname into segments and check them
  return url.pathname.split('/').some(pathSegmentAmbiguous)
}

export function hrefIsWildcardMatch(pattern: string, candidate: string) {
  if (hasAmbiguousUrl(candidate)) return false

  const patternUrl = urlFromWildcardHref(pattern)
  if (!patternUrl) {
    return false
  }

  const urlCandidate = URL.parse(candidate)
  if (!urlCandidate) return false

  return (
    matchComponent(patternUrl.protocol, urlCandidate.protocol, false)
    && matchComponent(patternUrl.username, urlCandidate.username)
    && matchComponent(patternUrl.password, urlCandidate.password)
    && matchComponent(patternUrl.hostname, urlCandidate.hostname, false)
    && matchComponent(patternUrl.port, urlCandidate.port)
    && matchComponent(patternUrl.pathname, urlCandidate.pathname)
    && matchComponent(patternUrl.search, urlCandidate.search)
    && matchComponent(patternUrl.hash, urlCandidate.hash)
  )
}

export function domainIsWildcardMatch(pattern: string, candidate: string) {
  if (hasAmbiguousUrl(candidate) || hasAmbiguousUrl(cleanWildcardDomainInput(pattern))) {
    return false
  }

  const patternUrl = urlFromWildcardDomain(pattern)
  if (!patternUrl) {
    return false
  }

  // If the pattern URL does not specify a port, treat it as a wildcard
  if (!patternUrl.port) {
    patternUrl.port = '*'
  }

  const urlCandidate = URL.parse(candidate)
  if (!urlCandidate) return false

  let patternPath: string
  let candidatePath: string
  try {
    patternPath = normalizePath(patternUrl.pathname)
    candidatePath = normalizePath(urlCandidate.pathname)
  } catch {
    return false
  }

  return (
    matchComponent(patternUrl.hostname, urlCandidate.hostname, false)
    && matchComponent(patternUrl.port, urlCandidate.port)
    && matchComponent(patternPath, candidatePath)
  )
}

/**
 * If input is a valid redirect (supporting wildcards) returns it. Otherwise throws an error with
 * message explaining why it is not
 */
export function wildcardRedirect(input: string) {
  const uri = urlFromWildcardHref(input)

  if (!uri) {
    throw new TypeError('Invalid.')
  }

  if (hasAmbiguousUrl(input)) {
    throw new TypeError('Has ambiguous URL.')
  }

  // redirect_uri must not include hash
  if (uri.hash) {
    throw new TypeError('Must not include fragment.')
  }

  // protocol must not include wildcard
  if (uri.protocol.includes('*')) {
    throw new TypeError('Protocol must not include wildcard.')
  }

  return uri
}

export function wildcardDomain(input: string) {
  const uri = urlFromWildcardDomain(input)

  if (!uri) {
    throw new TypeError('Invalid.')
  }

  if (hasAmbiguousUrl(cleanWildcardDomainInput(input))) {
    throw new TypeError('Has ambiguous URL path.')
  }

  try {
    uri.pathname = normalizePath(uri.pathname)
  } catch {
    throw new TypeError('Has unsupported path encoding.')
  }

  if (uri.search || uri.hash || uri.password || uri.username) {
    throw new TypeError('Has query, fragment, or credentials.')
  }

  return uri
}

export function isValidWildcardRedirect(input: string): boolean {
  try {
    wildcardRedirect(input)
    return true
  } catch (_e) {
    return false
  }
}

export function validateWildcardRedirects(inputs: string[]) {
  try {
    for (const input of inputs) {
      wildcardRedirect(input)
    }
  } catch (e) {
    throw new TypeError('A Redirect URL is invalid.', { cause: e })
  }

  let hasHttpProtocol = false
  let hasCustomProtocol = false
  for (const input of inputs) {
    const uri = urlFromWildcardHref(input)
    if (!uri) {
      continue
    }
    const protocol = uri.protocol
    hasHttpProtocol ||= protocol === 'http:'
    hasCustomProtocol ||= (protocol !== 'http:' && protocol !== 'https:')
  }
  if (hasCustomProtocol && hasHttpProtocol) {
    throw new TypeError('Cannot mix insecure and custom protocol Redirect URLs.')
  }
}

export function isValidWildcardDomain(input: string): boolean {
  try {
    wildcardDomain(input)
    return true
  } catch (_e) {
    return false
  }
}

export function convertUrlToDomain(url: Pick<URL, 'hostname' | 'port' | 'pathname'>) {
  return `${url.hostname}${url.port ? (':' + url.port) : ''}${url.pathname}`
}

export function formatWildcardDomain(input: string) {
  const url = urlFromWildcardDomain(input)
  if (!url) {
    return ''
  }
  return convertUrlToDomain(url)
}

export function sortWildcardDomains(ad: string, bd: string) {
  const a = urlFromWildcardDomain(ad)
  const b = urlFromWildcardDomain(bd)

  if (!a || !b) {
    return +!a - +!b
  }

  const sortWildcardParts = (aParts: string[], bParts: string[]) => {
    // If one has more parts, it is more specific
    if (aParts.length !== bParts.length) {
      return bParts.length - aParts.length
    }

    // Check if one parts has wildcard and if so in what part
    const aWildParts = aParts.filter(sd => sd.includes('*'))
    const bWildParts = bParts.filter(sd => sd.includes('*'))
    if (aWildParts.length || bWildParts.length) {
      // there are wildcards in the parts
      // check if one has more, if so it is LESS specific
      if (aWildParts.length !== bWildParts.length) {
        return aWildParts.length - bWildParts.length
      }

      // check each part individually
      const partWildRegex = new RegExp('\\*', 'g')
      for (let i = 0; i < aParts.length; i++) {
        // check if one has an earlier wildcard part
        // or more wildcards in a part
        const aPart = aParts[i] as string
        const bPart = bParts[i] as string
        const aPartWildCount = aPart.match(partWildRegex)?.length ?? 0
        const bPartWildCount = bPart.match(partWildRegex)?.length ?? 0
        if (aPartWildCount || bPartWildCount) {
          // This part has wildcard(s)
          // check if one has more, if so it is MORE specific
          if (aPartWildCount !== bPartWildCount) {
            return bPartWildCount - aPartWildCount
          }

          // if not, longer one is more specific
          if (aPart.length !== bPart.length) {
            return bPart.length - aPart.length
          }
        }
      }
    }

    return
  }

  // Check if one domain has more subdomains
  const ah = a.hostname
  const bh = b.hostname
  const aSubs = ah.split('.').filter(Boolean).reverse()
  const bSubs = bh.split('.').filter(Boolean).reverse()
  const subResult = sortWildcardParts(aSubs, bSubs)
  if (subResult) {
    return subResult
  }

  // Check if one domain has more specific port number
  const aPort = a.port !== '' ? [a.port] : ['*']
  const bPort = b.port !== '' ? [b.port] : ['*']
  const portResult = sortWildcardParts(aPort, bPort)
  if (portResult) {
    return portResult
  }

  // Check if one path has more subpaths
  const ap = a.pathname
  const bp = b.pathname
  const aPaths = ap.split('/').filter(Boolean)
  const bPaths = bp.split('/').filter(Boolean)
  const pathResult = sortWildcardParts(aPaths, bPaths)
  if (pathResult) {
    return pathResult
  }

  return stringCompare(b.href, a.href)
}
