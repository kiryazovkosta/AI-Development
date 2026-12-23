import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { CoinAdminService, NewCoinSeries } from './coin-admin.service';
import { CoinCatalogService } from './coin-catalog.service';
import { CollectionService } from './collection.service';
import { SupabaseService } from './supabase.service';

describe('CoinAdminService', () => {
  let insert: jasmine.Spy;
  let reload: jasmine.Spy;
  let refresh: jasmine.Spy;
  let service: CoinAdminService;

  async function newSeries(): Promise<NewCoinSeries> {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 4;
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve));
    return {
      countryCode: 'BG',
      denomination: '1e',
      seriesNo: 2,
      years: '2027–present',
      startYear: 2027,
      design: 'New design',
      image: new File([blob!], 'coin.png', { type: 'image/png' }),
      previousSeriesYears: null,
    };
  }

  beforeEach(() => {
    insert = jasmine.createSpy('insert').and.resolveTo({ error: null });
    reload = jasmine.createSpy('reload').and.resolveTo();
    refresh = jasmine.createSpy('refresh').and.resolveTo();
    const bucket = {
      upload: async () => ({ error: null }),
      remove: async () => ({ error: null }),
      getPublicUrl: (path: string) => ({ data: { publicUrl: `https://x.supabase.co/${path}` } }),
    };
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: SupabaseService,
          useValue: { client: { storage: { from: () => bucket }, from: () => ({ insert }) } },
        },
        { provide: CoinCatalogService, useValue: { reload } },
        { provide: CollectionService, useValue: { refresh } },
      ],
    });
    service = TestBed.inject(CoinAdminService);
  });

  it('reads the catalog and the collection again after adding a series', async () => {
    await service.addSeries(await newSeries());
    expect(insert).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('leaves both alone when the series could not be added', async () => {
    insert.and.resolveTo({ error: { code: '23505' } });
    await expectAsync(service.addSeries(await newSeries())).toBeRejected();
    expect(reload).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });
});
