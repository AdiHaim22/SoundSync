// Synthetic test signals. All levels are RMS in dBFS.

export const SR = 48000;
export const BLOCK = 960; // 20 ms at 48 kHz

const lin = (db: number) => Math.pow(10, db / 20);
const frames = (ms: number) => Math.round((ms / 1000) * SR);

export function sine(rmsDb: number, ms: number, freq = 220): Float32Array {
  const out = new Float32Array(frames(ms));
  const amp = lin(rmsDb) * Math.SQRT2;
  for (let i = 0; i < out.length; i++) out[i] = amp * Math.sin((2 * Math.PI * freq * i) / SR);
  return out;
}

export function silence(ms: number): Float32Array {
  return new Float32Array(frames(ms));
}

/** Deterministic pseudo-random generator so tests are reproducible. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function scaleToRms(buf: Float32Array, rmsDb: number): Float32Array {
  let sum = 0;
  for (const v of buf) sum += v * v;
  const rms = Math.sqrt(sum / buf.length) || 1;
  const k = lin(rmsDb) / rms;
  for (let i = 0; i < buf.length; i++) buf[i] *= k;
  return buf;
}

export function noise(rmsDb: number, ms: number, seed = 1): Float32Array {
  const r = rng(seed);
  const out = new Float32Array(frames(ms));
  for (let i = 0; i < out.length; i++) out[i] = r() * 2 - 1;
  return scaleToRms(out, rmsDb);
}

/** Noise with a ~4 Hz syllable envelope, roughly like running speech. */
export function speechLike(rmsDb: number, ms: number, seed = 7): Float32Array {
  const r = rng(seed);
  const out = new Float32Array(frames(ms));
  for (let i = 0; i < out.length; i++) {
    const env = 0.3 + 0.7 * Math.abs(Math.sin((2 * Math.PI * 4 * i) / SR));
    out[i] = (r() * 2 - 1) * env;
  }
  return scaleToRms(out, rmsDb);
}

/** Low-RMS signal with sparse high peaks (clicks), to exercise the peak ceiling. */
export function spiky(rmsDb: number, peakDb: number, ms: number): Float32Array {
  const out = sine(rmsDb, ms);
  const p = lin(peakDb);
  for (let i = 0; i < out.length; i += SR / 10) out[i] = p;
  return out;
}

export function concat(...parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** Split a signal into blocks and run fn on each; returns fn's results. */
export function blocks<T>(signal: Float32Array, fn: (block: Float32Array) => T, size = BLOCK): T[] {
  const res: T[] = [];
  for (let i = 0; i + size <= signal.length; i += size) res.push(fn(signal.subarray(i, i + size)));
  return res;
}
