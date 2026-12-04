// Integration engine: connects the pure Normalizer to the real remote tracks.
//
// Every TICK_MS, for each remote audio track:
//   1. read a block from its AnalyserNode and feed the participant's normalizer;
//   2. if normalization applies, play the track through our GainNode at the
//      computed gain (the page's own element is kept silent), mirroring the
//      page's mute / deafen / output device; otherwise give playback back to
//      the page exactly as it was.
//
// The page's per-user volume (Discord's "User Volume" slider) is intentionally
// ignored while VoiceBalance controls a participant, and restored when it stops.

import { getAudioContext, hasAudioContext, monitors } from './audio-monitor';
import { log, shortId } from './log';
import {
  DEFAULT_SETTINGS,
  appliedGainDb,
  effectiveUser,
  needsControl,
  type ParticipantSnapshot,
  type Settings,
  type Snapshot,
} from './messages';
import { Normalizer, blockStats, dbToLinear, peakToDb, toDb } from './normalizer';
import { normalizerConfig, userOverrides } from './tuning';
import { getPageVolume, isControlled, releaseControl, takeControl } from './playback-hooks';
import { discordDisplayName, learnFromSpeaking, nameByElimination } from './services/discord';
import { elementsByTrackId, participantFor, tracks, type RemoteTrackInfo } from './state';

const TICK_MS = 50;
const MAX_BLOCK_MS = 200; // after timer throttling, don't pretend we heard more than this
const METER_DECAY_DB_PER_S = 30;
const GAIN_RAMP_TAU_S = 0.03;
const SILENCE_DB = -120;

let settings: Settings = { ...DEFAULT_SETTINGS, enabled: false };
let settingsLoaded = false;
const normalizer = new Normalizer(normalizerConfig(DEFAULT_SETTINGS));
let limiter: DynamicsCompressorNode | null = null;
let currentSinkId = '';
let tickTimer: number | undefined;
let lastTick = 0;
let levelLogging = false;
let lastLevelLog = 0;

interface TrackView {
  key: string;
  inDb: number;
  outDb: number;
  peakDb: number;
  pageMuted: boolean;
}
const views = new Map<string, TrackView>();

export function participantKey(info: RemoteTrackInfo): string {
  return participantFor(info) ?? `track:${info.track.id}`;
}

const isDiscord = /(^|\.)discord\.com$/i.test(location.hostname);
let lastNameLearn = 0;

// The service's own name (e.g. Discord) or a fallback. A custom name set in the
// popup (settings.users[key].name) is applied on top of this and always wins.
function displayName(key: string): string {
  if (isDiscord && !key.startsWith('track:')) {
    const n = discordDisplayName(key);
    if (n) return n;
  }
  if (key.startsWith('track:')) {
    if (isDiscord) {
      const keys = [...tracks.values()].map(participantKey);
      const unidentified = keys.filter((k) => k.startsWith('track:')).length;
      const n = nameByElimination(unidentified, keys.filter((k) => !k.startsWith('track:')));
      if (n) return n;
    }
    return `Not identified yet · ${shortId(key.slice(6)).slice(0, 4)}`;
  }
  return `User …${key.slice(-4)}`;
}

function ensureLimiter(ac: AudioContext): DynamicsCompressorNode {
  if (limiter) return limiter;
  // Safety limiter on the summed output of everything we play.
  limiter = ac.createDynamicsCompressor();
  configureLimiter(limiter);
  limiter.knee.value = 0;
  limiter.attack.value = 0.002;
  limiter.release.value = 0.1;
  limiter.connect(ac.destination);
  return limiter;
}

/** Clip protection on: brick-wall-ish limiter at -3 dBFS. Off: transparent (ratio 1). */
function configureLimiter(l: DynamicsCompressorNode): void {
  l.threshold.value = settings.clipProtection ? -3 : 0;
  l.ratio.value = settings.clipProtection ? 20 : 1;
}

function syncOutputDevice(ac: AudioContext, el: HTMLMediaElement): void {
  const want = (el as HTMLMediaElement & { sinkId?: string }).sinkId ?? '';
  if (want === currentSinkId) return;
  const withSink = ac as AudioContext & { setSinkId?: (id: string) => Promise<void> };
  if (!withSink.setSinkId) return;
  currentSinkId = want;
  withSink
    .setSinkId(want)
    .then(() => log(`output device synced to page (${want || 'default'})`))
    .catch((e) => log('could not switch output device', e));
}

function pageWantsSilence(els: HTMLMediaElement[]): boolean {
  return els.every((el) => el.muted || el.paused || getPageVolume(el) === 0);
}

function route(trackId: string): void {
  const m = monitors.get(trackId);
  const els = [...(elementsByTrackId.get(trackId) ?? [])];
  if (!m || m.routed || !limiter) return;
  m.gain.connect(limiter);
  m.routed = true;
  for (const el of els) takeControl(el);
  log(`now normalizing track ${shortId(trackId)}`);
}

function unroute(trackId: string): void {
  const m = monitors.get(trackId);
  for (const el of elementsByTrackId.get(trackId) ?? []) releaseControl(el);
  if (m?.routed) {
    m.gain.disconnect();
    m.routed = false;
    log(`gave track ${shortId(trackId)} back to the page`);
  }
}

/** Called when a remote track goes away. */
export function onTrackRemoved(trackId: string): void {
  unroute(trackId);
  views.delete(trackId);
}

