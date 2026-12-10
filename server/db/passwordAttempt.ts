import { randomUUID } from 'crypto'
import { MINUTE, TTLs } from '@shared/constants'
import { TABLES } from '@shared/db'
import type { PasswordFailedAttempt } from '@shared/db/PasswordFailedAttempt'
import { db } from './db'
import { createExpiration } from './util'

const PASSWORD_MAX_FAILED_ATTEMPTS = 10
const PASSWORD_FAILED_ATTEMPT_WINDOW = 10 * MINUTE
const PASSWORD_LOCKOUT = 10 * MINUTE

export async function recordPasswordFailure(userId: string): Promise<void> {
  await db().table<PasswordFailedAttempt>(TABLES.PASSWORD_FAILED_ATTEMPT).insert({
    id: randomUUID(),
    userId,
    expiresAt: createExpiration(TTLs.PASSWORD_FAILED_ATTEMPT),
    createdAt: new Date(),
  })
}

export async function getPasswordLockoutUntil(userId: string): Promise<Date | null> {
  const now = new Date()
  const windowStart = new Date(now.getTime() - ((PASSWORD_LOCKOUT + PASSWORD_FAILED_ATTEMPT_WINDOW) * 1000))
  const attempts = await db().table<PasswordFailedAttempt>(TABLES.PASSWORD_FAILED_ATTEMPT)
    .where({ userId })
    .andWhere('createdAt', '>', windowStart)
    .andWhere('expiresAt', '>', now)
    .orderBy('createdAt', 'desc')

  if (attempts.length < PASSWORD_MAX_FAILED_ATTEMPTS) {
    return null
  }

  for (let index = 0; index <= attempts.length - PASSWORD_MAX_FAILED_ATTEMPTS; index++) {
    const newerAttempt = attempts[index]
    const olderAttempt = attempts[index + PASSWORD_MAX_FAILED_ATTEMPTS - 1]
    if (!newerAttempt || !olderAttempt) {
      continue
    }

    const newerCreatedAtTime = (new Date(newerAttempt.createdAt)).getTime()
    const olderCreatedAtTime = (new Date(olderAttempt.createdAt)).getTime()
    if ((newerCreatedAtTime - olderCreatedAtTime) <= (PASSWORD_FAILED_ATTEMPT_WINDOW * 1000)) {
      const lockedUntil = new Date(newerCreatedAtTime + (PASSWORD_LOCKOUT * 1000))
      return lockedUntil > now ? lockedUntil : null
    }
  }

  return null
}
