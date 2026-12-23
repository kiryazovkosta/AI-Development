import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { AuthService } from '../../services/auth.service';
import { BiometricLoginService } from '../../services/biometric-login.service';
import { WEAK_PASSWORD_MESSAGE, isStrongPassword } from '../../utils/password.utils';
import { PasswordRulesComponent } from '../password-rules/password-rules';

/** Lets the signed-in user choose a new password */
@Component({
  selector: 'app-change-password',
  standalone: true,
  imports: [FormsModule, RouterLink, PasswordRulesComponent],
  templateUrl: './change-password.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './change-password.css',
})
export class ChangePasswordComponent {
  private readonly authService = inject(AuthService);
  private readonly biometricLogin = inject(BiometricLoginService);

  protected readonly email = computed(() => this.authService.currentUser()?.email ?? '');
  protected readonly currentPassword = signal('');
  protected readonly newPassword = signal('');
  protected readonly confirmPassword = signal('');
  protected readonly error = signal<string | null>(null);
  protected readonly changed = signal(false);
  protected readonly isSubmitting = signal(false);

  protected async onSubmit(): Promise<void> {
    if (this.isSubmitting()) return;
    this.error.set(null);
    this.changed.set(false);
    const newPassword = this.newPassword();

    if (!this.currentPassword()) {
      this.error.set('Enter your current password.');
      return;
    }
    if (!isStrongPassword(newPassword)) {
      this.error.set(WEAK_PASSWORD_MESSAGE);
      return;
    }
    if (newPassword !== this.confirmPassword()) {
      this.error.set('The new passwords do not match.');
      return;
    }

    this.isSubmitting.set(true);
    try {
      const email = this.email();
      const error = await this.authService.changePassword(this.currentPassword(), newPassword);
      if (error) {
        this.error.set(error.message);
        return;
      }
      this.changed.set(true);
      this.currentPassword.set('');
      this.newPassword.set('');
      this.confirmPassword.set('');
      await this.biometricLogin.onPasswordChanged(email, newPassword);
    } finally {
      this.isSubmitting.set(false);
    }
  }
}
