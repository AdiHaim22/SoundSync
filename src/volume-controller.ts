// Phase 1 experiments for changing one participant's level.
//
// Method A (gain):   route the track through our GainNode to the speakers and
//                    silence the page's own element for that track. Allows boost.
// Method B (volume): set HTMLMediaElement.volume on the page's element.
//                    Attenuation only (0..1), but zero changes to the audio path.

import { getAudioContext, monitors } from './audio-monitor';
import { log, shortId, warn } from './log';
import { elementsByTrackId, type RemoteTrackInfo } from './state';

interface SavedElementState {
  volume: number;
}

const saved = new Map<HTMLMediaElement, SavedElementState>();

const dbToLinear = (db: number) => Math.pow(10, db / 20);

function pageElements(trackId: string): HTMLMediaElement[] {
  return [...(elementsByTrackId.get(trackId) ?? [])];
}

export function applyGain(info: RemoteTrackInfo, db: number): void {
  const id = info.track.id;
  const m = monitors.get(id);
  if (!m) {
    warn(`track ${shortId(id)} is not monitored`);
    return;
  }
  const ac = getAudioContext();
  const els = pageElements(id);
  // Make dB relative to what the page was playing: the page's own element volume
  // (e.g. Discord's per-user volume) is the 0 dB reference, so gain(0) sounds unchanged.
  const base = els.length ? (saved.get(els[0])?.volume ?? els[0].volume) : 1;
  m.gain.gain.setTargetAtTime(base * dbToLinear(db), ac.currentTime, 0.02);

  if (!m.routed) {
    if (els.length === 0) {
      warn(
        `no page <audio>/<video> element is known for ${shortId(id)}; the page may play it via Web Audio. ` +
          'You will hear BOTH the original and our copy (doubled audio). Report this in the findings.',
      );
    }
    for (const el of els) {
      if (!saved.has(el)) saved.set(el, { volume: el.volume });
      el.volume = 0;
      const sinkId = (el as HTMLMediaElement & { sinkId?: string }).sinkId;
      const acWithSink = ac as AudioContext & { setSinkId?: (id: string) => Promise<void> };
      if (sinkId && acWithSink.setSinkId) {
        acWithSink.setSinkId(sinkId).catch((e) => warn('AudioContext.setSinkId failed', e));
      }
    }
    m.gain.connect(ac.destination);
    m.routed = true;
  }
  log(
    `track ${shortId(id)} now played through our GainNode at ${db >= 0 ? '+' : ''}${db} dB ` +
      `relative to the page's level (page element volume was ${base.toFixed(2)})`,
  );
}

export function restore(info: RemoteTrackInfo): void {
  const id = info.track.id;
  const m = monitors.get(id);
  if (m?.routed) {
    m.gain.disconnect();
    m.gain.gain.value = 1;
    m.routed = false;
  }
  for (const el of pageElements(id)) {
    const s = saved.get(el);
    if (s) {
      el.volume = s.volume;
      saved.delete(el);
    }
  }
  log(`track ${shortId(id)} restored to the page's original playback`);
}

export function setElementVolume(info: RemoteTrackInfo, volume: number): void {
  const els = pageElements(info.track.id);
  if (els.length === 0) {
    warn(`no page element known for ${shortId(info.track.id)}`);
    return;
  }
  const v = Math.min(1, Math.max(0, volume));
  for (const el of els) {
    if (!saved.has(el)) saved.set(el, { volume: el.volume });
    el.volume = v;
  }
  const orig = saved.get(els[0])!.volume;
  const rel = v > 0 && orig > 0 ? `${(20 * Math.log10(v / orig)).toFixed(1)} dB` : v === 0 ? 'silent' : 'n/a';
  log(
    `set element volume=${v} for ${shortId(info.track.id)} (${els.length} element(s)); ` +
      `page's own volume was ${orig.toFixed(2)} -> change ${rel}`,
  );
}