function tick(): void {
  if (!hasAudioContext()) return;
  const ac = getAudioContext();
  const now = performance.now();
  const dtMs = Math.min(MAX_BLOCK_MS, Math.max(1, lastTick ? now - lastTick : TICK_MS));
  lastTick = now;
  const running = ac.state === 'running';
  if (running) ensureLimiter(ac);

  for (const info of tracks.values()) {
    const id = info.track.id;
    const m = monitors.get(id);
    if (!m) continue;
    const key = participantKey(info);
    const eff = effectiveUser(settings, key);

    // 1. Measure and update the normalizer (also for locked users, so the popup can show their level).
    normalizer.setOverrides(key, userOverrides(settings, eff));
    m.analyser.getFloatTimeDomainData(m.buf);
    const stats = blockStats(m.buf);
    stats.frames = Math.round((dtMs / 1000) * ac.sampleRate);
    const autoGainDb = normalizer.processStats(key, stats);
    const gainDb = appliedGainDb(eff, autoGainDb); // -Infinity when muted by us

    // 2. Decide who plays this track.
    const els = [...(elementsByTrackId.get(id) ?? [])];
    const silent = els.length > 0 && pageWantsSilence(els);
    const shouldControl = settingsLoaded && settings.enabled && running && els.length > 0 && needsControl(eff);

    if (shouldControl) {
      syncOutputDevice(ac, els[0]);
      const target = silent || !Number.isFinite(gainDb) ? 0 : dbToLinear(gainDb);
      if (!m.routed) {
        route(id);
        m.gain.gain.value = target; // start at the right level: no dip or fade on hand-over
      } else {
        m.gain.gain.setTargetAtTime(target, ac.currentTime, GAIN_RAMP_TAU_S);
      }
    } else if (m.routed || els.some(isControlled)) {
      unroute(id);
    }

    // 3. Meters for the popup.
    const blockDb = toDb(stats.meanSquare);
    const v = views.get(id) ?? { key, inDb: SILENCE_DB, outDb: SILENCE_DB, peakDb: SILENCE_DB, pageMuted: false };
    const decay = (METER_DECAY_DB_PER_S * dtMs) / 1000;
    v.key = key;
    v.inDb = Math.max(blockDb, v.inDb - decay);
    const outGain = m.routed ? (silent ? -Infinity : gainDb) : silent ? -Infinity : 0;
    const applied = Number.isFinite(outGain) ? blockDb + outGain : SILENCE_DB;
    const peak = Number.isFinite(outGain) ? peakToDb(stats.peak) + outGain : SILENCE_DB;
    v.outDb = Math.max(applied, v.outDb - decay);
    v.peakDb = Math.max(peak, v.peakDb - decay);
    v.pageMuted = silent;
    views.set(id, v);
  }

  if (isDiscord && now - lastNameLearn >= 500) {
    lastNameLearn = now;
    const speaking = new Set<string>();
    for (const v of views.values()) if (normalizer.state(v.key)?.active) speaking.add(v.key);
    learnFromSpeaking([...speaking]);
  }

  if (levelLogging && now - lastLevelLog >= 1000) {
    lastLevelLog = now;
    const line = [...views.values()]
      .filter((v) => v.inDb > -60)
      .map((v) => `[${settings.users[v.key]?.name ?? displayName(v.key)}] in ${v.inDb.toFixed(1)} gain ${normalizer.gainDb(v.key).toFixed(1)} dB`)
      .join('   ');
    if (line) log(`levels: ${line}`);
  }
}

export function startEngine(): void {
  if (tickTimer === undefined) tickTimer = window.setInterval(tick, TICK_MS);
}

export function applySettings(next: Settings): void {
  const first = !settingsLoaded;
  const changed = first || next.enabled !== settings.enabled || next.targetDb !== settings.targetDb;
  settings = next;
  settingsLoaded = true;
  normalizer.setConfig(normalizerConfig(next));
  if (limiter) configureLimiter(limiter);
  if (changed) log(`settings: ${next.enabled ? 'ON' : 'OFF'}, target ${next.targetDb} dBFS`);
}

/** Forget what was learned (gains restart from 0 dB): one participant, or everyone. */
export function resetLearning(key?: string): void {
  if (key !== undefined) {
    normalizer.remove(key);
    log(`reset: ${displayName(key)} restarts from 0 dB`);
    return;
  }
  for (const k of normalizer.ids()) normalizer.remove(k);
  log('reset: all participants restart from 0 dB');
}

export function setLevelLogging(on: boolean): void {
  levelLogging = on;
  log(`level logging ${on ? 'ON' : 'OFF'}`);
}

export function snapshot(): Snapshot {
  const participants: ParticipantSnapshot[] = [];
  const seen = new Set<string>();
  for (const info of tracks.values()) {
    const v = views.get(info.track.id);
    const key = participantKey(info);
    if (seen.has(key)) continue;
    seen.add(key);
    const st = normalizer.state(key);
    const m = monitors.get(info.track.id);
    participants.push({
      key,
      name: displayName(key),
      inDb: v?.inDb ?? SILENCE_DB,
      outDb: v?.outDb ?? SILENCE_DB,
      speechDb: st?.speechDb ?? null,
      peakDb: v?.peakDb ?? SILENCE_DB,
      gainDb: st?.gainDb ?? 0,
      targetGainDb: st?.targetGainDb ?? 0,
      speaking: st?.active ?? false,
      excluded: !effectiveUser(settings, key).auto,
      controlled: m?.routed ?? false,
      pageMuted: v?.pageMuted ?? false,
    });
  }
  participants.sort((a, b) => a.name.localeCompare(b.name));
  return {
    service: location.hostname,
    settingsLoaded,
    enabled: settings.enabled,
    targetDb: settings.targetDb,
    audioState: hasAudioContext() ? getAudioContext().state : 'none',
    limiterDb: limiter && settings.clipProtection ? limiter.reduction : 0,
    participants,
  };
}
