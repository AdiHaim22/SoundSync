// Desktop controller: pure logic between Discord's per-user stats and its
// per-user volume. No BdApi, no DOM, so it can be unit tested.
//
// Input, every tick: for each remote user, Discord's `audioLevel` (0..1) from
// getStats() and the volume Discord itself would use (the user's slider value).
// Output: the volume to set on the voice connection for each user, and the
// users that must get Discord's own volume back.
//
// Discord volume units: 100 = unity gain, linear amplitude, max 200 (+6 dB).
// `audioLevel` is measured before the local volume: in the probe, users at
// volume ~18 (-15 dB) still peaked near 0 dBFS. levelIsPostVolume stays as an
// option in case a Discord update changes that.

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
  /** How quickly the correction follows changes. */
  smoothing: SmoothingId;
  /** User IDs left at Discord's own volume. */
  excluded: string[];
  /** Personal target offset per user ID, in dB (louder or quieter than everyone else). */
  trims: Record<string, number>;
  /** audioLevel includes the volume we set (false on Discord desktop as of 2026-12). */
  levelIsPostVolume: boolean;
}

export type SmoothingId = 'smooth' | 'normal' | 'fast';

/**
 * audioLevel is a peak-like value sampled every ~100 ms, much noisier than the
 * web version's RMS blocks, so the time constants are longer than on the web.
 */
export const SMOOTHING: Record<SmoothingId, { label: string; attackMs: number; releaseMs: number }> = {
  smooth: { label: 'Smooth', attackMs: 600, releaseMs: 2500 },
  normal: { label: 'Normal', attackMs: 300, releaseMs: 1200 },
  fast: { label: 'Fast', attackMs: 120, releaseMs: 500 },
};

export const DEFAULT_DESKTOP_SETTINGS: DesktopSettings = {
  enabled: true,
  targetDb: -12,
  maxBoostDb: 6,
  maxCutDb: 12,
  smoothing: 'normal',
  excluded: [],
  trims: {},
  levelIsPostVolume: false,
};

export const TARGET_RANGE_DB = { min: -30, max: 0 } as const;
export const TRIM_RANGE_DB = 6;
const SNOWFLAKE = /^\d{17,20}$/;

const clampNum = (v: unknown, min: number, max: number, fallback: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;

/** Repairs settings loaded from disk: wrong types or out-of-range values fall back to defaults. */
export function sanitizeDesktopSettings(raw: unknown): DesktopSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_DESKTOP_SETTINGS;
  const trims: Record<string, number> = {};
  if (r.trims && typeof r.trims === 'object') {
    for (const [id, v] of Object.entries(r.trims as Record<string, unknown>)) {
      const t = clampNum(v, -TRIM_RANGE_DB, TRIM_RANGE_DB, 0);
      if (SNOWFLAKE.test(id) && t !== 0) trims[id] = t;
    }
  }
  return {
    enabled: typeof r.enabled === 'boolean' ? r.enabled : d.enabled,
    targetDb: clampNum(r.targetDb, TARGET_RANGE_DB.min, TARGET_RANGE_DB.max, d.targetDb),
    maxBoostDb: clampNum(r.maxBoostDb, 0, 6, d.maxBoostDb),
    maxCutDb: clampNum(r.maxCutDb, 0, 30, d.maxCutDb),
    smoothing: typeof r.smoothing === 'string' && r.smoothing in SMOOTHING ? (r.smoothing as SmoothingId) : d.smoothing,
    excluded: Array.isArray(r.excluded) ? [...new Set(r.excluded.filter((x): x is string => typeof x === 'string' && SNOWFLAKE.test(x)))] : [],
    trims,
    levelIsPostVolume: d.levelIsPostVolume,
  };
}

export interface UserReading {
  id: string;
  /** Discord's audioLevel, 0..1. */
  level: number;
  /** Discord's own volume for this user (its slider value, same units). */
  discordVolume: number;
  /** Locally muted in Discord: never touched. */
  muted?: boolean;
  /**
   * Discord's own voice activity for this user. When it says false, the sample is
   * treated as silence, so typing or breathing between phrases can't move the level.
   * Undefined = unknown, use the level alone.
   */
  discordSpeaking?: boolean;
}

