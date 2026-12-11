import { Component, inject, type OnInit, ChangeDetectionStrategy } from '@angular/core'
import { ConfigService } from '../../services/config.service'
import { FormGroup, FormControl, Validators, ReactiveFormsModule } from '@angular/forms'
import { MaterialModule } from '../../material-module'
import { ValidationErrorPipe } from '../../pipes/ValidationErrorPipe'
import { AuthService } from '../../services/auth.service'
import { SnackbarService } from '../../services/snackbar.service'
import { HttpErrorResponse } from '@angular/common/http'
import { SpinnerService } from '../../services/spinner.service'
import type { ConfigResponse } from '@shared/api-response/ConfigResponse'
import { TranslatePipe, TranslateService } from '@ngx-translate/core'
import { AsyncPipe } from '@angular/common'

@Component({
  selector: 'app-forgot-password',
  imports: [ReactiveFormsModule, MaterialModule, ValidationErrorPipe, TranslatePipe, AsyncPipe],
  templateUrl: './forgot-password.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './forgot-password.component.scss',
})
export class ForgotPasswordComponent implements OnInit {
  config?: ConfigResponse
  requestSent = false

  public form = new FormGroup({
    input: new FormControl<string>(
      {
        value: '',
        disabled: false,
      },
      [Validators.required],
    ),
  })

  configService = inject(ConfigService)
  private translateService = inject(TranslateService)
  authService = inject(AuthService)
  snackbarService = inject(SnackbarService)
  spinnerService = inject(SpinnerService)

  async ngOnInit() {
    this.config = await this.configService.getConfig()
  }

  async send() {
    try {
      this.spinnerService.show()
      const input = this.form.controls.input.value
      if (!input) {
        throw new Error('Invalid email or username.')
      }

      await this.authService.sendPasswordReset(input)
      this.requestSent = true
      this.form.controls.input.disable()
    } catch (e) {
      let shownError: string | null = null

      if (e instanceof HttpErrorResponse) {
        shownError ??= e.error?.message
      } else {
        shownError ??= (e as Error).message
      }

      console.error(e)
      shownError ??= String(this.translateService.instant('components.common.messages.something-went-wrong'))
      this.snackbarService.error(shownError)
    } finally {
      this.spinnerService.hide()
    }
  }
}
