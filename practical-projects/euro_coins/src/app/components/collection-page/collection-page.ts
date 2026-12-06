import { Component, ChangeDetectionStrategy, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { CollectionStatsComponent } from '../collection-stats/collection-stats';
import { CollectionGridComponent } from '../collection-grid/collection-grid';
import { BackToTop } from '../back-to-top/back-to-top';
import { CoinDialogComponent } from '../coin-dialog/coin-dialog';
import { CoinRecognizerService } from '../../services/native/coin-recognizer.service';

@Component({
  selector: 'app-collection-page',
  standalone: true,
  imports: [
    CollectionStatsComponent,
    CollectionGridComponent,
    BackToTop,
    CoinDialogComponent,
    RouterLink,
  ],
  templateUrl: './collection-page.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './collection-page.css',
})
export class CollectionPageComponent {
  /** The camera button is shown in the iOS app only */
  protected readonly recognizer = inject(CoinRecognizerService);
}
