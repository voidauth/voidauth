import { Component, inject, type OnInit, ChangeDetectionStrategy } from '@angular/core'
import { AuthService } from '../../services/auth.service'
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms'
import { MaterialModule } from '../../material-module'
import { ActivatedRoute, RouterLink } from '@angular/router'
import { HttpErrorResponse } from '@angular/common/http'
import { ValidationErrorPipe } from '../../pipes/ValidationErrorPipe'
import { SnackbarService } from '../../services/snackbar.service'
import { MAX_PASSWORD_LENGTH, USERNAME_REGEX } from '@shared/constants'
import { ConfigService } from '../../services/config.service'
import { NewPasswordInputComponent } from '../../components/new-password-input/new-password-input.component'
import { SpinnerService } from '../../services/spinner.service'
import type { ConfigResponse } from '@shared/api-response/ConfigResponse'
import { TextDividerComponent } from '../../components/text-divider/text-divider.component'
import { PasskeyService, type PasskeySupport } from '../../services/passkey.service'
import { startRegistration, WebAuthnError } from '@simplewebauthn/browser'
import { isValidEmail } from '../../validators/validators'
import { TranslatePipe, TranslateService } from '@ngx-translate/core'
import { AsyncPipe } from '@angular/common'
import type { InvitationBasic } from '@shared/api-response/InvitationBasic'

@Component({
  selector: 'app-registration',
  templateUrl: './registration.component.html',
  styleUrls: ['./registration.component.scss'],
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [
    ReactiveFormsModule,
    MaterialModule,
    ValidationErrorPipe,
    RouterLink,
    NewPasswordInputComponent,
    TextDividerComponent,
    TranslatePipe,
    AsyncPipe,
  ],
})
export class RegistrationComponent implements OnInit {
  public form = new FormGroup({
    username: new FormControl<string>(
      {
        value: '',
        disabled: false,
      },
      [Validators.required, Validators.minLength(1), Validators.pattern(USERNAME_REGEX)],
    ),

    email: new FormControl<string>(
      {
        value: '',
        disabled: false,
      },
      [isValidEmail],
    ),

    name: new FormControl<string | null>(
      {
        value: null,
        disabled: false,
      },
      [Validators.minLength(1)],
    ),
  })

  passwordControl = new FormControl<string>('', [Validators.maxLength(MAX_PASSWORD_LENGTH)])

  public invitation?: InvitationBasic

  public pwdShow: boolean = false
  config?: ConfigResponse
  passkeySupport?: PasskeySupport

  private snackbarService = inject(SnackbarService)
  private translateService = inject(TranslateService)
  private authService = inject(AuthService)
  private configService = inject(ConfigService)
  private passkeyService = inject(PasskeyService)
  private route = inject(ActivatedRoute)
  private spinnerService = inject(SpinnerService)

  ngOnInit() {
    this.route.queryParamMap.subscribe(async (queryParams) => {
      const inviteId = queryParams.get('invite')
      const challenge = queryParams.get('challenge')
      try {
        this.spinnerService.show()
        const info = await this.authService.interactionExists()
        if (info.successRedirect) {
          this.spinnerService.show(true)
          window.location.assign(info.successRedirect.location)
        }
      } catch (_e) {
        // interaction session is missing, could not log in without it
        await this.authService.createInteraction(true)
      } finally {
        this.spinnerService.hide()
      }

      try {
        this.spinnerService.show()
        this.config = await this.configService.getConfig()
        this.passkeySupport = this.passkeyService.getPasskeySupport()
        if (!this.passkeySupport.enabled) {
          this.passwordControl.addValidators(Validators.required)
          this.passwordControl.updateValueAndValidity()
        }
      } finally {
        this.spinnerService.hide()
      }

      try {
        this.spinnerService.show()
        if (this.config.emailVerification) {
          this.form.controls.email.addValidators(Validators.required)
          this.form.controls.email.updateValueAndValidity()
        }
      } finally {
        this.spinnerService.hide()
      }

      if (inviteId && challenge) {
        try {
          this.spinnerService.show()
          this.invitation = await this.authService.getInviteDetails(inviteId, challenge)
        } catch (e) {
          this.snackbarService.error(String(this.translateService.instant('registration.messages.invalid-invite')))
          console.error(e)
          return
        } finally {
          this.spinnerService.hide()
        }

        if (this.invitation.username) {
          this.form.controls.username.reset(this.invitation.username)
          this.form.controls.username.disable()
        }

        if (this.invitation.email) {
          this.form.controls.email.reset(this.invitation.email)
          this.form.controls.email.disable()
        }

        if (this.invitation.name) {
          this.form.controls.name.reset(this.invitation.name)
          this.form.controls.name.disable()
        }
      }
    })
  }

  async register() {
    try {
      const values = this.form.getRawValue()
      const password = this.passwordControl.getRawValue()

      if (!values.username) {
        throw new Error('Username missing.')
      } else if (!password) {
        throw new Error('Password missing')
      }

      const { username } = values

      this.spinnerService.show()
      const redirect = await this.authService.register({
        ...values,
        username,
        password,
        inviteId: this.invitation?.id,
        challenge: this.invitation?.challenge,
      })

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

      let shownError: string | null = null
      if (e instanceof HttpErrorResponse) {
        shownError ??= e.error?.message
      } else {
        shownError ??= (e as Error).message
      }

      shownError ??= String(this.translateService.instant('components.common.messages.something-went-wrong'))
      this.snackbarService.error(shownError)
    } finally {
      this.spinnerService.hide()
    }
  }

  async passkey() {
    try {
      this.spinnerService.show()

      const values = this.form.getRawValue()

      if (!values.username) {
        throw Error('Username required.')
      }

      const { username } = values

      const optionsJSON = await this.authService.startPasskeySignup(this.invitation?.id, this.invitation?.challenge)
      optionsJSON.user.name = username
      optionsJSON.user.displayName = username
      const registration = await startRegistration({ optionsJSON })
      const redirect = await this.authService.endPasskeySignup({
        ...values,
        username,
        inviteId: this.invitation?.id,
        challenge: this.invitation?.challenge,
        ...registration,
      })
      if (redirect) {
        this.spinnerService.show(true)
        window.location.assign(redirect.location)
      }
    } catch (e) {
      console.error(e)

      let shownError: string | null = null
      if (e instanceof WebAuthnError && e.name === 'InvalidStateError') {
        shownError ??= String(this.translateService.instant('components.common.messages.passkey-already-registered'))
      } else {
        shownError ??= String(this.translateService.instant('components.common.messages.register-passkey-failed'))
      }

      if (e instanceof HttpErrorResponse) {
        shownError ??= e.error?.message
      } else {
        shownError ??= (e as Error).message
      }

      shownError ??= String(this.translateService.instant('components.common.messages.something-went-wrong'))
      this.snackbarService.error(shownError)
    } finally {
      this.spinnerService.hide()
    }
  }
}
