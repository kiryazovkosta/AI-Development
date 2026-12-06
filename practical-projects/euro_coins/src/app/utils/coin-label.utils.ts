import { Denomination } from '../models/coin.models';

/**
 * What a class label of the coin recognition model stands for. The labels are the folder names
 * written by ml/prepare_dataset.py:
 *   "BE-1e-s3"                         series 3 of the Belgian 1 euro coin
 *   "DE-1c-s1+DE-2c-s1+DE-5c-s1"       coins with the same design, which no photo can tell apart
 *   "cc-2025-mc-marquisat-des-baux"    a EUR 2 commemorative coin, by its catalog id
 *   "cc-joint-2022"                    every country's coin of that year's EUR 2 joint issue
 */
export interface SeriesLabel {
  kind: 'series';
  countryCode: string;
  denomination: Denomination;
  seriesNo: number;
}

export type CoinLabel =
  | SeriesLabel
  | { kind: 'series-group'; members: SeriesLabel[] }
  | { kind: 'commemorative'; id: string }
  | { kind: 'joint-issue'; year: number };

const SERIES_LABEL = /^([A-Z]{2})-(1c|2c|5c|10c|20c|50c|1e|2e)-s(\d+)$/;
const JOINT_LABEL = /^cc-joint-(\d{4})$/;
const COMMEMORATIVE_PREFIX = 'cc-';

function parseSeries(label: string): SeriesLabel | null {
  const series = SERIES_LABEL.exec(label);
  return series
    ? {
        kind: 'series',
        countryCode: series[1],
        denomination: series[2] as Denomination,
        seriesNo: Number(series[3]),
      }
    : null;
}

export function parseCoinLabel(label: string): CoinLabel | null {
  if (label.includes('+')) {
    const members = label.split('+').map(parseSeries);
    return members.length > 1 && members.every((m) => m !== null)
      ? { kind: 'series-group', members: members as SeriesLabel[] }
      : null;
  }
  const series = parseSeries(label);
  if (series) return series;
  const joint = JOINT_LABEL.exec(label);
  if (joint) return { kind: 'joint-issue', year: Number(joint[1]) };
  if (label.startsWith(COMMEMORATIVE_PREFIX) && label.length > COMMEMORATIVE_PREFIX.length) {
    return { kind: 'commemorative', id: label.slice(COMMEMORATIVE_PREFIX.length) };
  }
  return null;
}
