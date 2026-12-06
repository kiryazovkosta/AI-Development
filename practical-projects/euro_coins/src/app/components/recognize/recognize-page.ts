import { PercentPipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { CommemorativeCoin, Denomination } from '../../models/coin.models';
import { CoinCatalogService } from '../../services/coin-catalog.service';
import { CoinDataService } from '../../services/coin-data.service';
import { CollectionService } from '../../services/collection.service';
import { CommemorativeService } from '../../services/commemorative.service';
import {
  CoinPrediction,
  CoinRecognizerService,
  PhotoSource,
  recognizerErrorCode,
} from '../../services/native/coin-recognizer.service';
import { parseCoinLabel } from '../../utils/coin-label.utils';
import { CoinDialogComponent } from '../coin-dialog/coin-dialog';
import { CommemorativeDialogComponent } from '../commemoratives/commemorative-dialog';

/** Below this the best guess is shown with a "not sure" hint */
const CONFIDENT = 0.5;

/** One coin a guess may stand for */
interface MatchOption {
  /** Shown on the button when the guess stands for several coins, e.g. "2 cent" or "Austria" */
  name: string;
  owned: boolean;
  toggle: () => void;
}

/** One guess of the model, matched to the catalog */
interface CoinMatch {
  label: string;
  confidence: number;
  title: string;
  subtitle: string;
  thumb: string;
  open: () => void;
  /**
   * One coin, or several that look the same in a photo: same design in 1, 2 and 5 cent, or
   * every country's coin of a joint issue. The user then picks the right one.
   */
  options: MatchOption[];
}

type State = 'idle' | 'working' | 'done';

/**
 * Takes a photo of a coin (iPhone only) and shows what the Core ML model thinks it is, with a
 * button to add the coin to the collection. The photo never leaves memory: the plugin returns
 * only a small preview, which is dropped when the page closes.
 */
@Component({
  selector: 'app-recognize-page',
  standalone: true,
  imports: [PercentPipe, RouterLink, CoinDialogComponent, CommemorativeDialogComponent],
  templateUrl: './recognize-page.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './recognize-page.css',
})
export class RecognizePageComponent implements OnInit {
  private readonly recognizer = inject(CoinRecognizerService);
  private readonly catalog = inject(CoinCatalogService);
  private readonly coinData = inject(CoinDataService);
  private readonly collection = inject(CollectionService);
  private readonly commemoratives = inject(CommemorativeService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private destroyed = false;

  protected readonly state = signal<State>('idle');
  protected readonly error = signal<string | null>(null);
  /** The model isn't in this build or doesn't load on this iOS version */
  protected readonly modelProblem = signal<string | null>(null);
  protected readonly cameraAvailable = signal(true);
  protected readonly preview = signal<string | null>(null);
  private readonly predictions = signal<CoinPrediction[]>([]);

  protected readonly matches = computed<CoinMatch[]>(() =>
    this.predictions()
      .map((p) => this.match(p))
      .filter((m): m is CoinMatch => m !== null)
  );

  protected readonly unsure = computed(() => (this.matches()[0]?.confidence ?? 0) < CONFIDENT);

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.destroyed = true));
  }

  async ngOnInit(): Promise<void> {
    try {
      const status = await this.recognizer.getStatus();
      this.cameraAvailable.set(status.cameraAvailable);
      if (!status.modelAvailable) {
        this.modelProblem.set(this.modelMessage(status.modelError));
        return;
      }
    } catch (error) {
      console.error('Coin recognizer unavailable:', error);
      this.modelProblem.set('Coin recognition is not available in this build of the app.');
      return;
    }

    // The camera button on the home page opens this page with ?source=camera
    const source = this.route.snapshot.queryParamMap.get('source');
    if (source === 'camera' || source === 'photos') {
      // Drop the parameter, so going back to this page doesn't open the camera again
      void this.router.navigate([], { queryParams: {}, replaceUrl: true });
      void this.recognize(source);
    }
  }

  protected async recognize(source: PhotoSource): Promise<void> {
    if (this.state() === 'working') return;
    this.state.set('working');
    this.error.set(null);
    try {
      const result = await this.recognizer.recognize(source, 3);
      if (this.destroyed) return;
      if (result.cancelled) {
        // Keep showing the previous result, if there was one
        this.state.set(this.predictions().length ? 'done' : 'idle');
        return;
      }
      this.preview.set(result.preview ?? null);
      this.predictions.set(result.predictions);
      this.state.set('done');
    } catch (error) {
      if (this.destroyed) return;
      console.error('Coin recognition failed:', error);
      const code = recognizerErrorCode(error);
      if (code === 'MODEL_MISSING' || code === 'MODEL_LOAD_FAILED') {
        this.modelProblem.set(this.modelMessage(code));
      } else {
        this.error.set(this.errorMessage(code));
      }
      this.state.set(this.predictions().length ? 'done' : 'idle');
    }
  }

  private match(prediction: CoinPrediction): CoinMatch | null {
    const label = parseCoinLabel(prediction.label);
    if (!label) return null;
    const guess = { label: prediction.label, confidence: prediction.confidence };

    switch (label.kind) {
      case 'commemorative': {
        const coin = this.commemoratives.coins().find((c) => c.id === label.id);
        if (!coin) return null;
        return {
          ...guess,
          title: `${coin.country} · €2 commemorative`,
          subtitle: `${coin.year} · ${coin.feature}`,
          thumb: coin.thumb,
          open: () => this.commemoratives.open(coin.id),
          options: [this.commemorativeOption(coin)],
        };
      }

      case 'joint-issue': {
        const coins = this.commemoratives
          .coins()
          .filter((c) => c.joint && c.year === label.year)
          .sort((a, b) => a.country.localeCompare(b.country));
        if (!coins.length) return null;
        return {
          ...guess,
          title: `€2 joint issue ${label.year}`,
          subtitle: coins[0].feature.replace(/\s*\(variant\)$/, ''),
          thumb: coins[0].thumb,
          open: () => this.commemoratives.open(coins[0].id),
          options: coins.map((coin) => this.commemorativeOption(coin)),
        };
      }

      case 'series':
      case 'series-group': {
        const members = label.kind === 'series' ? [label] : label.members;
        const found = members.flatMap((m) => {
          const coin = this.catalog.getCoin(m.countryCode, m.denomination);
          const series = coin?.series.find((s) => s.seriesNo === m.seriesNo);
          return coin && series ? [{ ...m, coin, series }] : [];
        });
        if (!found.length) return null;
        const first = found[0];
        const country =
          this.coinData.countries().find((c) => c.code === first.countryCode)?.name ??
          first.countryCode;
        const values = found.map((f) => this.denominationLabel(f.denomination));
        return {
          ...guess,
          title: `${country} · ${values.join(' / ')}`,
          subtitle:
            first.coin.series.length > 1
              ? `${first.series.design} (${first.series.years})`
              : first.series.years,
          thumb: first.series.thumb,
          open: () => this.catalog.open(first.countryCode, first.denomination),
          options: found.map((f, i) => ({
            name: values[i],
            owned: this.collection.hasSeries(f.countryCode, f.denomination, f.seriesNo),
            toggle: () => this.collection.toggleSeries(f.countryCode, f.denomination, f.seriesNo),
          })),
        };
      }
    }
  }

  private commemorativeOption(coin: CommemorativeCoin): MatchOption {
    return {
      // Luxembourg issued two versions of the 2009 joint coin
      name: /\(variant\)$/.test(coin.feature) ? `${coin.country} (variant)` : coin.country,
      owned: this.commemoratives.isOwned(coin.id),
      toggle: () => this.commemoratives.toggle(coin.id),
    };
  }

  private denominationLabel(value: Denomination): string {
    return this.coinData.getDenominationByValue(value)?.label ?? value;
  }

  private modelMessage(code: string | undefined): string {
    return code === 'MODEL_LOAD_FAILED'
      ? 'The coin recognition model does not work on this iOS version. Please update iOS.'
      : 'Coin recognition is not available in this build of the app yet.';
  }

  private errorMessage(code: string | undefined): string {
    switch (code) {
      case 'PERMISSION_DENIED':
        return 'Camera access is off. Allow it in Settings → Euro Coins → Camera.';
      case 'UNAVAILABLE':
        return 'The camera is not available on this device.';
      default:
        return "Couldn't recognise the photo. Please try again.";
    }
  }
}
