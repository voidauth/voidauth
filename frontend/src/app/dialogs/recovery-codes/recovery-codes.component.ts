import { Component, inject, signal, type OnInit, ChangeDetectionStrategy } from '@angular/core'
import { MatDialogRef } from '@angular/material/dialog'
import { TranslatePipe, TranslateService } from '@ngx-translate/core'
import { MaterialModule } from '../../material-module'
import { UserService } from '../../services/user.service'
import { SpinnerService } from '../../services/spinner.service'
import { SnackbarService } from '../../services/snackbar.service'

@Component({
  selector: 'app-recovery-codes',
  imports: [MaterialModule, TranslatePipe],
  templateUrl: './recovery-codes.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './recovery-codes.component.scss',
})
export class RecoveryCodesComponent implements OnInit {
  readonly dialogRef = inject(MatDialogRef<RecoveryCodesComponent>)

  codes = signal<string[]>([])

  private userService = inject(UserService)
  private spinnerService = inject(SpinnerService)
  private snackbarService = inject(SnackbarService)
  private translateService = inject(TranslateService)

  async ngOnInit() {
    this.spinnerService.show()
    try {
      this.codes.set((await this.userService.generateRecoveryCodes()).codes)
    } catch (e) {
      console.error(e)
      this.snackbarService.error(String(this.translateService.instant('components.recovery-codes.messages.generate-failed')))
      this.dialogRef.close(false)
    } finally {
      this.spinnerService.hide()
    }
  }

  codesText() {
    return this.codes().join('\n')
  }

  onCopy(copied: boolean) {
    if (!copied) {
      this.snackbarService.error(String(this.translateService.instant('components.recovery-codes.messages.copy-failed')))
      return
    }
    this.snackbarService.message(String(this.translateService.instant('components.recovery-codes.messages.copied')))
  }
}
