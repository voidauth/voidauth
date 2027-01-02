import { TABLES } from '@shared/db'
import { getUserByInput } from '../db/user'
import type { User } from '@shared/db/User'
import { db } from '../db/db'
import type { TOTP } from '@shared/db/TOTP'
import { deleteRecoveryCodes } from '../db/recoveryCode'

export async function manageMfa(input: string, enable: boolean) {
  input = input.trim()

  const user = await getUserByInput(input)

  if (!user) {
    throw new Error('User with username not found.')
  }

  await db().transaction(async (trx) => {
    await trx.table<User>(TABLES.USER).update({ mfaRequired: enable }).where({ id: user.id })
    await trx.table<TOTP>(TABLES.TOTP).delete().where({ userId: user.id })
    await deleteRecoveryCodes(user.id, trx)
  })
}
