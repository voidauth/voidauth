import type { AbstractControl } from '@angular/forms'
import { wildcardDomain, wildcardRedirect } from '@shared/url'
import zod from 'zod'

export function isValidWebURLControl(control: AbstractControl) {
  try {
    if (typeof control.value === 'string' && control.value) {
      const value = control.value
      if (!/^https?:\/\//.exec(control.value)) {
        return {
          isValidUrl: 'Must start with http(s)://',
        }
      }
      const { protocol } = new URL(value)
      if (!['https:', 'http:'].includes(protocol)) {
        return {
          isValidUrl: 'Invalid URL protocol, must be http(s)',
        }
      }
    }
    return null
  } catch (_e) {
    return {
      isValidUrl: 'Must be a valid web URL.',
    }
  }
}

export function isValidURLControl(control: AbstractControl) {
  try {
    if (typeof control.value === 'string' && control.value) {
      const value = control.value
      new URL(value)
    }
    return null
  } catch (_e) {
    return {
      isValidUrl: 'Must be a valid URL.',
    }
  }
}

export function isValidWildcardRedirectControl(control: AbstractControl<string>) {
  if (typeof control.value === 'string' && control.value) {
    if (typeof URLPattern === 'undefined') {
      return {
        isValidUrl: 'URLPattern API not found, you may need to update your browser.',
      }
    }
    try {
      wildcardRedirect(control.value)
    } catch (e) {
      return {
        isValidUrl: e instanceof Error ? e.message : 'Must be valid URL.',
      }
    }
  }
  return null
}

export function isValidWildcardDomainControl(control: AbstractControl<string>) {
  if (typeof control.value === 'string' && control.value) {
    if (typeof URLPattern === 'undefined') {
      return {
        isValidUrl: 'URLPattern API not found, you may need to update your browser.',
      }
    }
    try {
      wildcardDomain(control.value)
    } catch (e) {
      return {
        isValidUrl: e instanceof Error ? e.message : 'Must be valid URL.',
      }
    }
  }
  return null
}

export function isValidURL(value: string) {
  try {
    new URL(value)
    return true
  } catch (_e) {
    return false
  }
}

export function isValidEmail(control: AbstractControl) {
  try {
    if (typeof control.value === 'string' && control.value) {
      const value = control.value
      if (!zod.regexes.rfc5322Email.test(value)) {
        throw new Error('Invalid Email.')
      }
    }
    return null
  } catch (_e) {
    return {
      email: 'Must be a valid email.',
    }
  }
}
