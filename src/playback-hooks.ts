// Observe HOW the page plays remote audio: via media elements (srcObject),
// or via its own Web Audio graph. This answers which control point we can use.
// All hooks are passive: they call through to the native implementation.

import { log, shortId, warn } from './log';
import { elementsByTrackId, ownContexts, ownElements, tracks } from './state';

function describeElement(el: HTMLMediaElement): string {
  const sink = (el as HTMLMediaElement & { sinkId?: string }).sinkId;
  return `<${el.tagName.toLowerCase()}> inDOM=${el.isConnected} muted=${el.muted} volume=${el.volume} sinkId=${sink || 'default'}`;
}

function linkElementToStream(el: HTMLMediaElement, stream: MediaStream): void {
  for (const t of stream.getAudioTracks()) {
    let set = elementsByTrackId.get(t.id);
    if (!set) elementsByTrackId.set(t.id, (set = new Set()));
    if (set.has(el)) continue;
    set.add(el);
    const known = tracks.has(t.id) ? 'remote' : 'unknown(local?)';
    log(`page plays ${known} audio track ${shortId(t.id)} through ${describeElement(el)}`);
  }
}

function hookSrcObject(): void {
  const desc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'srcObject');
  if (!desc?.set || !desc.get) {
    warn('cannot hook HTMLMediaElement.srcObject');
    return;
  }
  const { get, set } = desc;
  Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', {
    configurable: true,
    enumerable: desc.enumerable,
    get() {
      return get.call(this);
    },
    set(value: MediaProvider | null) {
      set.call(this, value);
      try {
        if (ownElements.has(this) || !(value instanceof MediaStream)) return;
        linkElementToStream(this, value);
        value.addEventListener('addtrack', () => linkElementToStream(this, value));
      } catch (e) {
        warn('srcObject hook error', e);
      }
    },
  });
}

function remoteTrackIdsOf(el: HTMLMediaElement): string[] {
  const src = el.srcObject;
  if (!(src instanceof MediaStream)) return [];
  return src
    .getAudioTracks()
    .map((t) => t.id)
    .filter((id) => tracks.has(id));
}

// ---- Controlled volume -------------------------------------------------------
// While VoiceBalance controls an element, the page still reads and writes its
// own volume value (remembered in pageVolumes), but the element is actually kept
// silent because we play the participant through our own Web Audio graph.
// releaseControl() puts the page's value back, so disabling restores everything.

const pageVolumes = new WeakMap<HTMLMediaElement, number>();
const controlled = new WeakSet<HTMLMediaElement>();
let nativeVolume: { get: () => number; set: (v: number) => void } | null = null;

function nativeGetVolume(el: HTMLMediaElement): number {
  return nativeVolume ? nativeVolume.get.call(el) : el.volume;
}

function nativeSetVolume(el: HTMLMediaElement, v: number): void {
  if (nativeVolume) nativeVolume.set.call(el, v);
  else el.volume = v;
}

/** The volume the page (e.g. Discord's per-user slider) wants for this element. */
export function getPageVolume(el: HTMLMediaElement): number {
  return pageVolumes.get(el) ?? nativeGetVolume(el);
}

export function isControlled(el: HTMLMediaElement): boolean {
  return controlled.has(el);
}

export function takeControl(el: HTMLMediaElement): void {
  if (controlled.has(el)) return;
  if (!pageVolumes.has(el)) pageVolumes.set(el, nativeGetVolume(el));
  controlled.add(el);
  nativeSetVolume(el, 0);
}

export function releaseControl(el: HTMLMediaElement): void {
  if (!controlled.has(el)) return;
  controlled.delete(el);
  nativeSetVolume(el, pageVolumes.get(el) ?? 1);
}

function hookVolume(): void {
  const desc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'volume');
  if (!desc?.set || !desc.get) {
    warn('cannot hook HTMLMediaElement.volume');
    return;
  }
  const { get, set } = desc;
  nativeVolume = { get: get as () => number, set: set as (v: number) => void };
  Object.defineProperty(HTMLMediaElement.prototype, 'volume', {
    configurable: true,
    enumerable: desc.enumerable,
    get() {
      return controlled.has(this) ? (pageVolumes.get(this) ?? 1) : get.call(this);
    },
    set(value: number) {
      if (ownElements.has(this)) {
        set.call(this, value);
        return;
      }
      const v = Number(value);
      if (controlled.has(this)) {
        // Mirror native validation so the page sees identical behavior.
        if (!Number.isFinite(v)) throw new TypeError("Failed to set the 'volume' property: The provided double value is non-finite.");
        if (v < 0 || v > 1) throw new DOMException(`The volume provided (${v}) is outside the range [0, 1].`, 'IndexSizeError');
        pageVolumes.set(this, v);
      } else {
        set.call(this, value);
        pageVolumes.set(this, get.call(this) as number);
      }
      const remote = remoteTrackIdsOf(this);
      if (remote.length) log(`page set volume=${v} on element playing ${remote.map(shortId).join(',')}`);
    },
  });
}

/** Log when the page changes muted on an element that plays a remote track. */
function hookElementProp(prop: 'muted'): void {
  const desc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, prop);
  if (!desc?.set || !desc.get) return;
  const { get, set } = desc;
  Object.defineProperty(HTMLMediaElement.prototype, prop, {
    configurable: true,
    enumerable: desc.enumerable,
    get() {
      return get.call(this);
    },
    set(value: unknown) {
      const before = get.call(this);
      set.call(this, value);
      try {
        if (ownElements.has(this) || before === value) return;
        const remote = remoteTrackIdsOf(this);
        if (remote.length) log(`page set ${prop}=${String(value)} on element playing ${remote.map(shortId).join(',')}`);
      } catch {
        /* ignore */
      }
    },
  });
}

function hookAudioContext(): void {
  const proto = AudioContext.prototype as unknown as Record<string, unknown>;
  for (const name of ['createMediaStreamSource', 'createMediaStreamTrackSource']) {
    const orig = proto[name];
    if (typeof orig !== 'function') continue;
    proto[name] = function (this: AudioContext, arg: MediaStream | MediaStreamTrack) {
      if (!ownContexts.has(this)) {
        const ids =
          arg instanceof MediaStream ? arg.getAudioTracks().map((t) => t.id) : arg instanceof MediaStreamTrack ? [arg.id] : [];
        const remote = ids.filter((id) => tracks.has(id));
        log(
          `page called AudioContext.${name}(${ids.map(shortId).join(',')})` +
            (remote.length ? ' <-- REMOTE track: page plays/processes it with Web Audio' : ' (local/unknown track)'),
        );
      }
      return (orig as (a: unknown) => AudioNode).call(this, arg);
    };
  }
}

export function installPlaybackHooks(): void {
  hookSrcObject();
  hookVolume();
  hookElementProp('muted');
  hookAudioContext();
}
