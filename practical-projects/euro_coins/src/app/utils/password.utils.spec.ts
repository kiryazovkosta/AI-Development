import { isStrongPassword } from './password.utils';

describe('isStrongPassword', () => {
  it('accepts a password that meets every rule', () => {
    expect(isStrongPassword('Coins-24')).toBeTrue();
    for (const symbol of `!@#$%^&*()_+-=[]{};'\\:"|<>?,./\`~`) {
      expect(isStrongPassword(`Coins24${symbol}`)).withContext(symbol).toBeTrue();
    }
  });

  for (const [reason, password] of [
    ['too short', 'Coin-24'],
    ['no lowercase letter', 'COINS-24'],
    ['no uppercase letter', 'coins-24'],
    ['no digit', 'Coins-xx'],
    ['no symbol', 'Coins2424'],
    ['only a symbol Supabase does not count', 'Coins24€'],
    ['only letters outside a–z', 'МОНЕТИ-24а'],
  ]) {
    it(`refuses a password with ${reason}`, () => {
      expect(isStrongPassword(password)).toBeFalse();
    });
  }
});
