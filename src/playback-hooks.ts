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

/** Log when the page changes volume/muted on an element that plays a remote track. */
function hookElementProp(prop: 'volume' | 'muted'): void {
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
        const src = this.srcObject;
        if (!(src instanceof MediaStream)) return;
        const remote = src.getAudioTracks().filter((t) => tracks.has(t.id));
        if (remote.length) {
          log(`page set ${prop}=${String(value)} on element playing ${remote.map((t) => shortId(t.id)).join(',')}`);
        }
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
  hookElementProp('volume');
  hookElementProp('muted');
  hookAudioContext();
}
