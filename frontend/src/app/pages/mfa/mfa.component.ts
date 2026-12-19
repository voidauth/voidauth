import { Component, inject, signal, type OnInit, ChangeDetectionStrategy } from '@angular/core'
import { TotpInputComponent } from '../../components/totp-input/totp-input.component'
import { TextDividerComponent } from '../../components/text-divider/text-divider.component'
import { MatButtonModule } from '@angular/material/button'
import type { ConfigResponse } from '@shared/api-response/ConfigResponse'
import { ConfigService } from '../../services/config.service'
import { PasskeyService, type PasskeySupport } from '../../services/passkey.service'
import { MaterialModule } from '../../material-module'
import { SnackbarService } from '../../services/snackbar.service'
import { SpinnerService } from '../../services/spinner.service'
import { AuthService } from '../../services/auth.service'
import { HttpErrorResponse } from '@angular/common/http'
import type { CurrentUserDetails } from '@shared/api-response/UserDetails'
import type { Redirect } from '@shared/api-response/Redirect'
import { UserService } from '../../services/user.service'
import { WebAuthnError } from '@simplewebauthn/browser'
import { ActivatedRoute, Router } from '@angular/router'
import { TranslatePipe, TranslateService } from '@ngx-translate/core'

@Component({
  selector: 'app-mfa',
  imports: [TotpInputComponent, TextDividerComponent, MatButtonModule, MaterialModule, TranslatePipe],
  templateUrl: './mfa.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './mfa.component.scss',
})
export class MfaComponent implements OnInit {
  config?: ConfigResponse
  user?: CurrentUserDetails
  passkeySupport?: PasskeySupport
  disabled = signal<boolean>(false)
  secret = signal<string | undefined>(undefined)
  uri = signal<string | undefined>(undefined)
  lockedUntil = signal<Date | null>(null)
  reason = signal<string | undefined>(undefined)
  showRecoveryCode = signal<boolean>(false)
  recoveryCodeValue = signal<string>('')

  private configService = inject(ConfigService)
  private translateService = inject(TranslateService)
  private passkeyService = inject(PasskeyService)
  private snackbarService = inject(SnackbarService)
  private spinnerService = inject(SpinnerService)
  private authService = inject(AuthService)
  private userService = inject(UserService)
  private router = inject(Router)
  private route = inject(ActivatedRoute)

  async ngOnInit() {
    this.spinnerService.show()
    this.disabled.set(true)
    try {
      this.reason.set(this.route.snapshot.queryParamMap.get('reason') ?? undefined)
      try {
        this.user = await this.userService.getMyUser()
      } catch (_e) {
        // If user cannot be loaded, do nothing
      }

      this.passkeySupport = this.passkeyService.getPasskeySupport()
      this.config = await this.configService.getConfig()

      // User does not have a totp, but should be able to register one
      if (this.user?.isPrivilegedForTotpCreate && (!this.user.hasTotp || !this.user.mfaRequired)) {
        try {
          const { secret, uri } = await this.authService.registerTotp()
          this.secret.set(secret)
          this.uri.set(uri)
        } catch (e) {
          console.error(e)
          this.snackbarService.error(String(this.translateService.instant('mfa.messages.options-failed')))
        }
      }

      // if user amr includes webauth but not webauthn_v, notify that only verified passkeys will satisfy mfa
      if (this.user && this.user.amr.includes('webauthn') && !this.user.amr.includes('webauthn_v')) {
        this.snackbarService.message(String(this.translateService.instant('mfa.messages.passkey-mfa-only')))
      }
    } finally {
      this.spinnerService.hide()
      this.disabled.set(false)
    }
  }

  async totpVerify(token: string) {
    await this.verifySecondFactor(() => this.authService.verifyTotp(token))
  }

  async recoveryCodeVerify(code: string) {
    if (!code.trim()) {
      return
    }
    await this.verifySecondFactor(() => this.authService.verifyRecoveryCode(code))
  }

  private async verifySecondFactor(verify: () => Promise<Redirect | undefined>) {
    this.spinnerService.show()
    this.disabled.set(true)
    try {
      const redirect = await verify()

      // See if we want to ask the user to register a passkey
      try {
        const user = (await this.authService.interactionExists()).user
        if (user && this.passkeyService.shouldAskPasskey(user)) {
          this.spinnerService.hide()
          await this.passkeyService.dialogRegistration({ skipPasskeyPrompt: !!user.skipPasskeyPrompt })
        }
      } catch (_e) {
        // do nothing
      }

      if (redirect) {
        this.spinnerService.show(true)
        window.location.assign(redirect.location)
      }
    } catch (e) {
      console.error(e)
      if (e instanceof HttpErrorResponse && e.status === 423) {
        const errorBody: unknown = e.error
        if (typeof errorBody === 'object' && errorBody !== null && 'lockedUntil' in errorBody
          && typeof errorBody.lockedUntil === 'string') {
          const lockedUntil = new Date(errorBody.lockedUntil)
          if (Number.isNaN(lockedUntil.getTime())) {
            return
          }

          this.lockedUntil.set(lockedUntil)
        }
      } else if (e instanceof HttpErrorResponse && e.status === 401) {
        this.snackbarService.error(String(this.translateService.instant('components.common.messages.invalid-code')))
      } else {
        this.snackbarService.error(String(this.translateService.instant('components.common.messages.something-went-wrong')))
      }
    } finally {
      this.spinnerService.hide()
      this.disabled.set(false)
    }
  }

  async passkeyLogin() {
    this.spinnerService.show()
    try {
      // Only require verified passkey if normal passkey would not improve user's mfa level
      const redirect = await this.passkeyService.login({ requireVerified: this.user?.amr.includes('webauthn'), enableMfa: true })
      if (redirect) {
        this.spinnerService.show(true)
        window.location.assign(redirect.location)
      }
    } catch (error) {
      this.snackbarService.error(String(this.translateService.instant('mfa.messages.passkey-failed')))
      console.error(error)
    } finally {
      this.spinnerService.hide()
    }
  }

  async passkeyRegister() {
    this.spinnerService.show()
    try {
      // Only require verified passkey if normal passkey would not improve user's mfa level
      const redirect = await this.passkeyService.register({ requireVerified: this.user?.amr.includes('webauthn'), enableMfa: true })
      if (redirect.location) {
        this.spinnerService.show(true)
        window.location.assign(redirect.location)
      }
    } catch (error) {
      if (error instanceof WebAuthnError && error.name === 'InvalidStateError') {
        this.snackbarService.error(String(this.translateService.instant('components.common.messages.passkey-already-registered')))
      } else {
        this.snackbarService.error(String(this.translateService.instant('components.common.messages.register-passkey-failed')))
      }
      console.error(error)
    } finally {
      this.spinnerService.hide()
    }
  }

  async cancelMfa() {
    this.spinnerService.show()
    this.disabled.set(true)
    try {
      try {
        await this.authService.interactionExists()
        await this.authService.cancelInteraction()
      } catch (_e) {
        // If interaction does not still exist do nothing
      }

      if (history.length) {
        window.history.back()
      } else {
        await this.router.navigate(['/'], {
          replaceUrl: true,
        })
      }
    } catch (e) {
      console.error(e)
      this.snackbarService.error(String(this.translateService.instant('mfa.messages.try-logout')))
    } finally {
      this.spinnerService.hide()
      this.disabled.set(false)
    }
  }
}
