import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { CoinRecognizerService } from '../services/native/coin-recognizer.service';

/** The Recognize Coin page exists in the iOS app only */
export const recognizerGuard: CanActivateFn = () =>
  inject(CoinRecognizerService).supported || inject(Router).createUrlTree(['/collection']);
