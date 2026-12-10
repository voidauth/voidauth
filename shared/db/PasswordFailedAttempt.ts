import type { DBColumnTypesCheck } from '@shared/db'
import type { Audit } from './Audit'

export type PasswordFailedAttempt = Pick<Audit, 'createdAt'> & {
  id: string
  userId: string
  expiresAt: Date | number
}

const _typeCheck: DBColumnTypesCheck<PasswordFailedAttempt> = true
