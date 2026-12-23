export interface PasswordRule {
  label: string;
  test: (password: string) => boolean;
}

/** The characters Supabase counts as symbols; others, such as "€", would be refused there */
const SYMBOL = /[!@#$%^&*()_+\-=[\]{};'\\:"|<>?,./`~]/;

/**
 * What a new password needs. The same rules are in supabase/functions/create-user and must be
 * set in Supabase (Authentication → Sign In / Providers → Email), which enforces them.
 */
export const PASSWORD_RULES: readonly PasswordRule[] = [
  { label: 'At least 8 characters', test: (password) => password.length >= 8 },
  { label: 'A lowercase letter (a–z)', test: (password) => /[a-z]/.test(password) },
  { label: 'An uppercase letter (A–Z)', test: (password) => /[A-Z]/.test(password) },
  { label: 'A digit (0–9)', test: (password) => /[0-9]/.test(password) },
  { label: 'A symbol, such as ! @ # ?', test: (password) => SYMBOL.test(password) },
];

export const WEAK_PASSWORD_MESSAGE =
  'The password needs at least 8 characters, with a lowercase letter, an uppercase letter, a digit and a symbol.';

export function isStrongPassword(password: string): boolean {
  return PASSWORD_RULES.every((rule) => rule.test(password));
}
