import { HttpClient } from '@angular/common/http'
import { Injectable, inject } from '@angular/core'
import type { UpdateProfile } from '@shared/api-request/UpdateProfile'
import type { UpdateEmail } from '@shared/api-request/UpdateEmail'
import type { UpdatePassword } from '@shared/api-request/UpdatePassword'
import { firstValueFrom } from 'rxjs'
import type { CurrentUserDetails, CurrentUserPrivateResponse, UserApp } from '@shared/api-response/UserDetails'
import type { PasskeyResponse } from '@shared/api-response/PasskeyResponse'
import type { AvatarResponse } from '@shared/api-response/AvatarResponse'
import type { RecoveryCodesResponse } from '@shared/api-response/RecoveryCodesResponse'

@Injectable({
  providedIn: 'root',
})
export class UserService {
  private http = inject(HttpClient)

  private me?: Promise<CurrentUserDetails>
  private privMe?: Promise<CurrentUserPrivateResponse>

  async getMyUser(options?: {
    disableCache?: boolean
  }) {
    if (!this.me || !!options?.disableCache) {
      this.me = firstValueFrom(this.http.get<CurrentUserDetails>(`/api/user/me`))
    }

    return this.me
  }

  async getMyPrivateUser(options?: {
    disableCache?: boolean
  }) {
    if (!this.privMe || !!options?.disableCache) {
      this.privMe = firstValueFrom(this.http.get<CurrentUserPrivateResponse>(`/api/user/me/private`))
    }

    return this.privMe
  }

  isPasskeySession(user: Pick<CurrentUserDetails, 'amr'>) {
    return user.amr.includes('webauthn')
  }

  async updateProfile(profile: UpdateProfile) {
    return firstValueFrom(this.http.patch<null>('/api/user/profile', profile))
  }

  async uploadAvatar(file: File) {
    const formData = new FormData()
    formData.append('avatar', file)
    return firstValueFrom(this.http.post<AvatarResponse>('/api/user/avatar', formData))
  }

  async deleteAvatar() {
    return firstValueFrom(this.http.delete<null>('/api/user/avatar'))
  }

  async sendEmailVerification() {
    return firstValueFrom(this.http.post<null>('/api/user/send_verify_email', {}))
  }

  async updateEmail(emailUpdate: UpdateEmail) {
    return firstValueFrom(this.http.patch<{ sentVerification: boolean }>('/api/user/email', emailUpdate))
  }

  async passwordStrength(password: string) {
    return firstValueFrom(this.http.post<{ score: 0 | 1 | 2 | 3 | 4 }>('/api/public/passwordStrength', { password }))
  }

  async updatePassword(passwordUpdate: UpdatePassword) {
    return firstValueFrom(this.http.patch<null>('/api/user/password', passwordUpdate))
  }

  async signOutAllSessions() {
    return firstValueFrom(this.http.delete<null>('/api/user/sessions'))
  }

  async getPasskeys() {
    return firstValueFrom(this.http.get<PasskeyResponse[]>('/api/user/passkeys'))
  }

  async removePasskey(passkey_id: string) {
    return firstValueFrom(this.http.delete<null[]>(`/api/user/passkey/${passkey_id}`))
  }

  async removeAllPasskeys() {
    return firstValueFrom(this.http.delete<null>('/api/user/passkeys'))
  }

  async removePassword() {
    return firstValueFrom(this.http.delete<null>('/api/user/password'))
  }

  async disabledMfa() {
    return firstValueFrom(this.http.delete<null>('/api/user/mfa'))
  }

  async generateRecoveryCodes() {
    return firstValueFrom(this.http.post<RecoveryCodesResponse>('/api/user/mfa/recovery_codes', null))
  }

  async deleteUser() {
    return firstValueFrom(this.http.delete<null>('/api/user/user'))
  }

  async getApps() {
    return firstValueFrom(this.http.get<UserApp[]>('/api/user/apps'))
  }
}
