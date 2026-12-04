// Shared types and constants for MAIN world <-> bridge <-> popup messaging.

export interface Settings {
  /** Normalization on/off. Off restores the page's original playback exactly. */
  enabled: boolean;
  /** Target speech loudness in dBFS (RMS). */
  targetDb: number;
  /** Participant keys excluded from normalization. */
  excluded: string[];
}

export const DEFAULT_SETTINGS: Settings = {
  enabled: true,
  targetDb: -24,
  excluded: [],
};

export const TARGET_MIN_DB = -40;
export const TARGET_MAX_DB = -12;

export interface ParticipantSnapshot {
  /** Stable key: service user id when known, else "track:<id>". */
  key: string;
  name: string;
  /** Fast input meter (dBFS). */
  inDb: number;
  /** Fast output meter (dBFS): input + applied gain, or input when not controlled. */
  outDb: number;
  /** Measured speech level over the voiced window (dBFS), null until known. */
  speechDb: number | null;
  /** Correction computed by the normalizer (dB). */
  gainDb: number;
  /** True while the participant is speaking (voice gate open). */
  speaking: boolean;
  excluded: boolean;
  /** True while VoiceBalance is actually playing this participant. */
  controlled: boolean;
  /** Muted by the page (local mute, deafen, volume 0). */
  pageMuted: boolean;
}

export interface Snapshot {
  service: string;
  settingsLoaded: boolean;
  enabled: boolean;
  targetDb: number;
  audioState: AudioContextState | 'none';
  participants: ParticipantSnapshot[];
}

/** window.postMessage envelope tags. */
export const FROM_BRIDGE = 'voicebalance-bridge';
export const FROM_MAIN = 'voicebalance-main';

export type BridgeToMain =
  | { source: typeof FROM_BRIDGE; type: 'settings'; settings: Settings }
  | { source: typeof FROM_BRIDGE; type: 'getState'; id: string }
  | { source: typeof FROM_BRIDGE; type: 'reset'; id: string };

export type MainToBridge =
  | { source: typeof FROM_MAIN; type: 'hello' }
  | { source: typeof FROM_MAIN; type: 'reply'; id: string; payload: Snapshot | null };

/** chrome.runtime messages from the popup to the content bridge. */
export type PopupRequest = { type: 'vb:getState' } | { type: 'vb:reset' };

export function sanitizeSettings(raw: Partial<Settings> | undefined): Settings {
  const s = { ...DEFAULT_SETTINGS, ...(raw ?? {}) };
  const t = Number(s.targetDb);
  return {
    enabled: Boolean(s.enabled),
    targetDb: Number.isFinite(t) ? Math.min(TARGET_MAX_DB, Math.max(TARGET_MIN_DB, t)) : DEFAULT_SETTINGS.targetDb,
    excluded: Array.isArray(s.excluded) ? s.excluded.filter((x): x is string => typeof x === 'string') : [],
  };
}
