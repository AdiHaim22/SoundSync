// Per-track Web Audio graph:
//
//   remote track -> MediaStreamSource -+-> AnalyserNode            (measurement)
//                                      +-> GainNode -> [master]    (playback, only while routed)
//
// The master chain (limiter -> destination) is owned by the engine.

import { log, shortId, warn } from './log';
import { ownContexts, ownElements, type RemoteTrackInfo } from './state';

export interface TrackMonitor {
  stream: MediaStream;
  keepAlive: HTMLAudioElement;
  source: MediaStreamAudioSourceNode;
  analyser: AnalyserNode;
  /** Lookahead: playback is delayed slightly so gain changes land before the sound. */
  delay: DelayNode;
  gain: GainNode;
  buf: Float32Array<ArrayBuffer>;
  routed: boolean;
}

export const monitors = new Map<string, TrackMonitor>();

/**
 * Lookahead (seconds) added to playback while VoiceBalance plays a participant.
 * Measurement sees the sound this much earlier, so a sudden shout is turned
 * down before it is heard. Small enough not to be noticed in conversation.
 */
export const LOOKAHEAD_S = 0.06;

let ctx: AudioContext | null = null;

export function getAudioContext(): AudioContext {
  if (ctx) return ctx;
  ctx = new AudioContext({ latencyHint: 'interactive' });
  ownContexts.add(ctx);
  log(`AudioContext created: state=${ctx.state} sampleRate=${ctx.sampleRate}`);
  ctx.addEventListener('statechange', () => log(`AudioContext state=${ctx?.state}`));
  const resume = () => {
    if (ctx && ctx.state === 'suspended') void ctx.resume();
  };
  // Resume after autoplay suspension or device changes, on any user gesture.
  window.addEventListener('pointerdown', resume, true);
  window.addEventListener('keydown', resume, true);
  if (ctx.state !== 'running') warn('AudioContext is suspended until the next click/keypress on the page');
  return ctx;
}

export function hasAudioContext(): boolean {
  return ctx !== null;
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
  const delay = ac.createDelay(0.5);
  delay.delayTime.value = LOOKAHEAD_S;
  source.connect(analyser); // measure the undelayed signal...
  source.connect(delay); // ...and play it a little later
  delay.connect(gain);

  monitors.set(id, {
    stream,
    keepAlive,
    source,
    analyser,
    delay,
    gain,
    buf: new Float32Array(analyser.fftSize),
    routed: false,
  });
  log(`monitoring track ${shortId(id)}`);
}

export function unmonitorTrack(trackId: string): void {
  const m = monitors.get(trackId);
  if (!m) return;
  m.source.disconnect();
  m.delay.disconnect();
  m.gain.disconnect();
  m.keepAlive.srcObject = null;
  monitors.delete(trackId);
  log(`stopped monitoring track ${shortId(trackId)}`);
}
