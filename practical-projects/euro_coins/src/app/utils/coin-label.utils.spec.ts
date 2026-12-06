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

  it('reads a group of coins with the same design', () => {
    expect(parseCoinLabel('DE-1c-s1+DE-2c-s1+DE-5c-s1')).toEqual({
      kind: 'series-group',
      members: [
        { kind: 'series', countryCode: 'DE', denomination: '1c', seriesNo: 1 },
        { kind: 'series', countryCode: 'DE', denomination: '2c', seriesNo: 1 },
        { kind: 'series', countryCode: 'DE', denomination: '5c', seriesNo: 1 },
      ],
    });
  });

  it('reads a joint issue label', () => {
    expect(parseCoinLabel('cc-joint-2022')).toEqual({ kind: 'joint-issue', year: 2022 });
  });

  it('rejects anything else', () => {
    expect(parseCoinLabel('DE-1c-s1+')).toBeNull();
    expect(parseCoinLabel('DE-1c-s1+cc-joint-2022')).toBeNull();
    expect(parseCoinLabel('BE-3e-s1')).toBeNull();
    expect(parseCoinLabel('be-1e-s1')).toBeNull();
    expect(parseCoinLabel('BE-1e')).toBeNull();
    expect(parseCoinLabel('cc-')).toBeNull();
    expect(parseCoinLabel('')).toBeNull();
  });
});
