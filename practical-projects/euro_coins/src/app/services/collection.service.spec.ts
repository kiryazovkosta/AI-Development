import { WritableSignal, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { DENOMINATIONS, EURO_COUNTRIES } from '../data/euro-countries.data';
import { CoinInfo, Denomination } from '../models/coin.models';
import { AuthService, AuthUser } from './auth.service';
import { CoinCatalogService } from './coin-catalog.service';
import { CoinDataService } from './coin-data.service';
import { CollectionService } from './collection.service';
import { LOAD_RETRY_DELAYS_MS, SAVE_DEBOUNCE_MS } from './owned-coins-sync';
import { SupabaseService } from './supabase.service';

interface LoadResult {
  data: { owned_coins: string[] } | null;
  error: unknown;
}
interface ChangeArgs {
  p_user_id: string;
  p_add: string[];
  p_remove: string[];
}
interface ChangeResult {
  data: string[] | null;
  error: unknown;
}

const USER: AuthUser = { uid: 'user-1', email: 'collector@example.com' };

// Belgium's €1 has three series; every other coin has one
const BE_1E: CoinInfo = {
  countryCode: 'BE',
  denomination: '1e',
  description: null,
  details: [],
  series: [1, 2, 3].map((n) => ({
    seriesNo: n,
    years: '',
    startYear: 2000 + n,
    design: '',
    image: '',
    thumb: '',
  })),
};

/** Lets pending promise callbacks run; jasmine.clock() only fakes timers */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

describe('CollectionService', () => {
  let service: CollectionService;
  let currentUser: WritableSignal<AuthUser | null>;
  let load: jasmine.Spy<() => Promise<LoadResult>>;
  let change: jasmine.Spy<(name: string, args: ChangeArgs) => Promise<ChangeResult>>;
  /** What the change function has stored */
  let stored: string[];
  let beforeSignOut: (() => Promise<void>) | undefined;

  beforeEach(() => {
    jasmine.clock().install();
    spyOn(console, 'error');

    currentUser = signal<AuthUser | null>(null);
    load = jasmine.createSpy('load').and.resolveTo({ data: null, error: null });
    stored = [];
    change = jasmine.createSpy('change').and.callFake(applyChange);
    beforeSignOut = undefined;

    const client = {
      from: () => ({
        select: () => ({ eq: () => ({ maybeSingle: () => load() }) }),
      }),
      rpc: (name: string, args: ChangeArgs) => change(name, args),
    };

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: SupabaseService, useValue: { client } },
        {
          provide: AuthService,
          useValue: {
            currentUser,
            isLoading: signal(false),
            onBeforeSignOut: (task: () => Promise<void>) => (beforeSignOut = task),
          },
        },
        {
          provide: CoinDataService,
          useValue: { countries: signal(EURO_COUNTRIES), denominations: signal(DENOMINATIONS) },
        },
        {
          provide: CoinCatalogService,
          useValue: {
            coins: signal([BE_1E]),
            getCoin: (countryCode: string, denomination: Denomination) =>
              countryCode === 'BE' && denomination === '1e' ? BE_1E : undefined,
          },
        },
      ],
    });
    service = TestBed.inject(CollectionService);
  });

  afterEach(() => jasmine.clock().uninstall());

  /** Does what change_owned_coins does in the database */
  async function applyChange(_name: string, args: ChangeArgs): Promise<ChangeResult> {
    stored = [...new Set([...stored, ...args.p_add])].filter((id) => !args.p_remove.includes(id));
    return { data: stored, error: null };
  }

  async function signIn(): Promise<void> {
    currentUser.set(USER);
    TestBed.tick();
    await settle();
  }

  /** Runs effects, then lets the save debounce run out */
  async function afterDebounce(): Promise<void> {
    TestBed.tick();
    jasmine.clock().tick(SAVE_DEBOUNCE_MS);
    await settle();
  }

  function lastChange(): ChangeArgs {
    return change.calls.mostRecent().args[1];
  }

  describe('loading', () => {
    it('never saves, and blocks edits, when the collection cannot be loaded', async () => {
      load.and.resolveTo({ data: null, error: new Error('network down') });

      await signIn();
      for (const ms of LOAD_RETRY_DELAYS_MS) {
        jasmine.clock().tick(ms);
        await settle();
      }

      expect(load).toHaveBeenCalledTimes(LOAD_RETRY_DELAYS_MS.length + 1);
      expect(service.syncError()).toBe('load');
      expect(service.isReady()).toBeFalse();

      service.toggleCoin('AT', '1c');
      await afterDebounce();

      expect(service.hasCoin('AT', '1c')).toBeFalse();
      expect(change).not.toHaveBeenCalled();
    });

    it('retries a failed load and recovers', async () => {
      load.and.returnValues(
        Promise.resolve({ data: null, error: new Error('blip') }),
        Promise.resolve({ data: { owned_coins: ['AT-1c'] }, error: null })
      );

      await signIn();
      expect(service.isReady()).toBeFalse();

      jasmine.clock().tick(LOAD_RETRY_DELAYS_MS[0]);
      await settle();

      expect(service.isReady()).toBeTrue();
      expect(service.syncError()).toBeNull();
      expect(service.hasCoin('AT', '1c')).toBeTrue();
    });

    it('does not write back the collection it just loaded', async () => {
      load.and.resolveTo({ data: { owned_coins: ['AT-1c', 'BE-1e@2'] }, error: null });

      await signIn();
      await afterDebounce();

      expect(service.isReady()).toBeTrue();
      expect(change).not.toHaveBeenCalled();
    });

    it('clears the collection on sign-out', async () => {
      load.and.resolveTo({ data: { owned_coins: ['AT-1c'] }, error: null });
      await signIn();

      currentUser.set(null);
      TestBed.tick();

      expect(service.isReady()).toBeFalse();
      expect(service.hasCoin('AT', '1c')).toBeFalse();
    });
  });

  describe('saving', () => {
    it('saves changes once, after the debounce', async () => {
      await signIn();

      service.toggleCoin('AT', '1c');
      service.toggleCoin('AT', '2c');
      TestBed.tick();
      jasmine.clock().tick(SAVE_DEBOUNCE_MS - 1);
      await settle();
      expect(change).not.toHaveBeenCalled();

      jasmine.clock().tick(1);
      await settle();
      expect(change).toHaveBeenCalledTimes(1);
      expect(change.calls.mostRecent().args[0]).toBe('change_owned_coins');
      expect(lastChange().p_user_id).toBe(USER.uid);
      expect(lastChange().p_add).toEqual(['AT-1c', 'AT-2c']);
    });

    it('saves a pending change right away before sign-out', async () => {
      await signIn();

      service.toggleCoin('AT', '1c');
      TestBed.tick();
      expect(beforeSignOut).toBeDefined();
      await beforeSignOut!();

      expect(change).toHaveBeenCalledTimes(1);
      expect(lastChange().p_add).toEqual(['AT-1c']);
    });

    it('never has two saves in flight, and the newest state lands last', async () => {
      let finishFirst!: (result: ChangeResult) => void;
      change.and.returnValue(new Promise((resolve) => (finishFirst = resolve)));
      await signIn();

      service.toggleCoin('AT', '1c');
      await afterDebounce();
      service.toggleCoin('AT', '2c');
      await afterDebounce();
      expect(change).toHaveBeenCalledTimes(1);

      change.and.resolveTo({ data: ['AT-1c', 'AT-2c'], error: null });
      finishFirst({ data: ['AT-1c'], error: null });
      await settle();

      expect(change).toHaveBeenCalledTimes(2);
      expect(lastChange().p_add).toEqual(['AT-2c']);
      expect(service.hasCoin('AT', '1c')).toBeTrue();
      expect(service.hasCoin('AT', '2c')).toBeTrue();
    });

    it('reports a failed save and saves again on retry', async () => {
      change.and.resolveTo({ data: null, error: new Error('down') });
      await signIn();

      service.toggleCoin('AT', '1c');
      await afterDebounce();
      expect(service.syncError()).toBe('save');

      change.and.callFake(applyChange);
      service.retry();
      await settle();

      expect(change).toHaveBeenCalledTimes(2);
      expect(lastChange().p_add).toEqual(['AT-1c']);
      expect(service.syncError()).toBeNull();
    });
  });

  describe('with a second device', () => {
    function comeBack(): void {
      document.dispatchEvent(new Event('visibilitychange'));
    }

    it('keeps coins added elsewhere when saving from an old copy of the list', async () => {
      load.and.resolveTo({ data: { owned_coins: ['DE-1e'] }, error: null });
      await signIn();
      stored = ['DE-1e', 'FR-1e', 'IT-1e'];

      service.toggleCoin('ES', '1e');
      await afterDebounce();

      expect(stored).toEqual(['DE-1e', 'FR-1e', 'IT-1e', 'ES-1e']);
      expect(service.hasCoin('FR', '1e')).toBeTrue();
    });

    it('removes only the coin that was unmarked here', async () => {
      load.and.resolveTo({ data: { owned_coins: ['DE-1e', 'ES-1e'] }, error: null });
      await signIn();
      stored = ['DE-1e', 'ES-1e', 'FR-1e'];

      service.toggleCoin('DE', '1e');
      await afterDebounce();

      expect(stored).toEqual(['ES-1e', 'FR-1e']);
    });

    it('shows changes made elsewhere when the app comes back', async () => {
      load.and.resolveTo({ data: { owned_coins: ['DE-1e'] }, error: null });
      await signIn();

      load.and.resolveTo({ data: { owned_coins: ['FR-1e'] }, error: null });
      comeBack();
      await settle();

      expect(service.hasCoin('FR', '1e')).toBeTrue();
      expect(service.hasCoin('DE', '1e')).toBeFalse();
      expect(change).not.toHaveBeenCalled();
    });

    it('keeps a change made while the list is being refreshed', async () => {
      await signIn();
      let finishRefresh!: (result: LoadResult) => void;
      load.and.returnValue(new Promise((resolve) => (finishRefresh = resolve)));
      comeBack();
      service.toggleCoin('ES', '1e');
      finishRefresh({ data: { owned_coins: ['FR-1e'] }, error: null });
      await settle();

      expect(service.hasCoin('ES', '1e')).toBeTrue();
      expect(service.hasCoin('FR', '1e')).toBeTrue();
      await afterDebounce();
      expect(lastChange().p_add).toEqual(['ES-1e']);
    });

    it('drops a refresh that a save has overtaken', async () => {
      await signIn();
      let finishRefresh!: (result: LoadResult) => void;
      load.and.returnValue(new Promise((resolve) => (finishRefresh = resolve)));
      comeBack();
      service.toggleCoin('ES', '1e');
      await afterDebounce();
      finishRefresh({ data: { owned_coins: [] }, error: null });
      await settle();

      expect(service.hasCoin('ES', '1e')).toBeTrue();
    });

    it('keeps the list on screen when a refresh fails', async () => {
      spyOn(console, 'warn');
      load.and.resolveTo({ data: { owned_coins: ['DE-1e'] }, error: null });
      await signIn();

      load.and.resolveTo({ data: null, error: new Error('offline') });
      comeBack();
      await settle();

      expect(service.hasCoin('DE', '1e')).toBeTrue();
      expect(service.syncError()).toBeNull();
    });

    it('keeps the first series of a coin that got a second one', async () => {
      // What the database trigger leaves for an owner of the coin before series 2 was added
      load.and.resolveTo({ data: { owned_coins: ['BE-1e', 'BE-1e@1'] }, error: null });
      await signIn();
      expect(service.hasSeries('BE', '1e', 1)).toBeTrue();

      service.toggleSeries('BE', '1e', 2);
      service.toggleSeries('BE', '1e', 2);

      expect(service.hasCoin('BE', '1e')).toBeTrue();
      expect(service.hasSeries('BE', '1e', 1)).toBeTrue();
    });

    it('counts a coin as owned when only one of its series is stored', async () => {
      load.and.resolveTo({ data: { owned_coins: ['BE-1e@2'] }, error: null });
      await signIn();

      expect(service.hasCoin('BE', '1e')).toBeTrue();
    });
  });

  describe('series', () => {
    it('unmarking a coin unmarks every series of it', async () => {
      load.and.resolveTo({ data: { owned_coins: ['BE-1e', 'BE-1e@1', 'BE-1e@3'] }, error: null });
      await signIn();
      expect(service.countOwnedSeries('BE', '1e')).toBe(2);

      service.toggleCoin('BE', '1e');

      expect(service.hasCoin('BE', '1e')).toBeFalse();
      expect(service.countOwnedSeries('BE', '1e')).toBe(0);
    });

    it('counts a coin as owned while any of its series is owned', async () => {
      await signIn();

      service.toggleSeries('BE', '1e', 2);
      expect(service.hasCoin('BE', '1e')).toBeTrue();
      expect(service.hasSeries('BE', '1e', 2)).toBeTrue();
      expect(service.hasSeries('BE', '1e', 1)).toBeFalse();
      expect(service.collectedSeriesCount()).toBe(1);

      service.toggleSeries('BE', '1e', 2);
      expect(service.hasCoin('BE', '1e')).toBeFalse();
    });
  });

  describe('progress', () => {
    it('rounds down, so 199 of 200 coins is 99%', async () => {
      const allCoins = EURO_COUNTRIES.flatMap((c) => DENOMINATIONS.map((d) => `${c.code}-${d.value}`));
      load.and.resolveTo({ data: { owned_coins: allCoins.slice(0, 199) }, error: null });

      await signIn();

      expect(service.totalCoins()).toBe(200);
      expect(service.collectedCount()).toBe(199);
      expect(service.collectionProgress()).toBe(99);
    });
  });
});
