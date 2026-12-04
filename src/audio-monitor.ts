// Per-track level measurement with Web Audio AnalyserNodes.
// Measures a rolling RMS (~400 ms) in dBFS for every remote audio track.

import { log, shortId, warn } from './log';
import { displayNameFor, ownContexts, ownElements, participantFor, tracks, type RemoteTrackInfo } from './state';

const TICK_MS = 50;
const WINDOW_MS = 400;
const WINDOW_BLOCKS = Math.round(WINDOW_MS / TICK_MS);
const SILENCE_DB = -100;
const ACTIVE_DB = -60;

export interface TrackMonitor {
  stream: MediaStream;
  keepAlive: HTMLAudioElement;
  source: MediaStreamAudioSourceNode;
  analyser: AnalyserNode;
  gain: GainNode;
  buf: Float32Array<ArrayBuffer>;
  blocks: number[];
  blockSum: number;
  rmsDb: number;
  peakDb: number;
  routed: boolean;
}

export const monitors = new Map<string, TrackMonitor>();

let ctx: AudioContext | null = null;
let tickTimer: number | undefined;
let reportTimer: number | undefined;
let levelLogging = true;

export function getAudioContext(): AudioContext {
  if (ctx) return ctx;
  ctx = new AudioContext({ latencyHint: 'interactive' });
  ownContexts.add(ctx);
  log(`AudioContext created: state=${ctx.state} sampleRate=${ctx.sampleRate}`);
  ctx.addEventListener('statechange', () => log(`AudioContext state=${ctx?.state}`));
  if (ctx.state !== 'running') {
    const resume = () => {
      void ctx?.resume();
      window.removeEventListener('pointerdown', resume, true);
      window.removeEventListener('keydown', resume, true);
    };
    window.addEventListener('pointerdown', resume, true);
    window.addEventListener('keydown', resume, true);
    warn('AudioContext is suspended until the next click/keypress on the page');
  }
  return ctx;
}

export function monitorTrack(info: RemoteTrackInfo): void {
  const id = info.track.id;
  if (monitors.has(id)) return;
  const ac = getAudioContext();
  const stream = new MediaStream([info.track]);

  // Chrome quirk: a remote WebRTC stream feeds silence into Web Audio unless it
  // is also attached to a media element. A muted, detached element is enough.
  const keepAlive = new Audio();
  ownElements.add(keepAlive);
  keepAlive.muted = true;
  keepAlive.srcObject = stream;
  keepAlive.play().catch((e) => warn(`keep-alive play() failed for ${shortId(id)}:`, e));

  const source = ac.createMediaStreamSource(stream);
  const analyser = ac.createAnalyser();
  analyser.fftSize = 2048; // ~43 ms at 48 kHz
  const gain = ac.createGain();
  source.connect(analyser);
  source.connect(gain); // gain -> destination only while a gain experiment is active

  monitors.set(id, {
    stream,
    keepAlive,
    source,
    analyser,
    gain,
    buf: new Float32Array(analyser.fftSize),
    blocks: [],
    blockSum: 0,
    rmsDb: SILENCE_DB,
    peakDb: SILENCE_DB,
    routed: false,
  });
  log(`monitoring track ${shortId(id)}`);
  ensureTimers();
}

export function unmonitorTrack(trackId: string): void {
  const m = monitors.get(trackId);
  if (!m) return;
  m.source.disconnect();
  m.gain.disconnect();
  m.keepAlive.srcObject = null;
  monitors.delete(trackId);
  log(`stopped monitoring track ${shortId(trackId)}`);
}

export function setLevelLogging(on: boolean): void {
  levelLogging = on;
  log(`level logging ${on ? 'ON' : 'OFF'}`);
}

function toDb(meanSquare: number): number {
  if (meanSquare <= 1e-10) return SILENCE_DB;
  return Math.max(SILENCE_DB, 10 * Math.log10(meanSquare));
}

function tick(): void {
  for (const m of monitors.values()) {
    m.analyser.getFloatTimeDomainData(m.buf);
    let sum = 0;
    let peak = 0;
    for (let i = 0; i < m.buf.length; i++) {
      const s = m.buf[i];
      sum += s * s;
      const a = Math.abs(s);
      if (a > peak) peak = a;
    }
    const ms = sum / m.buf.length;
    m.blocks.push(ms);
    m.blockSum += ms;
    if (m.blocks.length > WINDOW_BLOCKS) m.blockSum -= m.blocks.shift()!;
    m.rmsDb = toDb(m.blockSum / m.blocks.length);
    m.peakDb = peak > 0 ? Math.max(SILENCE_DB, 20 * Math.log10(peak)) : SILENCE_DB;
  }
}

export function labelFor(info: RemoteTrackInfo): string {
  const name = displayNameFor(info);
  if (name) return `${name} ${shortId(info.track.id)}`;
  const who = participantFor(info);
  const parts = [shortId(info.track.id), `mid=${info.mid ?? '?'}`];
  if (info.ssrc !== undefined) parts.push(`ssrc=${info.ssrc}`);
  if (who) parts.push(`user=${who}`);
  return parts.join(' ');
}

function report(): void {
  if (!levelLogging) return;
  const active = [...monitors.entries()].filter(([, m]) => m.rmsDb > ACTIVE_DB);
  if (active.length === 0) return;
  const line = active
    .map(([id, m]) => {
      const info = tracks.get(id);
      const label = info ? labelFor(info) : shortId(id);
      return `[${label}] ${m.rmsDb.toFixed(1)} dBFS`;
    })
    .join('   ');
  log(`levels (${WINDOW_MS} ms RMS): ${line}`);
}

function ensureTimers(): void {
  if (tickTimer === undefined) tickTimer = window.setInterval(tick, TICK_MS);
  if (reportTimer === undefined) reportTimer = window.setInterval(report, 1000);
}