/** Why a row is (or isn't) being corrected, for the UI. */
export type UserStatus = 'balancing' | 'learning' | 'limit' | 'off' | 'excluded' | 'muted';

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
  status: UserStatus;
  /** Personal target offset, dB. */
  trimDb: number;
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
    // Bridge the gaps between syllables (audioLevel often drops to 0 between them).
    hangoverMs: 600,
    // Average many noisy samples; start adapting after a short phrase.
    windowMs: 1500,
    minSpeechMs: 300,
    attackMs: (SMOOTHING[s.smoothing] ?? SMOOTHING.normal).attackMs,
    releaseMs: (SMOOTHING[s.smoothing] ?? SMOOTHING.normal).releaseMs,
    // Peaks swing a lot more than RMS: only react to a real jump (a shout), and a bit later.
    shoutWindowMs: 300,
    shoutMarginDb: 12,
    shoutExtraCutDb: 6,
  };
}

export class DesktopController {
  private settings: DesktopSettings;
  private normalizer: Normalizer;
  /** Volume we last sent, per user. Presence means "we control this user". */
  private applied = new Map<string, number>();
  /** Users Discord has reported as speaking at least once: only then is its "not speaking" trusted. */
  private vadSeen = new Set<string>();

  constructor(settings: Partial<DesktopSettings> = {}) {
    this.settings = sanitizeDesktopSettings({ ...DEFAULT_DESKTOP_SETTINGS, ...settings });
    if (settings.levelIsPostVolume !== undefined) this.settings.levelIsPostVolume = settings.levelIsPostVolume;
    this.normalizer = new Normalizer(normalizerConfigFor(this.settings));
  }

  get current(): Readonly<DesktopSettings> {
    return this.settings;
  }

  setSettings(patch: Partial<DesktopSettings>): void {
    this.settings = sanitizeDesktopSettings({ ...this.settings, ...patch, levelIsPostVolume: undefined });
    if (patch.levelIsPostVolume !== undefined) this.settings.levelIsPostVolume = patch.levelIsPostVolume;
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

  /** Forget what was learned about one person (e.g. after a shout or a noise burst). */
  resetUser(id: string): void {
    this.normalizer.remove(id);
  }

  /**
   * One tick. `force` resends every controlled volume, in case Discord reapplied
   * its own value (slider moved, reconnect).
   */
  step(readings: UserReading[], dtMs: number, force = false): StepResult {
    const s = this.settings;
    const excluded = new Set(s.excluded);
    const maxGainDb = Math.min(s.maxBoostDb, volumeToDb(MAX_VOLUME));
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
      if (r.discordSpeaking) this.vadSeen.add(r.id);
      const voiced = !(r.discordSpeaking === false && this.vadSeen.has(r.id));
      const amp = voiced && inDb > SILENCE_DB ? dbToLinear(inDb) : 0;
      const trimDb = s.trims[r.id] ?? 0;
      this.normalizer.setOverrides(r.id, trimDb ? { targetDb: s.targetDb + trimDb } : null);
      const gainDb = this.normalizer.processStats(r.id, { meanSquare: amp * amp, peak: amp, frames });
      const st = this.normalizer.state(r.id);
      const speaking = st?.active ?? false;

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

      let status: UserStatus;
      if (r.muted) status = 'muted';
      else if (isExcluded) status = 'excluded';
      else if (!s.enabled) status = 'off';
      else if (st?.speechDb == null) status = 'learning';
      // At the limit once the applied correction has actually reached it (not while still ramping).
      else if (st.gainDb >= maxGainDb - 0.5 || st.gainDb <= -s.maxCutDb + 0.5) status = 'limit';
      else status = 'balancing';

      result.views.push({
        id: r.id,
        measuredDb,
        inDb,
        gainDb,
        volume: this.applied.get(r.id) ?? null,
        speaking,
        excluded: isExcluded,
        status,
        trimDb,
      });
    }

    // Left the call: nothing to restore on a connection that no longer has them.
    for (const id of this.applied.keys()) if (!present.has(id)) this.applied.delete(id);
    for (const id of this.normalizer.ids()) if (!present.has(id)) this.normalizer.remove(id);
    for (const id of this.vadSeen) if (!present.has(id)) this.vadSeen.delete(id);
    return result;
  }
}
