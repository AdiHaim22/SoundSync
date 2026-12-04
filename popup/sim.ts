// SIMULATION LAYER: synthetic participants for previewing the popup without a call.
//
// Everything produced here is marked `simulated: true` and the UI labels it as
// such. It never touches real audio or the real engine. It does run the real
// Normalizer (src/normalizer.ts) on synthetic block levels, so the gain moves
// the way it would in a call (attack/release, voice gate, limits).

import { appliedGainDb, effectiveUser, needsControl, type ParticipantSnapshot, type Settings, type Snapshot } from '../src/messages';
import { Normalizer, SILENCE_DB } from '../src/normalizer';
import { normalizerConfig, userOverrides } from '../src/tuning';
import { dbFromPct } from './levels';
import type { DataSource } from './source';

const BLOCK_MS = 50;
const SR = 48000;
const METER_DECAY_DB_PER_S = 30;
const NOISE_FLOOR_DB = -64;

interface SimUser {
  key: string;
  name: string;
  /** Typical speech level (dBFS RMS); null = never speaks. */
  baseDb: number | null;
  /** Share of time spent talking (0..1). */
  chattiness: number;
  /** Occasional loud bursts (shouting/laughing). */
  shouts: boolean;
  talking: boolean;
  phaseLeftMs: number;
  shoutLeftMs: number;
  inDb: number;
  outDb: number;
  peakDb: number;
}

/** Demo users. Levels are given on the UI's relative % scale (see levels.ts), not physical loudness. */
const DEMO: { name: string; pct: number | null; chattiness: number; shouts?: boolean }[] = [
  { name: 'Alex', pct: 95, chattiness: 0.7 },
  { name: 'Daniel', pct: 32, chattiness: 0.6 },
  { name: 'Maya', pct: 70, chattiness: 0.65 },
  { name: 'Chris', pct: 86, chattiness: 0.55, shouts: true },
  { name: 'Jordan', pct: 45, chattiness: 0.6 },
  { name: 'Sam', pct: null, chattiness: 0 },
];

const EXTRA_NAMES = [
  'Noa', 'Eli', 'Tamar', 'Omer', 'Lior', 'Shira', 'Yoni', 'Dana', 'Itay', 'Gal', 'Roni', 'Avi', 'Hila', 'Nadav',
  'Maor', 'Yael', 'Ben', 'Keren', 'Amit', 'Tal', 'Ori', 'Mika', 'Ido', 'Rotem',
];

