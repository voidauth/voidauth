import { Injectable } from '@angular/core'
import { passwordStrength, type Score } from '@shared/passwordStrength'

@Injectable({
  providedIn: 'root',
})
export class PasswordStrengthService {
  score(password: string): Score {
    return passwordStrength(password)
  }
}
