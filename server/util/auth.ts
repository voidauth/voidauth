import type { UserDetails } from '@shared/api-response/UserDetails'
import { availableLoginFactors, isExpired, isUnapproved, isUnverifiedEmail, loginFactors, type amrFactor } from '@shared/user'
import appConfig from './config'

function userCanMfa(user: UserDetails) {
  return loginFactors(availableLoginFactors(user)) > 1
}

export type LoginIneligibilityReason
  = | 'no_login_factor'
    | 'mfa_required'
    | 'mfa_setup_required'
    | 'not_approved'
    | 'expired'
    | 'email_not_verified'

export function getUserLoginIneligibilityReasons(
  user: Pick<UserDetails, 'mfaRequired' | 'hasMfaGroup' | 'hasEmail' | 'emailVerified' | 'approved' | 'isAdmin' | 'expiresAt'>,
  amr: amrFactor[],
): LoginIneligibilityReason[] {
  const reasons: LoginIneligibilityReason[] = []

  if (!loginFactors(amr)) {
    reasons.push('no_login_factor')
  }

  if (user.mfaRequired && loginFactors(amr) < 2) {
    reasons.push('mfa_required')
  }

  if ((user.hasMfaGroup || appConfig.MFA_REQUIRED) && !user.mfaRequired) {
    reasons.push('mfa_setup_required')
  }

  if (isUnapproved(user, appConfig.SIGNUP_REQUIRES_APPROVAL)) {
    reasons.push('not_approved')
  }

  if (isExpired(user)) {
    reasons.push('expired')
  }

  if (isUnverifiedEmail(user, !!appConfig.EMAIL_VERIFICATION)) {
    reasons.push('email_not_verified')
  }

  return reasons
}

/**
 * Determines if a user can login.
 * Checks that session has required factors, user is approved, and email is verified (if required)
 */
export function userCanLogin(
  user: Pick<UserDetails,
    'mfaRequired' | 'hasMfaGroup' | 'hasTotp' | 'hasEmail' | 'emailVerified' | 'approved' | 'isAdmin' | 'expiresAt'> | undefined,
  amr: amrFactor[],
): user is UserDetails {
  if (!user) {
    return false
  }

  return getUserLoginIneligibilityReasons(user, amr).length === 0
}

// A user is privileged for email actions with the same requirements as login
// but also allowing users without email to bypass verification requirement to set an email
export function userIsPrivilegedForEmail(user: UserDetails | undefined, amr: amrFactor[]): boolean {
  if (!user) {
    return false
  }

  // If user has no factors, they cannot login
  if (!loginFactors(amr)) {
    return false
  }

  // If user has MFA enabled, they must have it completed
  if (user.mfaRequired && loginFactors(amr) < 2) {
    return false
  }

  // If user is required to have MFA, they must have it enabled
  if ((user.hasMfaGroup || appConfig.MFA_REQUIRED) && !user.mfaRequired) {
    return false
  }

  if (isUnapproved(user, appConfig.SIGNUP_REQUIRES_APPROVAL)) {
    return false
  }

  if (isExpired(user)) {
    return false
  }

  // A user that doesn't have an email can still manage their email, even if email verification is required
  if (user.hasEmail && isUnverifiedEmail(user, !!appConfig.EMAIL_VERIFICATION)) {
    return false
  }

  return true
}

export function userIsPrivilegedForPasskeyCreate(user: UserDetails | undefined, amr: amrFactor[]): boolean {
  if (!user) {
    return false
  }

  // If user has no factors, they cannot login
  if (!loginFactors(amr)) {
    return false
  }

  // If user has MFA enabled, they must have it completed if they can
  if (userCanMfa(user) && user.mfaRequired && loginFactors(amr) < 2) {
    return false
  }

  if (isUnapproved(user, appConfig.SIGNUP_REQUIRES_APPROVAL)) {
    return false
  }

  if (isExpired(user)) {
    return false
  }

  // Can still set up totp if they don't have an email, even if it is required
  if (user.hasEmail && isUnverifiedEmail(user, !!appConfig.EMAIL_VERIFICATION)) {
    return false
  }

  return true
}

export function userIsPrivilegedForTotpCreate(user: UserDetails | undefined, amr: amrFactor[]): boolean {
  return userIsPrivilegedForPasskeyCreate(user, amr)
}

export function userIsPrivilegedForTotpValidate(user: UserDetails | undefined, amr: amrFactor[]): boolean {
  if (!user) {
    return false
  }

  // Users can only validate a totp if they are already at least partially logged in with a first factor
  if (!loginFactors(amr)) {
    return false
  }

  if (isUnapproved(user, appConfig.SIGNUP_REQUIRES_APPROVAL)) {
    return false
  }

  if (isExpired(user)) {
    return false
  }

  // Can still set up totp if they don't have an email, even if it is required
  if (user.hasEmail && isUnverifiedEmail(user, !!appConfig.EMAIL_VERIFICATION)) {
    return false
  }

  return true
}
