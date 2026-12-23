import { Injectable, computed, inject } from '@angular/core';
import { Denomination } from '../models/coin.models';
import { generateCoinId, generateSeriesId, isSeriesId } from '../utils/coin.utils';
import { CoinCatalogService } from './coin-catalog.service';
import { CoinDataService } from './coin-data.service';
import { OwnedCoinsSync } from './owned-coins-sync';

@Injectable({
  providedIn: 'root',
})
export class CollectionService {
  private readonly coinDataService = inject(CoinDataService);
  private readonly catalogService = inject(CoinCatalogService);

  private readonly countries = computed(() => this.coinDataService.countries());
  private readonly denominations = computed(() => this.coinDataService.denominations());

  // The set holds "BE-1e" for a coin (country + denomination) and "BE-1e@2" for one series
  // of a coin that has several. Single-series coins have no series entry: owning the coin
  // means owning its only series.
  private readonly sync = new OwnedCoinsSync({
    table: 'owned_coins',
    column: 'owned_coins',
    changeFunction: 'change_owned_coins',
    normalize: withCoinsOfSeries,
  });
  private readonly ownedCoinsSet = this.sync.owned;

  /** The collection can't be edited until it has been read from Supabase */
  readonly isReady = this.sync.isReady;
  readonly isLoading = this.sync.isLoading;
  readonly isSaving = this.sync.isSaving;
  readonly syncError = this.sync.error;

  readonly totalCoins = computed(() => this.countries().length * this.denominations().length);

  readonly collectedCount = computed(
    () => Array.from(this.ownedCoinsSet()).filter((id) => !isSeriesId(id)).length
  );

  // Rounded down, so the bar never reads 100% while a coin is still missing
  readonly collectionProgress = computed(() => percent(this.collectedCount(), this.totalCoins()));

  /** Every series of every coin; falls back to one per coin until the catalog is loaded */
  readonly totalSeries = computed(() => {
    const coins = this.catalogService.coins();
    return coins.length
      ? coins.reduce((sum, coin) => sum + coin.series.length, 0)
      : this.totalCoins();
  });

  readonly collectedSeriesCount = computed(() =>
    this.catalogService
      .coins()
      .reduce((sum, coin) => sum + this.countOwnedSeries(coin.countryCode, coin.denomination), 0)
  );

  readonly seriesProgress = computed(() =>
    percent(this.collectedSeriesCount(), this.totalSeries())
  );

  hasCoin(countryCode: string, denomination: Denomination): boolean {
    return this.ownedCoinsSet().has(generateCoinId(countryCode, denomination));
  }

  toggleCoin(countryCode: string, denomination: Denomination): void {
    const coinId = generateCoinId(countryCode, denomination);
    this.sync.edit((ids) => {
      if (!ids.delete(coinId)) {
        ids.add(coinId);
        return;
      }
      // Not owning the coin means owning none of its series
      for (const id of [...ids]) {
        if (id.startsWith(coinId + '@')) ids.delete(id);
      }
    });
  }

  seriesCount(countryCode: string, denomination: Denomination): number {
    return this.catalogService.getCoin(countryCode, denomination)?.series.length ?? 1;
  }

  hasSeries(countryCode: string, denomination: Denomination, seriesNo: number): boolean {
    if (this.seriesCount(countryCode, denomination) <= 1) {
      return this.hasCoin(countryCode, denomination);
    }
    return this.ownedCoinsSet().has(generateSeriesId(countryCode, denomination, seriesNo));
  }

  countOwnedSeries(countryCode: string, denomination: Denomination): number {
    const count = this.seriesCount(countryCode, denomination);
    if (count <= 1) return this.hasCoin(countryCode, denomination) ? 1 : 0;
    let owned = 0;
    for (let n = 1; n <= count; n++) {
      if (this.ownedCoinsSet().has(generateSeriesId(countryCode, denomination, n))) owned++;
    }
    return owned;
  }

  /**
   * Multi-series coins are marked per series, from the details dialog only. The coin itself
   * ("BE-1e") counts as owned while at least one of its series is owned.
   */
  toggleSeries(countryCode: string, denomination: Denomination, seriesNo: number): void {
    const count = this.seriesCount(countryCode, denomination);
    if (count <= 1) {
      this.toggleCoin(countryCode, denomination);
      return;
    }
    const coinId = generateCoinId(countryCode, denomination);
    const seriesId = generateSeriesId(countryCode, denomination, seriesNo);
    this.sync.edit((ids) => {
      if (!ids.delete(seriesId)) ids.add(seriesId);
      let anyOwned = false;
      for (let n = 1; n <= count; n++) {
        if (ids.has(generateSeriesId(countryCode, denomination, n))) anyOwned = true;
      }
      if (anyOwned) ids.add(coinId);
      else ids.delete(coinId);
    });
  }

  /** Saves any unsaved change now and resolves once every save is done */
  flush(): Promise<void> {
    return this.sync.flush();
  }

  /** Reads the collection again, keeping changes that aren't saved yet */
  refresh(): Promise<void> {
    return this.sync.refresh();
  }

  /** Tries the failed load or save again */
  retry(): void {
    this.sync.retry();
  }
}

/**
 * Owning a series means owning its coin. One device may remove a coin's last series while another
 * adds a different one, which leaves the new series stored without its coin.
 */
function withCoinsOfSeries(ids: Set<string>): Set<string> {
  const result = new Set(ids);
  for (const id of ids) {
    if (isSeriesId(id)) result.add(id.split('@')[0]);
  }
  return result;
}

function percent(part: number, total: number): number {
  return total ? Math.floor((part / total) * 100) : 0;
}
