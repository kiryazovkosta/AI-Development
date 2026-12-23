import { DOCUMENT } from '@angular/common';
import { computed, effect, inject, signal, untracked } from '@angular/core';
import { AuthService } from './auth.service';
import { SupabaseService } from './supabase.service';

/** Changes are saved this long after the last toggle */
export const SAVE_DEBOUNCE_MS = 500;
/** Waits between attempts when loading the collection fails */
export const LOAD_RETRY_DELAYS_MS = [1000, 2000, 4000];

/** 'load': the collection could not be read. 'save': the latest changes are not stored yet. */
export type SyncError = 'load' | 'save';

export interface OwnedCoinsSource {
  /** Table with one row per user */
  table: string;
  /** Its text[] column with the owned ids */
  column: string;
  /** Database function that adds and removes single ids and returns the stored list */
  changeFunction: string;
  /** Repairs a list that was merged from changes made on several devices */
  normalize?: (ids: Set<string>) => Set<string>;
}

interface Change {
  add: string[];
  remove: string[];
}

/**
 * Keeps the signed-in user's list of owned coins in step with Supabase.
 *
 * The same collection can be open on several devices, so only the differences from the last known
 * stored list are sent, never the whole list: an old copy can't wipe out coins added elsewhere.
 * The list is read again when the app comes back to the foreground.
 *
 * Create it in an injection context, e.g. as a field of a service.
 */
export class OwnedCoinsSync {
  private readonly supabase = inject(SupabaseService).client;
  private readonly authService = inject(AuthService);
  private readonly document = inject(DOCUMENT);

  private readonly ownedSignal = signal<Set<string>>(new Set());
  /** The user whose list was read. Nothing can be edited or saved until it is the current user. */
  private readonly loadedUid = signal<string | null>(null);
  private readonly loadingSignal = signal(false);
  private readonly savingSignal = signal(false);
  private readonly errorSignal = signal<SyncError | null>(null);

  /** What Supabase held when last heard from; the unsaved changes are the difference from it */
  private stored = new Set<string>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  /** Saves run one at a time, so an older answer can never replace a newer one */
  private saveQueue: Promise<void> = Promise.resolve();
  /** Bumped when a save or refresh starts; a refresh overtaken by either is dropped */
  private revision = 0;
  /** Bumped on every login and logout; work that finds it changed has been superseded */
  private generation = 0;

  readonly owned = this.ownedSignal.asReadonly();
  readonly isLoading = this.loadingSignal.asReadonly();
  readonly isSaving = this.savingSignal.asReadonly();
  readonly error = this.errorSignal.asReadonly();
  readonly isReady = computed(() => {
    const user = this.authService.currentUser();
    return user !== null && this.loadedUid() === user.uid;
  });

  constructor(private readonly source: OwnedCoinsSource) {
    effect(() => {
      const user = this.authService.currentUser();
      if (user) {
        untracked(() => void this.load(user.uid));
      } else if (!this.authService.isLoading()) {
        untracked(() => this.reset());
      }
    });

    // Store the last changes before signing out, and when the tab, browser or native app goes to
    // the background (it may never return). Coming back, or back online, catches up.
    this.authService.onBeforeSignOut(() => this.flush());
    this.document.addEventListener('visibilitychange', () => {
      if (this.document.visibilityState === 'hidden') void this.flush();
      else this.catchUp();
    });
    this.document.defaultView?.addEventListener('online', () => this.catchUp());
  }

