// Pure display logic for the popup: the relative 0-100% level scale and the
// per-user status derived from a snapshot. No DOM here, so it can be unit tested.

import { appliedGainDb, type EffectiveUser, type ParticipantSnapshot, type Settings } from '../src/messages';

/**
 * Relative UI scale shared by the target slider and every meter.
 * 70% is the default target (-24 dBFS RMS) and each 1% is 0.4 dB, so
 * 0% = -52 dBFS (silence for the target), 100% = -12 dBFS. It is a listening-level scale, not a
 * calibrated loudness unit.
 */
export const REF_PCT = 70;
export const REF_DB = -24;
export const DB_PER_PCT = 0.4;
/** Meter segments at/above this are red (very hot speech level). */
export const RED_PCT = 95;
/** Output peak at/above this (dBFS, before the limiter) counts as clipping. */
export const CLIP_PEAK_DB = -1;
/** Smoothed gain this far from where it is heading counts as "adjusting". */
export const ADJUSTING_DB = 1.5;

export const pctFromDb = (db: number): number => REF_PCT + (db - REF_DB) / DB_PER_PCT;
export const dbFromPct = (pct: number): number => REF_DB + (pct - REF_PCT) * DB_PER_PCT;
export const clampPct = (p: number): number => (p > 100 ? 100 : p < 0 ? 0 : p);
/** Meter position 0..100 for a dBFS value (-Infinity / silence -> 0). */
export const meterPct = (db: number): number => (Number.isFinite(db) ? clampPct(pctFromDb(db)) : 0);

export type Status = 'balanced' | 'above' | 'below' | 'adjusting' | 'silent' | 'muted' | 'locked' | 'clipping';

export const STATUS_LABEL: Record<Status, string> = {
  balanced: 'Balanced',
  above: 'Above target',
  below: 'Below target',
  adjusting: 'Adjusting',
  silent: 'Silent',
  muted: 'Muted',
  locked: 'Locked',
  clipping: 'Clipping',
};

export interface Derived {
  status: Status;
  /** Gain actually applied to playback (dB): auto correction + manual trim; 0 when the page plays the user. */
  appliedDb: number;
  /** Estimated output loudness (speech level + applied gain), dBFS; null until the user has spoken. */
  outLoudDb: number | null;
  /** Incoming speech level minus the user's target (dB); null until known. */
  inDevDb: number | null;
  /** Output loudness minus the user's target (dB); null until known. */
  outDevDb: number | null;
  /** The correction is pinned at a limit and still cannot reach the target. */
  atLimit: 'boost' | 'cut' | null;
  balanced: boolean;
  needsAdjustment: boolean;
}

export function derive(p: ParticipantSnapshot, eff: EffectiveUser, s: Settings): Derived {
  const active = p.controlled;
  const applied = active ? appliedGainDb(eff, p.gainDb) : 0;
  const appliedDb = Number.isFinite(applied) ? applied : 0;
  const muted = eff.muted || p.pageMuted;
  const known = p.speechDb !== null;
  const outLoudDb = known && !muted ? p.speechDb! + appliedDb : null;
  const inDevDb = known ? p.speechDb! - eff.targetDb : null;
  const outDevDb = outLoudDb !== null ? outLoudDb - eff.targetDb : null;

  let atLimit: Derived['atLimit'] = null;
  if (known && eff.auto && active) {
    const wanted = eff.targetDb - p.speechDb!;
    if (wanted > eff.maxBoostDb + 0.05) atLimit = 'boost';
    else if (wanted < -eff.maxCutDb - 0.05) atLimit = 'cut';
  }

  const tol = s.toleranceDb;
  const balanced = !muted && eff.auto && outDevDb !== null && Math.abs(outDevDb) <= tol;

  let status: Status;
  if (muted) status = 'muted';
  else if (p.peakDb >= CLIP_PEAK_DB) status = 'clipping';
  else if (!eff.auto) status = 'locked';
  else if (!known || !p.speaking) status = 'silent';
  else if (active && Math.abs(p.targetGainDb - p.gainDb) > ADJUSTING_DB) status = 'adjusting';
  else if (outDevDb! > tol) status = 'above';
  else if (outDevDb! < -tol) status = 'below';
  else status = 'balanced';

  const needsAdjustment =
    status === 'above' || status === 'below' || status === 'adjusting' || status === 'clipping' || atLimit !== null;
  return { status, appliedDb, outLoudDb, inDevDb, outDevDb, atLimit, balanced, needsAdjustment };
}

export const fmtDb = (db: number, digits = 1): string =>
  `${db > 0.05 ? '+' : db < -0.05 ? '−' : ''}${Math.abs(db).toFixed(digits)} dB`;

export const fmtDbfs = (db: number | null): string =>
  db === null || !Number.isFinite(db) || db <= -100 ? '—' : `${db < 0 ? '−' : ''}${Math.abs(db).toFixed(1)} dBFS`;

export const fmtPct = (db: number | null): string =>
  db === null || !Number.isFinite(db) || db <= -100 ? '—' : `${Math.round(clampPct(pctFromDb(db)))}%`;
