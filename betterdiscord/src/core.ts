// Desktop controller: pure logic between Discord's per-user stats and its
// per-user volume. No BdApi, no DOM, so it can be unit tested.
//
// Input, every tick: for each remote user, Discord's `audioLevel` (0..1) from
// getStats() and the volume Discord itself would use (the user's slider value).
// Output: the volume to set on the voice connection for each user, and the
// users that must get Discord's own volume back.
//
// Discord volume units: 100 = unity gain, linear amplitude, max 200 (+6 dB).
// `audioLevel` is measured after the local volume (confirmed in the probe), so
// the input level is the measured level minus the volume currently applied.

import { Normalizer, SILENCE_DB, dbToLinear, type NormalizerConfig } from '../../src/normalizer';

export const UNITY_VOLUME = 100;
export const MAX_VOLUME = 200;
/** Don't resend a volume that moved less than this (dB). */
export const RESEND_THRESHOLD_DB = 0.2;
const SAMPLE_RATE = 48000;

export interface DesktopSettings {
  enabled: boolean;
  /** Target level on Discord's audioLevel scale, in dB (peak-like, so higher than RMS targets). */
  targetDb: number;
  maxBoostDb: number;
  maxCutDb: number;
  /** User IDs left at Discord's own volume. */
  excluded: string[];
  /** audioLevel includes the volume we set (true on Discord desktop as of 2026-12). */
  levelIsPostVolume: boolean;
}

export const DEFAULT_DESKTOP_SETTINGS: DesktopSettings = {
  enabled: true,
  targetDb: -20,
  maxBoostDb: 6,
  maxCutDb: 18,
  excluded: [],
  levelIsPostVolume: true,
};

export interface UserReading {
  id: string;
  /** Discord's audioLevel, 0..1. */
  level: number;
  /** Discord's own volume for this user (its slider value, same units). */
  discordVolume: number;
  /** Locally muted in Discord: never touched. */
  muted?: boolean;
}

export interface UserView {
  id: string;
  /** Measured level (after volume), dB. */
  measuredDb: number;
  /** Estimated level before any volume, dB. */
  inDb: number;
  gainDb: number;
  /** Volume currently applied by us, or null when Discord's own volume is in effect. */
  volume: number | null;
  speaking: boolean;
  excluded: boolean;
}

export interface StepResult {
  /** Volumes to send with connection.setLocalVolume(id, volume). */
  set: { id: string; volume: number }[];
  /** Users to give back to Discord: send connection.setLocalVolume(id, discordVolume). */
  restore: string[];
  views: UserView[];
}

export function volumeToDb(volume: number): number {
  return volume > 0 ? 20 * Math.log10(volume / UNITY_VOLUME) : -Infinity;
}

export function dbToVolume(db: number): number {
  return Math.min(MAX_VOLUME, Math.max(0, UNITY_VOLUME * dbToLinear(db)));
}

export function levelToDb(level: number): number {
  return level > 1e-6 ? Math.max(SILENCE_DB, 20 * Math.log10(level)) : SILENCE_DB;
}

export function normalizerConfigFor(s: DesktopSettings): Partial<NormalizerConfig> {
  return {
    sampleRate: SAMPLE_RATE,
    targetDb: s.targetDb,
    // Discord caps the volume at +6 dB; asking for more would only build up a wrong estimate.
    maxGainDb: Math.min(s.maxBoostDb, volumeToDb(MAX_VOLUME)),
    minGainDb: -s.maxCutDb,
    // audioLevel is peak-like and arrives every ~100 ms; no limiter is available,
    // so the peak cap keeps loud peaks at full scale at most.
    ceilingDb: 0,
    gateOpenDb: -45,
    gateCloseDb: -50,
    windowMs: 500,
    minSpeechMs: 200,
  };
}

export class DesktopController {
  private settings: DesktopSettings;
  private normalizer: Normalizer;
  /** Volume we last sent, per user. Presence means "we control this user". */
  private applied = new Map<string, number>();

  constructor(settings: Partial<DesktopSettings> = {}) {
    this.settings = { ...DEFAULT_DESKTOP_SETTINGS, ...settings };
    this.normalizer = new Normalizer(normalizerConfigFor(this.settings));
  }

  get current(): Readonly<DesktopSettings> {
    return this.settings;
  }

  setSettings(patch: Partial<DesktopSettings>): void {
    this.settings = { ...this.settings, ...patch };
    this.normalizer.setConfig(normalizerConfigFor(this.settings));
  }

  /** Users whose volume we currently control. */
  controlled(): string[] {
    return [...this.applied.keys()];
  }

  /** Stop controlling everyone (disable, leave call, plugin stop). Returns users to restore. */
  releaseAll(): string[] {
    const ids = this.controlled();
    this.applied.clear();
    return ids;
  }

  /** Forget learned gains (everyone restarts at 0 dB). */
  resetLearning(): void {
    for (const id of this.normalizer.ids()) this.normalizer.remove(id);
  }

  /**
   * One tick. `force` resends every controlled volume, in case Discord reapplied
   * its own value (slider moved, reconnect).
   */
  step(readings: UserReading[], dtMs: number, force = false): StepResult {
    const s = this.settings;
    const excluded = new Set(s.excluded);
    const result: StepResult = { set: [], restore: [], views: [] };
    const present = new Set<string>();
    const frames = Math.max(1, Math.round((Math.min(dtMs, 500) / 1000) * SAMPLE_RATE));

    for (const r of readings) {
      present.add(r.id);
      const isExcluded = excluded.has(r.id);
      const ours = this.applied.get(r.id);
      const inEffect = ours ?? r.discordVolume;
      const measuredDb = levelToDb(r.level);
      const volumeDb = volumeToDb(inEffect);
      // Can't recover the input level through a zero volume; treat as silence.
      const inDb = !s.levelIsPostVolume
        ? measuredDb
        : Number.isFinite(volumeDb)
          ? Math.max(SILENCE_DB, measuredDb - volumeDb)
          : SILENCE_DB;
      const amp = inDb > SILENCE_DB ? dbToLinear(inDb) : 0;
      const gainDb = this.normalizer.processStats(r.id, { meanSquare: amp * amp, peak: amp, frames });
      const speaking = this.normalizer.state(r.id)?.active ?? false;

      const control = s.enabled && !isExcluded && !r.muted;
      if (control) {
        const volume = dbToVolume(gainDb);
        if (ours === undefined || force || Math.abs(volumeToDb(volume) - volumeToDb(ours)) >= RESEND_THRESHOLD_DB) {
          this.applied.set(r.id, volume);
          result.set.push({ id: r.id, volume });
        }
      } else if (ours !== undefined) {
        this.applied.delete(r.id);
        result.restore.push(r.id);
      }

      result.views.push({
        id: r.id,
        measuredDb,
        inDb,
        gainDb,
        volume: this.applied.get(r.id) ?? null,
        speaking,
        excluded: isExcluded,
      });
    }

    // Left the call: nothing to restore on a connection that no longer has them.
    for (const id of this.applied.keys()) if (!present.has(id)) this.applied.delete(id);
    for (const id of this.normalizer.ids()) if (!present.has(id)) this.normalizer.remove(id);
    return result;
  }
}
