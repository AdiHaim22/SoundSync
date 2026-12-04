// Per-participant loudness normalizer: pure DSP logic.
//
// No dependency on the DOM, Web Audio, or any service. Feed it blocks of audio
// samples (or precomputed block statistics) per participant; it returns the
// gain to apply, in dB. The caller applies the gain (element volume, GainNode, ...).
//
// Per participant, per block:
//   1. Block level (RMS, dBFS) and peak.
//   2. Voice activity: energy gate with hysteresis (open/close thresholds) and
//      a hangover time. While the gate is closed the gain is frozen, so silence
//      and background noise are never boosted.
//   3. Speech level: RMS over a rolling window of *voiced* blocks only (~400 ms).
//   4. Desired gain = target - speech level (dB), clamped to [minGainDb, maxGainDb]
//      and capped so recent peaks stay below the limiter ceiling.
//   5. Smoothing in the dB domain: a one-pole filter with a fast attack (gain
//      going down) and a slow release (gain going up). No per-sample normalization,
//      so natural speech dynamics within the window are kept.

export interface NormalizerConfig {
  /** Sample rate of the blocks passed to processBlock(). */
  sampleRate: number;
  /** Target speech level in dBFS (RMS). */
  targetDb: number;
  /** Length of the rolling speech-level window, in ms of voiced audio. */
  windowMs: number;
  /** Minimum voiced audio (ms) in the window before the gain starts to adapt. */
  minSpeechMs: number;
  /** Correction limits in dB. */
  minGainDb: number;
  maxGainDb: number;
  /** Smoothing time constants in ms. Attack: gain decreasing. Release: gain increasing. */
  attackMs: number;
  releaseMs: number;
  /** Voice activity gate: opens at/above openDb, stays open while at/above closeDb. */
  gateOpenDb: number;
  gateCloseDb: number;
  /** Time the gate stays open after the level falls below gateCloseDb. */
  hangoverMs: number;
  /** Peak ceiling (dBFS) after gain. The gain is capped so recent peaks stay below it. */
  ceilingDb: number;
  /**
   * Shout guard: a short window (ms) that reacts to sudden loud speech before the
   * main window catches up. Fluctuations up to shoutMarginDb above the level the
   * current gain was set for are normal dynamics and are ignored; anything louder
   * is brought to the target at once, cutting up to shoutExtraCutDb beyond
   * minGainDb. shoutWindowMs = 0 disables it.
   */
  shoutWindowMs: number;
  shoutMarginDb: number;
  shoutExtraCutDb: number;
}

export const DEFAULT_CONFIG: NormalizerConfig = {
  sampleRate: 48000,
  targetDb: -24,
  windowMs: 400,
  minSpeechMs: 150,
  minGainDb: -12,
  maxGainDb: 12,
  attackMs: 50,
  releaseMs: 500,
  gateOpenDb: -50,
  gateCloseDb: -55,
  hangoverMs: 300,
  ceilingDb: -1,
  shoutWindowMs: 100,
  shoutMarginDb: 6,
  shoutExtraCutDb: 12,
};

/** Statistics of one block of audio. */
export interface BlockStats {
  /** Mean of squared samples. */
  meanSquare: number;
  /** Max absolute sample value. */
  peak: number;
  /** Number of samples (frames) in the block. */
  frames: number;
}

export interface ParticipantState {
  /** Current smoothed gain to apply, in dB. */
  gainDb: number;
  /** Desired (unsmoothed) gain from the last voiced update, in dB. */
  targetGainDb: number;
  /** Level of the last block, dBFS. */
  blockDb: number;
  /** Speech level over the voiced window, dBFS (null until enough speech was heard). */
  speechDb: number | null;
  /** True while the voice gate is open (including hangover). */
  active: boolean;
}

export const SILENCE_DB = -120;
/** Minimum rise of the short window over the main window for the shout guard (dB). */
const SHOUT_RISE_DB = 3;

export function toDb(meanSquare: number): number {
  return meanSquare > 1e-12 ? Math.max(SILENCE_DB, 10 * Math.log10(meanSquare)) : SILENCE_DB;
}

export function peakToDb(peak: number): number {
  return peak > 1e-6 ? Math.max(SILENCE_DB, 20 * Math.log10(peak)) : SILENCE_DB;
}

export function dbToLinear(db: number): number {
  return Math.pow(10, db / 20);
}

export function blockStats(samples: ArrayLike<number>): BlockStats {
  let sum = 0;
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    sum += s * s;
    const a = s < 0 ? -s : s;
    if (a > peak) peak = a;
  }
  return { meanSquare: samples.length ? sum / samples.length : 0, peak, frames: samples.length };
}

