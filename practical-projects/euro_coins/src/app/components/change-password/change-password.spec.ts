import { provideZonelessChangeDetection, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AuthService } from '../../services/auth.service';
import { BiometricLoginService } from '../../services/biometric-login.service';
import { ChangePasswordComponent } from './change-password';

const EMAIL = 'collector@example.com';

describe('ChangePasswordComponent', () => {
  let changePassword: jasmine.Spy;
  let onPasswordChanged: jasmine.Spy;
  let fixture: ComponentFixture<ChangePasswordComponent>;

  const root = () => fixture.nativeElement as HTMLElement;
  const text = (selector: string) => root().querySelector(selector)?.textContent?.trim();

  async function submit(current: string, next: string, confirm = next): Promise<void> {
    for (const [id, value] of [
      ['currentPassword', current],
      ['newPassword', next],
      ['confirmPassword', confirm],
    ]) {
      const input = root().querySelector<HTMLInputElement>(`#${id}`)!;
      input.value = value;
      input.dispatchEvent(new Event('input'));
    }
    await fixture.whenStable();
    root().querySelector<HTMLButtonElement>('button[type=submit]')!.click();
    await fixture.whenStable();
  }

  beforeEach(async () => {
    changePassword = jasmine.createSpy('changePassword').and.resolveTo(null);
    onPasswordChanged = jasmine.createSpy('onPasswordChanged').and.resolveTo();
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        {
          provide: AuthService,
          useValue: { changePassword, currentUser: signal({ uid: 'u', email: EMAIL }) },
        },
        { provide: BiometricLoginService, useValue: { onPasswordChanged } },
      ],
    });
    fixture = TestBed.createComponent(ChangePasswordComponent);
    await fixture.whenStable();
  });

  it('changes the password, updates the saved sign-in and clears the form', async () => {
    await submit('old', 'Coins-24');
    expect(changePassword).toHaveBeenCalledOnceWith('old', 'Coins-24');
    expect(onPasswordChanged).toHaveBeenCalledOnceWith(EMAIL, 'Coins-24');
    expect(text('.success-message')).toBe('Your password was changed.');
    // ngModel writes to the input in a later task
    await new Promise((resolve) => setTimeout(resolve));
    expect(root().querySelector<HTMLInputElement>('#newPassword')!.value).toBe('');
  });

  for (const [reason, args] of [
    ['a weak password', ['old', 'coins']],
    ['passwords that differ', ['old', 'Coins-24', 'Coins-25']],
    ['no current password', ['', 'Coins-24']],
  ] as [string, [string, string, string?]][]) {
    it(`refuses ${reason} without asking the server`, async () => {
      await submit(...args);
      expect(changePassword).not.toHaveBeenCalled();
      expect(text('.error-message')).toBeTruthy();
    });
  }

  it('shows why the server refused and keeps the saved sign-in', async () => {
    changePassword.and.resolveTo({ code: 'invalid_credentials', message: 'Wrong.' });
    await submit('bad', 'Coins-24');
    expect(text('.error-message')).toBe('Wrong.');
    expect(text('.success-message')).toBeUndefined();
    expect(onPasswordChanged).not.toHaveBeenCalled();
  });

  it('ticks off the rules while typing', async () => {
    const input = root().querySelector<HTMLInputElement>('#newPassword')!;
    input.value = 'Coins24';
    input.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    expect(root().querySelectorAll('app-password-rules li.met').length).toBe(3);
  });
});
