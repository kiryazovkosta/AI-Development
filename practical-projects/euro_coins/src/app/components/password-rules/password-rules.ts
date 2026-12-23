import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { PASSWORD_RULES } from '../../utils/password.utils';

/** What a new password needs, ticked off while it is typed */
@Component({
  selector: 'app-password-rules',
  standalone: true,
  template: `
    <ul>
      @for (rule of rules(); track rule.label) {
        <li [class.met]="rule.met">
          <span aria-hidden="true">{{ rule.met ? '✓' : '○' }}</span>
          {{ rule.label }}
          @if (rule.met) {
            <span class="visually-hidden">(done)</span>
          }
        </li>
      }
    </ul>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './password-rules.css',
})
export class PasswordRulesComponent {
  readonly password = input.required<string>();

  protected readonly rules = computed(() =>
    PASSWORD_RULES.map(({ label, test }) => ({ label, met: test(this.password()) }))
  );
}
