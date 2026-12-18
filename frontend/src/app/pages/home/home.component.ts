import { Component, inject, signal, type OnInit, ChangeDetectionStrategy } from '@angular/core'
import { RouterLink } from '@angular/router'
import { TranslatePipe } from '@ngx-translate/core'
import { MaterialModule } from '../../material-module'
import { UserService } from '../../services/user.service'
import { ConfigService } from '../../services/config.service'
import { SpinnerService } from '../../services/spinner.service'
import type { UserApp } from '@shared/api-response/UserDetails'
import type { ConfigResponse } from '@shared/api-response/ConfigResponse'

@Component({
  selector: 'app-home',
  imports: [MaterialModule, RouterLink, TranslatePipe],
  templateUrl: './home.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './home.component.scss',
})
export class HomeComponent implements OnInit {
  config?: ConfigResponse
  apps: UserApp[] = []
  appsLoaded = signal(false)
  failedAppLogos = new Set<number>()

  private configService = inject(ConfigService)
  private userService = inject(UserService)
  private spinnerService = inject(SpinnerService)

  async ngOnInit() {
    try {
      this.spinnerService.show()
      this.config = await this.configService.getConfig()
      this.apps = (await this.userService.getApps()).map(a => ({
        ...a,
        // Guess the app's icon as a fallback logo
        logo: a.logo ?? new URL('/apple-touch-icon.png', a.url).href,
      }))
    } catch (_e) {
      // Show the empty state if apps cannot be loaded
    } finally {
      this.appsLoaded.set(true)
      this.spinnerService.hide()
    }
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

  onAppLogoError(index: number) {
    this.failedAppLogos.add(index)
  }
}
