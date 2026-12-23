import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import {
  CommemorativeCatalog,
  CommemorativeCoin,
  CommemorativeYear,
} from '../models/coin.models';
import { AuthService } from './auth.service';
import { OwnedCoinsSync } from './owned-coins-sync';

const CATALOG_URL = 'assets/commemoratives/catalog.json';

/**
 * €2 commemorative coins: the bundled catalog (grouped by year, newest first) and the signed-in
 * user's own collection, stored as one row per user in the owned_commemoratives table.
 */
@Injectable({
  providedIn: 'root',
})
export class CommemorativeService {
  private readonly authService = inject(AuthService);
  private readonly sync = new OwnedCoinsSync({
    table: 'owned_commemoratives',
    column: 'coin_ids',
    changeFunction: 'change_owned_commemoratives',
  });

  private readonly catalog = signal<CommemorativeCoin[]>([]);
  private readonly ownedSet = this.sync.owned;
  private readonly selectedId = signal<string | null>(null);

  readonly coins = this.catalog.asReadonly();
  readonly error = this.sync.error;
  readonly isLoaded = this.sync.isReady;

  /** Years newest first; coins keep the ECB order within a year (newest issue first) */
  readonly years = computed<CommemorativeYear[]>(() => {
    const byYear = new Map<number, CommemorativeCoin[]>();
    for (const coin of this.catalog()) {
      const list = byYear.get(coin.year) ?? [];
      list.push(coin);
      byYear.set(coin.year, list);
    }
    return [...byYear.entries()]
      .sort(([a], [b]) => b - a)
      .map(([year, coins]) => ({ year, coins }));
  });

  readonly totalCount = computed(() => this.catalog().length);

  /** Only ids still in the catalog count, so a removed coin never inflates the numbers */
  readonly ownedCount = computed(() => {
    const owned = this.ownedSet();
    return this.catalog().filter((c) => owned.has(c.id)).length;
  });

  readonly progress = computed(() =>
    this.totalCount() ? Math.round((this.ownedCount() / this.totalCount()) * 100) : 0
  );

  readonly selectedCoin = computed(() => {
    const id = this.selectedId();
    return id ? this.catalog().find((c) => c.id === id) : undefined;
  });

  constructor() {
    this.loadCatalog();

    // The details dialog doesn't stay open for the next user
    effect(() => {
      this.authService.currentUser();
      untracked(() => this.selectedId.set(null));
    });
  }

  isOwned(id: string): boolean {
    return this.ownedSet().has(id);
  }

  ownedInYear(year: CommemorativeYear): number {
    const owned = this.ownedSet();
    return year.coins.filter((c) => owned.has(c.id)).length;
  }

  toggle(id: string): void {
    this.sync.edit((ids) => {
      if (!ids.delete(id)) ids.add(id);
    });
  }

  open(id: string): void {
    this.selectedId.set(id);
  }

  close(): void {
    this.selectedId.set(null);
  }

  /** Saves any unsaved change now and resolves once every save is done */
  flush(): Promise<void> {
    return this.sync.flush();
  }

  /** Tries a failed load or save again */
  retry(): void {
    this.sync.retry();
  }

  private async loadCatalog(): Promise<void> {
    try {
      const response = await fetch(CATALOG_URL);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      this.catalog.set(((await response.json()) as CommemorativeCatalog).coins);
    } catch (error) {
      console.error('Failed to load the commemorative coins catalog:', error);
    }
  }
}
