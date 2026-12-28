import type { SchemaInfer } from '@shared/utils'
import { passwordValidator } from '@shared/validators'
import { userChallengeValidator } from './UserChallenge'

export const resetPasswordValidator = {
  ...userChallengeValidator,
  newPassword: passwordValidator,
} as const

export type ResetPassword = SchemaInfer<typeof resetPasswordValidator>
