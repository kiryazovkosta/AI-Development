import { Injectable } from '@angular/core';
import { Capacitor, registerPlugin } from '@capacitor/core';

/*
 * The CoinRecognizer Capacitor plugin (plugins/coin-recognizer). It has an iOS implementation
 * only: on Android and in a browser the feature is hidden, see CoinRecognizerService.supported.
 */

export type PhotoSource = 'camera' | 'photos';

export interface CoinPrediction {
  /** Model class label, see utils/coin-label.utils.ts */
  label: string;
  /** 0...1 */
  confidence: number;
}

export interface RecognitionResult {
  /** The user closed the camera or the photo library without picking a photo */
  cancelled: boolean;
  /** Best first */
  predictions: CoinPrediction[];
  /** Small JPEG data URL of the photo; only kept in memory */
  preview?: string;
}

export interface RecognizerStatus {
  cameraAvailable: boolean;
  modelAvailable: boolean;
  /** MODEL_MISSING or MODEL_LOAD_FAILED when modelAvailable is false */
  modelError?: string;
}

interface CoinRecognizerPlugin {
  getStatus(): Promise<RecognizerStatus>;
  recognize(options: { source: PhotoSource; maxResults?: number }): Promise<RecognitionResult>;
}

const CoinRecognizer = registerPlugin<CoinRecognizerPlugin>('CoinRecognizer');

/** Error codes the plugin rejects with */
export type RecognizerErrorCode =
  | 'MODEL_MISSING'
  | 'MODEL_LOAD_FAILED'
  | 'PERMISSION_DENIED'
  | 'UNAVAILABLE'
  | 'BUSY'
  | 'NO_IMAGE'
  | 'RECOGNITION_FAILED';

export function recognizerErrorCode(error: unknown): string | undefined {
  return (error as { code?: string } | null)?.code;
}

@Injectable({ providedIn: 'root' })
export class CoinRecognizerService {
  /** Coin recognition is an iPhone feature for now */
  readonly supported =
    Capacitor.getPlatform() === 'ios' && Capacitor.isPluginAvailable('CoinRecognizer');

  getStatus(): Promise<RecognizerStatus> {
    return CoinRecognizer.getStatus();
  }

  /** Opens the camera (or the photo library) and recognises the coin on the photo */
  recognize(source: PhotoSource, maxResults = 3): Promise<RecognitionResult> {
    return CoinRecognizer.recognize({ source, maxResults });
  }
}