function validate(c: NormalizerConfig): void {
  const fail = (msg: string) => {
    throw new RangeError(`NormalizerConfig: ${msg}`);
  };
  if (!(c.sampleRate > 0)) fail('sampleRate must be > 0');
  if (!(c.windowMs > 0)) fail('windowMs must be > 0');
  if (c.minSpeechMs < 0 || c.minSpeechMs > c.windowMs) fail('minSpeechMs must be in [0, windowMs]');
  if (c.minGainDb > c.maxGainDb) fail('minGainDb must be <= maxGainDb');
  if (!(c.attackMs > 0) || !(c.releaseMs > 0)) fail('attackMs and releaseMs must be > 0');
  if (c.gateCloseDb > c.gateOpenDb) fail('gateCloseDb must be <= gateOpenDb');
  if (c.hangoverMs < 0) fail('hangoverMs must be >= 0');
  if (c.shoutWindowMs < 0 || c.shoutMarginDb < 0 || c.shoutExtraCutDb < 0) fail('shout guard values must be >= 0');
}

interface VoicedBlock {
  meanSquare: number;
  peakDb: number;
  ms: number;
}

/** Normalizer state for one participant. */
export class ParticipantNormalizer {
  private config: NormalizerConfig;
  private window: VoicedBlock[] = [];
  private windowMsTotal = 0;
  private windowEnergy = 0; // sum of meanSquare * ms over the window
  private gateOpen = false;
  private hangoverLeftMs = 0;
  private state: ParticipantState = {
    gainDb: 0,
    targetGainDb: 0,
    blockDb: SILENCE_DB,
    speechDb: null,
    active: false,
  };

  constructor(config: Partial<NormalizerConfig> = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
    validate(this.config);
  }

  get current(): Readonly<ParticipantState> {
    return this.state;
  }

  setConfig(patch: Partial<NormalizerConfig>): void {
    const next = { ...this.config, ...patch };
    validate(next);
    this.config = next;
  }

  reset(): void {
    this.window = [];
    this.windowMsTotal = 0;
    this.windowEnergy = 0;
    this.gateOpen = false;
    this.hangoverLeftMs = 0;
    this.state = { gainDb: 0, targetGainDb: 0, blockDb: SILENCE_DB, speechDb: null, active: false };
  }

  /** Process one block of samples (mono, float in [-1, 1]). Returns the gain in dB. */
  processBlock(samples: ArrayLike<number>): number {
    return this.processStats(blockStats(samples));
  }

  /** Process precomputed statistics of one block. Returns the gain in dB. */
  processStats(stats: BlockStats): number {
    const c = this.config;
    if (stats.frames <= 0) return this.state.gainDb;
    const blockMs = (stats.frames / c.sampleRate) * 1000;
    const levelDb = toDb(stats.meanSquare);
    this.state.blockDb = levelDb;

    // 2. Voice activity gate with hysteresis and hangover.
    let voiced = false;
    if (this.gateOpen) {
      if (levelDb >= c.gateCloseDb) {
        this.hangoverLeftMs = c.hangoverMs;
        voiced = true;
      } else {
        this.hangoverLeftMs -= blockMs;
        if (this.hangoverLeftMs <= 0) this.gateOpen = false;
      }
    } else if (levelDb >= c.gateOpenDb) {
      this.gateOpen = true;
      this.hangoverLeftMs = c.hangoverMs;
      voiced = true;
    }
    this.state.active = this.gateOpen;

    // Gate closed or in a pause during hangover: freeze the gain.
    if (!voiced) return this.state.gainDb;

    // 3. Rolling window over voiced blocks only.
    this.window.push({ meanSquare: stats.meanSquare, peakDb: peakToDb(stats.peak), ms: blockMs });
    this.windowMsTotal += blockMs;
    this.windowEnergy += stats.meanSquare * blockMs;
    while (this.window.length > 1 && this.windowMsTotal - this.window[0].ms >= c.windowMs) {
      const old = this.window.shift()!;
      this.windowMsTotal -= old.ms;
      this.windowEnergy -= old.meanSquare * old.ms;
    }
    if (this.windowMsTotal < c.minSpeechMs) return this.state.gainDb;

    const speechDb = toDb(Math.max(0, this.windowEnergy) / this.windowMsTotal);
    this.state.speechDb = speechDb;

    // 4. Desired gain, clamped, and capped by the peak ceiling.
    let desired = c.targetDb - speechDb;
    desired = Math.min(c.maxGainDb, Math.max(c.minGainDb, desired));
    let windowPeakDb = SILENCE_DB;
    for (const b of this.window) if (b.peakDb > windowPeakDb) windowPeakDb = b.peakDb;
    desired = Math.min(desired, c.ceilingDb - windowPeakDb);
    desired = Math.max(c.minGainDb, desired);

    // Shout guard: compare the last ~100 ms of speech with the window level.
    if (c.shoutWindowMs > 0) {
      let ms = 0;
      let energy = 0;
      for (let i = this.window.length - 1; i >= 0 && ms < c.shoutWindowMs; i--) {
        ms += this.window[i].ms;
        energy += this.window[i].meanSquare * this.window[i].ms;
      }
      const recentDb = toDb(energy / ms);
      // The level the current gain was set for; a jump well above it is a shout.
      const assumedDb = c.targetDb - this.state.gainDb;
      // Also require a real rise over the window, so steady loud speech (already
      // at the cut limit) is not pushed further down.
      if (recentDb > assumedDb + c.shoutMarginDb && recentDb > speechDb + SHOUT_RISE_DB) {
        const guard = c.targetDb - recentDb;
        desired = Math.max(c.minGainDb - c.shoutExtraCutDb, Math.min(desired, guard));
      }
    }
    this.state.targetGainDb = desired;

    // 5. Attack/release smoothing in dB.
    const tau = desired < this.state.gainDb ? c.attackMs : c.releaseMs;
    const coef = Math.exp(-blockMs / tau);
    this.state.gainDb = desired + (this.state.gainDb - desired) * coef;
    return this.state.gainDb;
  }
}

