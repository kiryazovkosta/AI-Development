import { parseCoinLabel } from './coin-label.utils';

describe('parseCoinLabel', () => {
  it('reads a national-side series label', () => {
    expect(parseCoinLabel('BE-1e-s3')).toEqual({
      kind: 'series',
      countryCode: 'BE',
      denomination: '1e',
      seriesNo: 3,
    });
    expect(parseCoinLabel('AD-10c-s1')).toEqual({
      kind: 'series',
      countryCode: 'AD',
      denomination: '10c',
      seriesNo: 1,
    });
  });

  it('reads a commemorative label', () => {
    expect(parseCoinLabel('cc-2025-mc-marquisat-des-baux')).toEqual({
      kind: 'commemorative',
      id: '2025-mc-marquisat-des-baux',
    });
  });

  it('rejects anything else', () => {
    expect(parseCoinLabel('BE-3e-s1')).toBeNull();
    expect(parseCoinLabel('be-1e-s1')).toBeNull();
    expect(parseCoinLabel('BE-1e')).toBeNull();
    expect(parseCoinLabel('cc-')).toBeNull();
    expect(parseCoinLabel('')).toBeNull();
  });
});
