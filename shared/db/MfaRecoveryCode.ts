import type { DBColumnTypesCheck } from '@shared/db'
import type { Audit } from './Audit'

export type MfaRecoveryCode = Pick<Audit, 'createdAt'> & {
  id: string
  userId: string
  codeHash: string
}

const _typeCheck: DBColumnTypesCheck<MfaRecoveryCode> = true
