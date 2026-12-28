import type { SchemaInfer } from '@shared/utils'
import { passwordValidator } from '@shared/validators'

export const updatePasswordValidator = {
  newPassword: passwordValidator,
} as const

export type UpdatePassword = SchemaInfer<typeof updatePasswordValidator>
