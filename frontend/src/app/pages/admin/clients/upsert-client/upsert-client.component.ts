import { Component, inject, type OnInit, ChangeDetectionStrategy, signal } from '@angular/core'
import { AdminService } from '../../../../services/admin.service'
import { CommonModule } from '@angular/common'
import { MaterialModule } from '../../../../material-module'
import { AbstractControl, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms'
import { ValidationErrorPipe } from '../../../../pipes/ValidationErrorPipe'
import { ActivatedRoute, Router, RouterLink } from '@angular/router'
import { SnackbarService } from '../../../../services/snackbar.service'
import { isValidWebURLControl, isValidWildcardRedirectControl } from '../../../../validators/validators'
import {
  CLIENT_AUTH_METHODS,
  GRANT_TYPES,
  RESPONSE_TYPES,
  UNIQUE_RESPONSE_TYPES,
  type ClientUpsertRequest,
} from '@shared/api-request/admin/ClientUpsert'
import type { ResponseType } from 'oidc-provider'
import type { ClientLogoResponse } from '@shared/api-response/ClientResponse'
import { type ItemIn, type Nullable, optionalizeNullable, stringCompare } from '@shared/utils'
import { HttpErrorResponse } from '@angular/common/http'
import { SpinnerService } from '../../../../services/spinner.service'
import { OidcInfoComponent } from '../../../../components/oidc-info/oidc-info.component'
import { MatDialog } from '@angular/material/dialog'
import { ConfirmComponent } from '../../../../dialogs/confirm/confirm.component'
import { isValidWildcardRedirect, validateWildcardRedirects } from '@shared/url'
import { TranslatePipe } from '@ngx-translate/core'
import { TranslateService } from '@ngx-translate/core'
import type { ConfigResponse } from '@shared/api-response/ConfigResponse'
import { ConfigService } from '../../../../services/config.service'

export type TypedControls<T> = {
  [K in keyof T]-?: FormControl<Required<T>[K]>;
}

export function generateBase64URLString(bytes: number) {
  const randomString = window.crypto.getRandomValues(new Uint8Array(bytes)).reduce((data, byte) => data + String.fromCharCode(byte), '')
  return btoa(randomString).replace(/\+/g, '-').replace(/\//g, '_')
}

@Component({
  selector: 'app-upsert-client',
  imports: [
    CommonModule,
    MaterialModule,
    ValidationErrorPipe,
    ReactiveFormsModule,
    OidcInfoComponent,
    TranslatePipe,
    RouterLink,
  ],
  templateUrl: './upsert-client.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './upsert-client.component.scss',
})
export class UpsertClientComponent implements OnInit {
  protected URL = URL

  public authMethods: { name: string, value: ItemIn<typeof CLIENT_AUTH_METHODS> }[] = [
    { name: 'Client Secret Basic', value: 'client_secret_basic' },
    { name: 'Client Secret Post', value: 'client_secret_post' },
    { name: 'Client Secret JWT', value: 'client_secret_jwt' },
    { name: 'None (Public)', value: 'none' },
    // 'private_key_jwt', // do not enable until jwk_uri is ready
  ]

  public nonClientSecretAuthMethods: ItemIn<typeof CLIENT_AUTH_METHODS>[] = ['none']

  public uniqueResponseTypes = UNIQUE_RESPONSE_TYPES

  public grantTypes = GRANT_TYPES

  public client_id: string | null = null

  public uploadedLogo = signal<ClientLogoResponse | null>(null)
  public selectedLogo = signal<File | null>(null)
  public selectedLogoPreview = signal<string | null>(null)
  public removeUploadedLogo = signal<boolean>(false)

  form = new FormGroup({
    client_id: new FormControl<string | null>(null, [Validators.required]),
    client_name: new FormControl<string | null>(null),
    redirect_uris: new FormControl<string[]>([], { nonNullable: true }),
    client_secret: new FormControl<string | null>(null, [Validators.required, Validators.minLength(4)]),
    token_endpoint_auth_method: new FormControl<Required<ClientUpsertRequest>['token_endpoint_auth_method']>('client_secret_basic', {
      nonNullable: true,
    }),
    response_types: new FormControl<ResponseType[]>(['code'], { nonNullable: true }),
    grant_types: new FormControl<Required<ClientUpsertRequest>['grant_types']>(['authorization_code', 'refresh_token'], {
      nonNullable: true,
    }),
    post_logout_redirect_uri: new FormControl<string | null>(null, [
      isValidWildcardRedirectControl,
      (c: AbstractControl<string | null>) => {
        const url = c.value
        const existing = (this.form as typeof this.form | undefined)?.controls.redirect_uris.value
        if (!url || !existing?.length || !isValidWildcardRedirect(url)) {
          return null
        }
        const all = existing.concat([url])
        try {
          validateWildcardRedirects(all)
        } catch (e) {
          return {
            invalidRedirectUri: e instanceof Error ? e.message : 'A Redirect URL is invalid.',
          }
        }
        return null
      },
    ]),
    backchannel_logout_uri: new FormControl<string | null>(null, [isValidWebURLControl]),
    skip_consent: new FormControl<boolean>(true, { nonNullable: true }),
    require_mfa: new FormControl<boolean>(false, { nonNullable: true }),
    hide_from_home: new FormControl<boolean>(false, { nonNullable: true }),
    logo_uri: new FormControl<string | null>(null, [isValidWebURLControl]),
    client_uri: new FormControl<string | null>(null, [isValidWebURLControl]),
    groups: new FormControl<string[]>([], { nonNullable: true }),
  }) satisfies FormGroup<TypedControls<Omit<ClientUpsertRequest, 'client_id'> & Nullable<Pick<ClientUpsertRequest, 'client_id'>>>>

  public availableGroups: string[] = []
  public unselectedGroups: string[] = []
  public selectableGroups: string[] = []
  groupSelect = new FormControl<string | null>(null)

  redirectUrlControl = new FormControl<string>(
    {
      value: '',
      disabled: false,
    },
    [
      isValidWildcardRedirectControl,
      (c: AbstractControl<string>) => {
        const url = c.value
        const existing = (this.form as typeof this.form | undefined)?.controls.redirect_uris.value
        if (!url || !existing?.length || !isValidWildcardRedirect(url)) {
          return null
        }
        const all = existing.concat([url])
        try {
          validateWildcardRedirects(all)
        } catch (e) {
          return {
            invalid: e instanceof Error ? e.message : 'A Redirect URL is invalid.',
          }
        }
        return null
      },
    ],
  )

  responseTypeControl = new FormControl<ItemIn<typeof UNIQUE_RESPONSE_TYPES>[]>(
    ['code'],
    [
      (c) => {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        if (c.value?.length === 1 && c.value[0] === 'token') {
          return { invalid: 'This is an invalid Response Type selection.' }
        }
        return null
      },
    ],
  )

  pwdShow = false
  config?: ConfigResponse

  private adminService = inject(AdminService)
  private route = inject(ActivatedRoute)
  private router = inject(Router)
  snackbarService = inject(SnackbarService)
  private spinnerService = inject(SpinnerService)
  private dialog = inject(MatDialog)
  private translateService = inject(TranslateService)
  private configService = inject(ConfigService)

  ngOnInit() {
    this.route.paramMap.subscribe(async (params) => {
      try {
        this.spinnerService.show()
        this.client_id = params.get('client_id')

        this.config = await this.configService.getConfig()

        await this.getCurrentClientData()

        try {
          this.availableGroups = (await this.adminService.groups())
            .map(g => g.name).sort(stringCompare)
          this.groupAutoFilter()
        } catch {
          // do nothing
        }

        this.form.markAsPristine()
        this.form.markAsUntouched()
      } catch (e) {
        console.error(e)
        this.snackbarService.error(String(this.translateService.instant('admin.client.messages.load-failed')))
        this.disable()
      } finally {
        this.spinnerService.hide()
      }
    })

    this.responseTypeControl.valueChanges.subscribe((value) => {
      const response_types: ResponseType[] = []
      RESPONSE_TYPES.forEach((rt) => {
        if ((rt.split(' ') as ('code' | 'id_token' | 'token' | 'none')[]).every(rs => value?.includes(rs))) {
          response_types.push(rt)
        }
      })
      this.form.controls.response_types.setValue(response_types)
      this.form.controls.response_types.markAsDirty()
    })

    this.form.controls.token_endpoint_auth_method.valueChanges.subscribe((value) => {
      if (this.nonClientSecretAuthMethods.includes(value)) {
        this.form.controls.client_secret.removeValidators(Validators.required)
      } else {
        this.form.controls.client_secret.addValidators(Validators.required)
      }
      this.form.controls.client_secret.updateValueAndValidity()
    })
  }

  async getCurrentClientData() {
    if (this.client_id) {
      const client = await this.adminService.client(this.client_id)
      this.form.controls.logo_uri.enable()
      this.selectedLogo.set(null)
      this.selectedLogoPreview.set(null)
      this.removeUploadedLogo.set(false)
      this.form.reset({
        client_id: client.client_id,
        client_name: client.client_name ?? null,
        client_secret: client.client_secret ?? null,
        redirect_uris: client.redirect_uris ?? [],
        token_endpoint_auth_method:
          (client.token_endpoint_auth_method as ItemIn<typeof CLIENT_AUTH_METHODS> | undefined) ?? 'client_secret_basic',
        response_types: client.response_types ?? ['code'],
        grant_types: (client.grant_types as ClientUpsertRequest['grant_types'] | undefined) ?? ['authorization_code', 'refresh_token'],
        post_logout_redirect_uri: client.post_logout_redirect_uris?.[0] ?? null,
        backchannel_logout_uri: client.backchannel_logout_uri ?? null,
        skip_consent: client.skip_consent ?? true,
        require_mfa: client.require_mfa ?? false,
        hide_from_home: client.hide_from_home ?? false,
        logo_uri: client.logo_uri ?? null,
        client_uri: client.client_uri ?? null,
        groups: client.groups,
      })

      const initialResponseType: ItemIn<typeof UNIQUE_RESPONSE_TYPES>[] = []
      if (client.response_types?.some(t => t.includes('code'))) {
        initialResponseType.push('code')
      }
      if (client.response_types?.some(t => t.includes('id_token'))) {
        initialResponseType.push('id_token')
      }
      if (client.response_types?.some(t => t.includes('token'))) {
        initialResponseType.push('token')
      }
      this.responseTypeControl.setValue(initialResponseType)

      if (client.declared) {
        this.disable()
      } else {
        this.disable(false)
      }

      try {
        this.uploadedLogo.set(await this.adminService.getClientLogo(this.client_id))
        this.form.controls.logo_uri.disable()
      } catch {
        // there is no uploaded logo
      }

      this.form.controls.client_id.disable()
    } else {
      this.generateClientID()
    }
  }

  disable(toggle: boolean = true) {
    if (toggle) {
      this.form.disable()
      this.groupSelect.disable()
      this.redirectUrlControl.disable()
      this.responseTypeControl.disable()
    } else {
      this.form.enable()
      this.groupSelect.enable()
      this.redirectUrlControl.enable()
      this.responseTypeControl.enable()
    }
  }

  async submit() {
    let clientFieldsSaved = false
    const hasLogoAction = !!this.selectedLogo() || this.removeUploadedLogo()
    try {
      this.spinnerService.show()

      const values = optionalizeNullable(this.form.getRawValue())

      const { client_id } = values

      if (!client_id) {
        throw new Error('Client ID missing.')
      }

      const submitValues = { ...values, client_id } satisfies ClientUpsertRequest

      if (this.client_id) {
        await this.adminService.updateClient(submitValues)
      } else {
        await this.adminService.addClient(submitValues)
      }
      clientFieldsSaved = true

      this.client_id = submitValues.client_id
      if (!this.client_id) {
        throw new Error()
      }

      const selectedLogo = this.selectedLogo()
      if (selectedLogo) {
        await this.adminService.uploadClientLogo(this.client_id, selectedLogo)
      } else if (this.removeUploadedLogo()) {
        await this.adminService.deleteClientLogo(this.client_id)
      }

      this.snackbarService.message(
        this.client_id
          ? String(this.translateService.instant('admin.client.messages.updated'))
          : String(this.translateService.instant('admin.client.messages.created')),
      )
      await this.getCurrentClientData()
      await this.router.navigate(['/admin/client', this.client_id], {
        replaceUrl: true,
      })
    } catch (e) {
      console.error(e)

      let shownError: string | null = null
      if (e instanceof HttpErrorResponse) {
        const errorBody: unknown = e.error
        if (errorBody && typeof errorBody === 'object' && 'message' in errorBody && typeof errorBody.message === 'string') {
          shownError = errorBody.message
        }
      } else {
        shownError ??= (e as Error).message
      }

      if (clientFieldsSaved && hasLogoAction) {
        shownError = String(this.translateService.instant('admin.client.messages.logo-save-failed'))
      }
      shownError ??= this.client_id
        ? String(this.translateService.instant('admin.client.messages.update-failed'))
        : String(this.translateService.instant('admin.client.messages.create-failed'))
      this.snackbarService.error(shownError)
    } finally {
      this.spinnerService.hide()
    }
  }

  selectLogo(event: Event) {
    const input = event.target as HTMLInputElement
    const file = input.files?.[0]
    input.value = ''
    if (!file) {
      return
    }
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'].includes(file.type) || file.size > 2 * 1024 * 1024) {
      this.snackbarService.error(String(this.translateService.instant('admin.client.messages.logo-invalid-file')))
      return
    }

    this.selectedLogo.set(file)
    this.removeUploadedLogo.set(false)
    this.form.controls.logo_uri.disable()
    this.form.markAsDirty()
    const reader = new FileReader()
    reader.onload = () => {
      this.selectedLogoPreview.set(typeof reader.result === 'string' ? reader.result : null)
    }
    reader.readAsDataURL(file)
  }

  resizeLogo(event: Event, targetSize: number) {
    const image = event.currentTarget
    if (!(image instanceof HTMLImageElement)) {
      return
    }
    const scale = targetSize / Math.max(image.naturalWidth, image.naturalHeight)
    image.style.width = `${String(Math.ceil(image.naturalWidth * scale))}px`
    image.style.height = `${String(Math.ceil(image.naturalHeight * scale))}px`
  }

  clearSelectedLogo() {
    this.selectedLogo.set(null)
    this.selectedLogoPreview.set(null)
    if (this.uploadedLogo() && !this.removeUploadedLogo()) {
      this.form.controls.logo_uri.disable()
    } else {
      this.form.controls.logo_uri.enable()
    }
    this.form.markAsDirty()
  }

  removeCurrentLogo() {
    this.removeUploadedLogo.set(true)
    this.uploadedLogo.set(null)
    this.selectedLogo.set(null)
    this.selectedLogoPreview.set(null)
    this.form.controls.logo_uri.enable()
    this.form.controls.logo_uri.setValue(null)
    this.form.markAsDirty()
  }

  deleteClient() {
    const dialogRef = this.dialog.open(ConfirmComponent, {
      data: {
        message: String(this.translateService.instant('admin.client.dialogs.delete')),
        header: String(this.translateService.instant('admin.common.actions.delete')),
      },
    })

    dialogRef.afterClosed().subscribe(async (result) => {
      if (!result) {
        return
      }

      try {
        this.spinnerService.show()

        if (this.client_id) {
          await this.adminService.deleteClient(this.client_id)
        }

        this.snackbarService.message(String(this.translateService.instant('admin.client.messages.deleted')))
        await this.router.navigate(['/admin/clients'])
      } catch (_e) {
        this.snackbarService.error(String(this.translateService.instant('admin.client.messages.delete-failed')))
      } finally {
        this.spinnerService.hide()
      }
    })
  }

  generateClientID() {
    this.form.controls.client_id.setValue(generateBase64URLString(12))
    this.form.controls.client_id.markAsDirty()
  }

  onCopyClientID() {
    this.snackbarService.message(String(this.translateService.instant('admin.client.messages.client-id-copied')))
  }

  onSecretCopied() {
    this.snackbarService.message(String(this.translateService.instant('admin.client.messages.secret-copied')))
  }

  generateSecret() {
    // generate a random base64 string
    this.form.controls.client_secret.setValue(generateBase64URLString(24))
    this.form.controls.client_secret.markAsDirty()
  }

  groupAutoFilter(value: string = '') {
    this.unselectedGroups = this.availableGroups.filter((g) => {
      return !this.form.controls.groups.value.includes(g)
    })
    this.selectableGroups = this.unselectedGroups
      .filter((g) => {
        return g.toLowerCase().includes(value.toLowerCase())
      })
      .slice(0, 5)
    if (this.unselectedGroups.length) {
      this.groupSelect.enable()
    } else {
      this.groupSelect.disable()
    }
  }

  addGroup(value: string) {
    value = value.trim()
    if (!value) {
      return
    }
    this.form.controls.groups.setValue([value].concat(this.form.controls.groups.value).sort(stringCompare))
    this.form.controls.groups.markAsDirty()
    this.groupSelect.setValue(null)
    this.groupSelect.markAsUntouched()
    this.groupSelect.updateValueAndValidity()
    this.groupAutoFilter()
  }

  removeGroup(value: string) {
    this.form.controls.groups.setValue(this.form.controls.groups.value.filter(g => g !== value))
    this.form.controls.groups.markAsDirty()
    this.groupAutoFilter()
  }

  addRedirectUrl(value: string) {
    if (this.form.controls.redirect_uris.value.includes(value)) {
      return
    }
    this.form.controls.redirect_uris.setValue([value].concat(this.form.controls.redirect_uris.value).sort(stringCompare))
    this.form.controls.redirect_uris.markAsDirty()
    this.form.controls.redirect_uris.updateValueAndValidity()
    this.form.controls.post_logout_redirect_uri.markAsTouched()
    this.form.controls.post_logout_redirect_uri.updateValueAndValidity()
  }

  removeRedirectUrl(value: string) {
    this.form.controls.redirect_uris.setValue(this.form.controls.redirect_uris.value.filter(r => r !== value))
    this.form.updateValueAndValidity()
    this.redirectUrlControl.updateValueAndValidity()
    this.form.controls.redirect_uris.markAsDirty()
    this.form.controls.redirect_uris.updateValueAndValidity()
    this.form.controls.post_logout_redirect_uri.markAsTouched()
    this.form.controls.post_logout_redirect_uri.updateValueAndValidity()
  }
}