  /** Changes the list and saves it shortly after. Ignored until the list has loaded. */
  edit(change: (ids: Set<string>) => void): void {
    if (!this.isReady()) return;
    const next = new Set(this.ownedSignal());
    change(next);
    this.ownedSignal.set(next);
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.flush(), SAVE_DEBOUNCE_MS);
  }

  /** Saves any unsaved change now and resolves once every save is done */
  flush(): Promise<void> {
    this.cancelTimer();
    const uid = this.loadedUid();
    if (uid !== null) {
      const generation = this.generation;
      this.saveQueue = this.saveQueue.then(() =>
        generation === this.generation ? this.save(uid) : undefined
      );
    }
    return this.saveQueue;
  }

  /** Tries the failed load or save again */
  retry(): void {
    const user = this.authService.currentUser();
    if (!user) return;
    if (this.errorSignal() === 'load') void this.load(user.uid);
    else if (this.errorSignal() === 'save') void this.flush();
  }

  private catchUp(): void {
    if (this.errorSignal()) this.retry();
    else void this.refresh();
  }

  private async load(uid: string): Promise<void> {
    this.reset();
    const generation = this.generation;
    this.loadingSignal.set(true);
    for (let attempt = 0; ; attempt++) {
      try {
        const ids = await this.read(uid);
        if (generation !== this.generation) return;
        this.accept(ids, { add: [], remove: [] });
        this.loadedUid.set(uid);
        this.loadingSignal.set(false);
        return;
      } catch (error) {
        if (generation !== this.generation) return;
        console.error(`Failed to load ${this.source.table} from Supabase:`, error);
        if (attempt >= LOAD_RETRY_DELAYS_MS.length) {
          this.errorSignal.set('load');
          this.loadingSignal.set(false);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, LOAD_RETRY_DELAYS_MS[attempt]));
        if (generation !== this.generation) return;
      }
    }
  }

  /** Picks up changes made on other devices, keeping the ones made here that aren't saved yet */
  private async refresh(): Promise<void> {
    const uid = this.loadedUid();
    // A save in progress brings back the latest list itself
    if (uid === null || this.savingSignal()) return;
    const generation = this.generation;
    const revision = ++this.revision;
    try {
      const ids = await this.read(uid);
      if (generation !== this.generation || revision !== this.revision) return;
      this.accept(ids, difference(this.stored, this.ownedSignal()));
    } catch (error) {
      // The list on screen still works, and saving sends only changes, so this can wait
      console.warn(`Failed to refresh ${this.source.table}:`, error);
    }
  }

  private async save(uid: string): Promise<void> {
    const generation = this.generation;
    const sent = this.ownedSignal();
    const change = difference(this.stored, sent);
    if (!change.add.length && !change.remove.length) {
      if (this.errorSignal() === 'save') this.errorSignal.set(null);
      return;
    }

    this.revision++;
    this.savingSignal.set(true);
    try {
      const { data, error } = await this.supabase.rpc(this.source.changeFunction, {
        p_user_id: uid,
        p_add: change.add,
        p_remove: change.remove,
      });
      if (error) throw error;
      if (generation !== this.generation) return;
      this.accept(data as string[], difference(sent, this.ownedSignal()));
      if (this.errorSignal() === 'save') this.errorSignal.set(null);
    } catch (error) {
      console.error(`Failed to save ${this.source.table} to Supabase:`, error);
      // Only report it while that user is still signed in
      if (generation === this.generation) this.errorSignal.set('save');
    } finally {
      this.savingSignal.set(false);
    }
  }

  private async read(uid: string): Promise<string[]> {
    const { data, error } = await this.supabase
      .from(this.source.table)
      .select(this.source.column)
      .eq('user_id', uid)
      .maybeSingle();
    if (error) throw error;
    // No row yet means a new user with an empty collection
    const row = data as Record<string, string[] | null> | null;
    return row?.[this.source.column] ?? [];
  }

  /** Takes over the stored list and puts the changes not saved yet back on top */
  private accept(ids: string[], unsaved: Change): void {
    this.stored = new Set(ids);
    const next = new Set(ids);
    for (const id of unsaved.remove) next.delete(id);
    for (const id of unsaved.add) next.add(id);
    this.ownedSignal.set(this.source.normalize?.(next) ?? next);
  }

  private reset(): void {
    this.generation++;
    this.cancelTimer();
    this.stored = new Set();
    this.loadedUid.set(null);
    this.ownedSignal.set(new Set());
    this.errorSignal.set(null);
    this.loadingSignal.set(false);
  }

  private cancelTimer(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
  }
}

function difference(from: Set<string>, to: Set<string>): Change {
  return {
    add: [...to].filter((id) => !from.has(id)),
    remove: [...from].filter((id) => !to.has(id)),
  };
}