// Small deterministic PRNG so the demo looks the same every time it opens.
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class SimSource implements DataSource {
  readonly simulated = true;
  private users: SimUser[] = [];
  private normalizer: Normalizer;
  private timer: number;
  private rand = rng(7);
  private t = 0;

  constructor(private settings: Settings, count = DEMO.length) {
    this.normalizer = new Normalizer({ ...normalizerConfig(settings), sampleRate: SR });
    this.setCount(count);
    // Warm up so the first frame already shows learned gains.
    for (let i = 0; i < 240; i++) this.step();
    this.timer = window.setInterval(() => this.step(), BLOCK_MS);
  }

  get count(): number {
    return this.users.length;
  }

  setCount(n: number): void {
    const users: SimUser[] = [];
    for (let i = 0; i < n; i++) {
      const existing = this.users[i];
      if (existing) {
        users.push(existing);
        continue;
      }
      const d = DEMO[i];
      const name = d ? d.name : `${EXTRA_NAMES[i % EXTRA_NAMES.length]} ${Math.floor(i / EXTRA_NAMES.length) + 1}`;
      const pct = d ? d.pct : 25 + this.rand() * 70;
      users.push({
        key: `sim:${i}`,
        name,
        baseDb: pct === null ? null : dbFromPct(pct),
        chattiness: d ? d.chattiness : 0.08 + this.rand() * 0.35,
        shouts: d?.shouts ?? this.rand() < 0.1,
        talking: false,
        phaseLeftMs: this.rand() * 2000,
        shoutLeftMs: 0,
        inDb: SILENCE_DB,
        outDb: SILENCE_DB,
        peakDb: SILENCE_DB,
      });
    }
    for (const gone of this.users.slice(n)) this.normalizer.remove(gone.key);
    this.users = users;
  }

  private step(): void {
    const r = this.rand;
    this.t += BLOCK_MS;
    const decay = (METER_DECAY_DB_PER_S * BLOCK_MS) / 1000;
    for (const u of this.users) {
      // Talk / pause state machine.
      u.phaseLeftMs -= BLOCK_MS;
      if (u.phaseLeftMs <= 0) {
        u.talking = u.baseDb !== null && r() < u.chattiness;
        u.phaseLeftMs = u.talking ? 1200 + r() * 3800 : 500 + r() * 2500;
        if (u.talking && u.shouts && r() < 0.25) u.shoutLeftMs = 400 + r() * 600;
      }
      let levelDb = NOISE_FLOOR_DB + (r() - 0.5) * 4; // background noise: below the voice gate
      let crestDb = 9;
      if (u.talking && u.baseDb !== null) {
        // Syllables: slow modulation, small jitter, and short gaps between words.
        const syll = 3 * Math.sin((this.t / 1000) * 2 * Math.PI * (3 + (u.key.length % 3)));
        levelDb = r() < 0.12 ? u.baseDb - 14 : u.baseDb + syll + (r() - 0.5) * 3;
        if (u.shoutLeftMs > 0) {
          u.shoutLeftMs -= BLOCK_MS;
          levelDb += 9;
          crestDb = 11;
        }
      }
      const meanSquare = Math.pow(10, levelDb / 10);
      const peak = Math.min(1, Math.pow(10, (levelDb + crestDb) / 20));
      const frames = (BLOCK_MS / 1000) * SR;

      const eff = effectiveUser(this.settings, u.key);
      this.normalizer.setOverrides(u.key, userOverrides(this.settings, eff));
      const autoGain = this.normalizer.processStats(u.key, { meanSquare, peak, frames });
      const controlled = this.settings.enabled && needsControl(eff);
      const g = controlled ? appliedGainDb(eff, autoGain) : 0;

      u.inDb = Math.max(levelDb, u.inDb - decay);
      const out = Number.isFinite(g) ? levelDb + g : SILENCE_DB;
      const outPeak = Number.isFinite(g) ? 20 * Math.log10(peak) + g : SILENCE_DB;
      u.outDb = Math.max(out, u.outDb - decay);
      u.peakDb = Math.max(outPeak, u.peakDb - decay);
    }
  }

  async poll(): Promise<Snapshot> {
    const participants: ParticipantSnapshot[] = this.users.map((u) => {
      const st = this.normalizer.state(u.key);
      const eff = effectiveUser(this.settings, u.key);
      return {
        key: u.key,
        name: u.name,
        inDb: u.inDb,
        outDb: u.outDb,
        peakDb: u.peakDb,
        speechDb: st?.speechDb ?? null,
        gainDb: st?.gainDb ?? 0,
        targetGainDb: st?.targetGainDb ?? 0,
        speaking: st?.active ?? false,
        excluded: !eff.auto,
        controlled: this.settings.enabled && needsControl(eff),
        pageMuted: false,
      };
    });
    const maxPeak = Math.max(SILENCE_DB, ...participants.map((p) => p.peakDb));
    return {
      service: 'simulation',
      channel: 'General',
      settingsLoaded: true,
      enabled: this.settings.enabled,
      targetDb: this.settings.targetDb,
      audioState: 'running',
      limiterDb: this.settings.clipProtection && maxPeak > -3 ? -(maxPeak + 3) * 0.9 : 0,
      simulated: true,
      participants,
    };
  }

  async reset(key?: string): Promise<void> {
    for (const u of this.users) if (key === undefined || u.key === key) this.normalizer.remove(u.key);
  }

  setSettings(s: Settings): void {
    this.settings = s;
    this.normalizer.setConfig(normalizerConfig(s));
  }

  dispose(): void {
    clearInterval(this.timer);
  }
}

/** Avatar accents for the demo users (others get a hashed accent). */
export const DEMO_ACCENTS: Record<string, string> = {
  'sim:0': '#818CF8',
  'sim:1': '#38BDF8',
  'sim:2': '#F472B6',
  'sim:3': '#FB923C',
  'sim:4': '#2DD4BF',
  'sim:5': '#94A3B8',
};
