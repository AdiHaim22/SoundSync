// Shared types and constants for MAIN world <-> bridge <-> popup messaging.

/** Per-participant preferences, keyed by participant key. All fields optional. */
export interface UserPrefs {
  /** Display name chosen by the user (shown only to them). */
  name?: string;
  /** Automatic normalization for this user. Undefined: follow Settings.autoNewUsers. */
  auto?: boolean;
  /** Muted locally by VoiceBalance (on top of anything the page does). */
  muted?: boolean;
  /** Manual volume trim in dB, applied after the automatic correction. */
  trimDb?: number;
  /** Individual target level (dBFS) instead of the global one. */
  targetDb?: number;
  /** Individual correction limits (dB). maxBoostDb >= 0, maxCutDb >= 0. */
  maxBoostDb?: number;
  maxCutDb?: number;
}

export type PresetId = 'gaming' | 'casual' | 'meetings' | 'streaming' | 'custom';

export interface Settings {
  /** Normalization on/off. Off restores the page's original playback exactly. */
  enabled: boolean;
  /** Target speech loudness in dBFS (RMS). */
  targetDb: number;
  /** Output within +-toleranceDb of the target counts as balanced (display only). */
  toleranceDb: number;
  /** Global correction limits (dB, both >= 0). */
  maxBoostDb: number;
  maxCutDb: number;
  /** Gain smoothing: attack (gain going down) and release (gain going up), ms. */
  attackMs: number;
  releaseMs: number;
  /** Voice gate opening level (dBFS). Below it the gain is frozen. */
  gateDb: number;
  /** Safety limiter on the summed output. */
  clipProtection: boolean;
  /** Normalize users the first time they are seen (otherwise they start excluded). */
  autoNewUsers: boolean;
  /** Keep per-user settings across Discord reloads. */
  rememberUsers: boolean;
  preset: PresetId;
  users: Record<string, UserPrefs>;
}

/**
 * The normalizer equalizes everyone to this fixed reference level; the user's
 * target then acts as a master volume on top (unaffected by the per-user
 * correction limits). The lowest target means silence.
 */
export const NORMALIZE_REF_DB = -24;
export const TARGET_MIN_DB = -52;
/** Targets at or below this are silent. */
export const TARGET_SILENT_DB = TARGET_MIN_DB;
export const TARGET_MAX_DB = -12;
export const TRIM_LIMIT_DB = 12;
export const LIMIT_MAX_DB = 24;
export const NAME_MAX_LENGTH = 40;

export const DEFAULT_SETTINGS: Settings = {
  enabled: true,
  targetDb: -24,
  toleranceDb: 2,
  maxBoostDb: 12,
  maxCutDb: 12,
  attackMs: 50,
  releaseMs: 500,
  gateDb: -50,
  clipProtection: true,
  autoNewUsers: true,
  rememberUsers: true,
  preset: 'casual',
  users: {},
};

/** Presets only touch the algorithm parameters, never the target or per-user settings. */
export const PRESETS: Record<Exclude<PresetId, 'custom'>, { label: string; values: Partial<Settings> }> = {
  gaming: {
    label: 'Gaming',
    values: { toleranceDb: 3, maxBoostDb: 15, maxCutDb: 15, attackMs: 30, releaseMs: 300, gateDb: -48 },
  },
  casual: {
    label: 'Casual',
    values: { toleranceDb: 2, maxBoostDb: 12, maxCutDb: 12, attackMs: 50, releaseMs: 500, gateDb: -50 },
  },
  meetings: {
    label: 'Meetings',
    values: { toleranceDb: 2, maxBoostDb: 18, maxCutDb: 12, attackMs: 80, releaseMs: 800, gateDb: -52 },
  },
  streaming: {
    label: 'Streaming',
    values: { toleranceDb: 1.5, maxBoostDb: 10, maxCutDb: 18, attackMs: 40, releaseMs: 1000, gateDb: -46 },
  },
};

/** Effective per-user parameters, after applying global settings. Shared by engine, popup and simulation. */
export interface EffectiveUser {
  auto: boolean;
  muted: boolean;
  trimDb: number;
  targetDb: number;
  maxBoostDb: number;
  maxCutDb: number;
  /** True when anything differs from the global defaults. */
  custom: boolean;
}

export function effectiveUser(s: Settings, key: string): EffectiveUser {
  const u = s.users[key] ?? {};
  const eff: EffectiveUser = {
    auto: u.auto ?? s.autoNewUsers,
    muted: u.muted ?? false,
    trimDb: u.trimDb ?? 0,
    targetDb: u.targetDb ?? s.targetDb,
    maxBoostDb: u.maxBoostDb ?? s.maxBoostDb,
    maxCutDb: u.maxCutDb ?? s.maxCutDb,
    custom: false,
  };
  eff.custom =
    u.trimDb !== undefined && u.trimDb !== 0 ||
    u.targetDb !== undefined ||
    u.maxBoostDb !== undefined ||
    u.maxCutDb !== undefined;
  return eff;
}

/** True when VoiceBalance must play this user itself (instead of leaving it to the page). */
export function needsControl(e: EffectiveUser): boolean {
  return e.auto || e.muted || e.trimDb !== 0;
}

/** Gain to apply (dB) given the normalizer's automatic gain; -Infinity means silent. */
/** Master volume offset from the target slider (dB); -Infinity at the bottom. */
export function masterOffsetDb(targetDb: number): number {
  return targetDb <= TARGET_SILENT_DB + 1e-6 ? -Infinity : targetDb - NORMALIZE_REF_DB;
}

