import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { TABLES } from '@shared/db'
import type { MfaRecoveryCode } from '@shared/db/MfaRecoveryCode'
import type { User } from '@shared/db/User'
import { db } from './db'

const RECOVERY_CODE_COUNT = 10
const RECOVERY_CODE_BYTES = 10
const RECOVERY_CODE_GROUP_LENGTH = 5
const RECOVERY_CODE_REGEX = new RegExp(`^[0-9a-f]{${String(RECOVERY_CODE_BYTES * 2)}}$`)

// Codes carry 80bits of entropy and using a fast hash like sha256 prevents event loop blocking
function hashRecoveryCode(normalizedCode: string) {
  return createHash('sha256').update(normalizedCode).digest('hex')
}

function normalizeRecoveryCode(input: string) {
  const code = input.toLowerCase().replace(/[\s-]/g, '')
  return RECOVERY_CODE_REGEX.test(code) ? code : null
}

function formatRecoveryCode(code: string) {
  return code.match(new RegExp(`.{1,${String(RECOVERY_CODE_GROUP_LENGTH)}}`, 'g'))?.join('-') ?? code
}

export async function createRecoveryCodes(userId: string): Promise<string[] | null> {.
  const user = await db().table<User>(TABLES.USER).where({ id: userId }).forUpdate().first('mfaRequired')
  if (!user?.mfaRequired) {
    return null
  }

  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, () => randomBytes(RECOVERY_CODE_BYTES).toString('hex'))

  await deleteRecoveryCodes(userId)
  await db().table<MfaRecoveryCode>(TABLES.MFA_RECOVERY_CODE).insert(codes.map(code => ({
    id: randomUUID(),
    userId,
    codeHash: hashRecoveryCode(code),
    createdAt: new Date(),
  })))

  return codes.map(formatRecoveryCode)
}

export async function consumeRecoveryCode(userId: string, input: string): Promise<boolean> {
  const code = normalizeRecoveryCode(input)
  if (!code) {
    return false
  }

  const deleted = await db().table<MfaRecoveryCode>(TABLES.MFA_RECOVERY_CODE)
    .delete()
    .where({ userId, codeHash: hashRecoveryCode(code) })

  return deleted === 1
}

export async function hasRecoveryCode(userId: string): Promise<boolean> {
  return !!(await db().table<MfaRecoveryCode>(TABLES.MFA_RECOVERY_CODE).where({ userId }).first('id'))
}

export async function countRecoveryCodes(userId: string): Promise<number> {
  return +((await db().table<MfaRecoveryCode>(TABLES.MFA_RECOVERY_CODE)
    .where({ userId })
    .count({ count: '*' })
    .first())?.count ?? 0)
}

export async function deleteRecoveryCodes(userId: string, connection = db()) {
  await connection.table<MfaRecoveryCode>(TABLES.MFA_RECOVERY_CODE).delete().where({ userId })
}