/** Independent normalizers for many participants, sharing one configuration. */
export class Normalizer {
  private config: NormalizerConfig;
  private participants = new Map<string, ParticipantNormalizer>();
  private overrides = new Map<string, Partial<NormalizerConfig>>();

  constructor(config: Partial<NormalizerConfig> = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
    validate(this.config);
  }

  get configuration(): Readonly<NormalizerConfig> {
    return this.config;
  }

  /** Change settings (e.g. the target level) for everyone, keeping each participant's state. */
  setConfig(patch: Partial<NormalizerConfig>): void {
    const next = { ...this.config, ...patch };
    validate(next);
    this.config = next;
    for (const [id, p] of this.participants) p.setConfig({ ...next, ...this.overrides.get(id) });
  }

  /**
   * Per-participant settings on top of the shared configuration (e.g. an
   * individual target or correction limits). Pass null to clear. State is kept.
   */
  setOverrides(id: string, patch: Partial<NormalizerConfig> | null): void {
    const prev = this.overrides.get(id);
    const same =
      (!patch && !prev) ||
      (!!patch && !!prev && Object.keys(patch).length === Object.keys(prev).length &&
        (Object.keys(patch) as (keyof NormalizerConfig)[]).every((k) => patch[k] === prev[k]));
    if (same) return;
    const merged = { ...this.config, ...patch };
    validate(merged);
    if (patch) this.overrides.set(id, { ...patch });
    else this.overrides.delete(id);
    this.participants.get(id)?.setConfig(merged);
  }

  /** Effective configuration for one participant. */
  configFor(id: string): Readonly<NormalizerConfig> {
    return { ...this.config, ...this.overrides.get(id) };
  }

  /** Register a participant (join). Idempotent. */
  add(id: string): ParticipantNormalizer {
    let p = this.participants.get(id);
    if (!p) {
      p = new ParticipantNormalizer({ ...this.config, ...this.overrides.get(id) });
      this.participants.set(id, p);
    }
    return p;
  }

  /** Forget a participant (leave). A later add() starts from unity gain again. */
  remove(id: string): boolean {
    this.overrides.delete(id);
    return this.participants.delete(id);
  }

  has(id: string): boolean {
    return this.participants.has(id);
  }

  ids(): string[] {
    return [...this.participants.keys()];
  }

  /** Process a block for a participant (auto-registers unknown ids). Returns gain in dB. */
  processBlock(id: string, samples: ArrayLike<number>): number {
    return this.add(id).processBlock(samples);
  }

  processStats(id: string, stats: BlockStats): number {
    return this.add(id).processStats(stats);
  }

  /** Current gain in dB for a participant (0 if unknown). */
  gainDb(id: string): number {
    return this.participants.get(id)?.current.gainDb ?? 0;
  }

  state(id: string): Readonly<ParticipantState> | undefined {
    return this.participants.get(id)?.current;
  }
}