export function appliedGainDb(e: EffectiveUser, autoGainDb: number): number {
  if (e.muted) return -Infinity;
  if (!e.auto) return e.trimDb;
  return autoGainDb + masterOffsetDb(e.targetDb) + e.trimDb;
}

export interface ParticipantSnapshot {
  /** Stable key: service user id when known, else "track:<id>". */
  key: string;
  name: string;
  /** Fast input meter (dBFS). */
  inDb: number;
  /** Fast output meter (dBFS): input + applied gain, or input when not controlled. */
  outDb: number;
  /** Output peak (dBFS) before the safety limiter, with decay. */
  peakDb: number;
  /** Measured speech level over the voiced window (dBFS), null until known. */
  speechDb: number | null;
  /** Correction computed by the normalizer (dB, smoothed). */
  gainDb: number;
  /** Correction the normalizer is moving towards (dB). */
  targetGainDb: number;
  /** True while the participant is speaking (voice gate open). */
  speaking: boolean;
  /** Automatic normalization off for this user (locked). */
  excluded: boolean;
  /** True while VoiceBalance is actually playing this participant. */
  controlled: boolean;
  /** Muted by the page (local mute, deafen, volume 0). */
  pageMuted: boolean;
}

export interface Snapshot {
  service: string;
  /** Voice channel name when the service exposes it. */
  channel?: string;
  settingsLoaded: boolean;
  enabled: boolean;
  targetDb: number;
  audioState: AudioContextState | 'none';
  /** Current gain reduction of the safety limiter (dB, <= 0). */
  limiterDb: number;
  /** True when the data comes from the popup's simulation layer, not real audio. */
  simulated?: boolean;
  participants: ParticipantSnapshot[];
}

/** window.postMessage envelope tags. */
export const FROM_BRIDGE = 'voicebalance-bridge';
export const FROM_MAIN = 'voicebalance-main';

export type BridgeToMain =
  | { source: typeof FROM_BRIDGE; type: 'settings'; settings: Settings }
  | { source: typeof FROM_BRIDGE; type: 'getState'; id: string }
  | { source: typeof FROM_BRIDGE; type: 'reset'; id: string; key?: string };

export type MainToBridge =
  | { source: typeof FROM_MAIN; type: 'hello' }
  | { source: typeof FROM_MAIN; type: 'reply'; id: string; payload: Snapshot | null };

/** chrome.runtime messages from the popup to the content bridge. */
export type PopupRequest = { type: 'vb:getState' } | { type: 'vb:reset'; key?: string };

const num = (v: unknown, def: number, min: number, max: number): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
};

function sanitizeUser(raw: unknown): UserPrefs | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const u: UserPrefs = {};
  if (typeof r.name === 'string') {
    const n = r.name.replace(/\s+/g, ' ').trim().slice(0, NAME_MAX_LENGTH);
    if (n) u.name = n;
  }
  if (typeof r.auto === 'boolean') u.auto = r.auto;
  if (r.muted === true) u.muted = true;
  if (r.trimDb !== undefined) {
    const t = num(r.trimDb, 0, -TRIM_LIMIT_DB, TRIM_LIMIT_DB);
    if (t !== 0) u.trimDb = t;
  }
  if (r.targetDb !== undefined) u.targetDb = num(r.targetDb, DEFAULT_SETTINGS.targetDb, TARGET_MIN_DB, TARGET_MAX_DB);
  if (r.maxBoostDb !== undefined) u.maxBoostDb = num(r.maxBoostDb, DEFAULT_SETTINGS.maxBoostDb, 0, LIMIT_MAX_DB);
  if (r.maxCutDb !== undefined) u.maxCutDb = num(r.maxCutDb, DEFAULT_SETTINGS.maxCutDb, 0, LIMIT_MAX_DB);
  return Object.keys(u).length ? u : null;
}

export function sanitizeSettings(raw: (Partial<Settings> & { excluded?: unknown }) | undefined): Settings {
  const s = { ...DEFAULT_SETTINGS, ...(raw ?? {}) } as Settings & { excluded?: unknown };
  const users: Record<string, UserPrefs> = {};
  if (s.users && typeof s.users === 'object') {
    for (const [k, v] of Object.entries(s.users)) {
      const u = sanitizeUser(v);
      if (u) users[k] = u;
    }
  }
  // Migrate the old `excluded: string[]` setting.
  if (Array.isArray(s.excluded)) {
    for (const k of s.excluded) if (typeof k === 'string') users[k] = { ...users[k], auto: false };
  }
  const presets = ['gaming', 'casual', 'meetings', 'streaming', 'custom'];
  return {
    enabled: Boolean(s.enabled),
    targetDb: num(s.targetDb, DEFAULT_SETTINGS.targetDb, TARGET_MIN_DB, TARGET_MAX_DB),
    toleranceDb: num(s.toleranceDb, DEFAULT_SETTINGS.toleranceDb, 0.5, 6),
    maxBoostDb: num(s.maxBoostDb, DEFAULT_SETTINGS.maxBoostDb, 0, LIMIT_MAX_DB),
    maxCutDb: num(s.maxCutDb, DEFAULT_SETTINGS.maxCutDb, 0, LIMIT_MAX_DB),
    attackMs: num(s.attackMs, DEFAULT_SETTINGS.attackMs, 5, 1000),
    releaseMs: num(s.releaseMs, DEFAULT_SETTINGS.releaseMs, 20, 5000),
    gateDb: num(s.gateDb, DEFAULT_SETTINGS.gateDb, -70, -30),
    clipProtection: s.clipProtection !== false,
    autoNewUsers: s.autoNewUsers !== false,
    rememberUsers: s.rememberUsers !== false,
    preset: presets.includes(s.preset) ? s.preset : 'custom',
    users,
  };
}
