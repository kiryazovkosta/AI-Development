import { Denomination } from '../models/coin.models';

/**
 * What a class label of the coin recognition model stands for. The labels are the folder names
 * written by ml/prepare_dataset.py:
 *   "BE-1e-s3"                         series 3 of the Belgian 1 euro coin
 *   "cc-2025-mc-marquisat-des-baux"    a EUR 2 commemorative coin, by its catalog id
 */
export type CoinLabel =
  | { kind: 'series'; countryCode: string; denomination: Denomination; seriesNo: number }
  | { kind: 'commemorative'; id: string };

const SERIES_LABEL = /^([A-Z]{2})-(1c|2c|5c|10c|20c|50c|1e|2e)-s(\d+)$/;
const COMMEMORATIVE_PREFIX = 'cc-';

export function parseCoinLabel(label: string): CoinLabel | null {
  const series = SERIES_LABEL.exec(label);
  if (series) {
    return {
      kind: 'series',
      countryCode: series[1],
      denomination: series[2] as Denomination,
      seriesNo: Number(series[3]),
    };
  }
  if (label.startsWith(COMMEMORATIVE_PREFIX) && label.length > COMMEMORATIVE_PREFIX.length) {
    return { kind: 'commemorative', id: label.slice(COMMEMORATIVE_PREFIX.length) };
  }
  return null;
}
