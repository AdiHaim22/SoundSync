import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, Normalizer, ParticipantNormalizer, blockStats, toDb } from '../src/normalizer';
import { BLOCK, SR, blocks, concat, noise, silence, sine, speechLike, spiky } from './signals';

const TARGET = -24;
const make = (over = {}) => new ParticipantNormalizer({ sampleRate: SR, targetDb: TARGET, ...over });
const run = (n: ParticipantNormalizer, signal: Float32Array) => blocks(signal, (b) => n.processBlock(b));
const last = (a: number[]) => a[a.length - 1];

describe('block measurement', () => {
  it('measures a sine at its RMS level', () => {
    expect(toDb(blockStats(sine(-30, 100)).meanSquare)).toBeCloseTo(-30, 1);
  });
});

describe('steady signals converge to target', () => {
  it('boosts a quiet speaker (-34 dBFS -> +10 dB)', () => {
    const g = run(make(), sine(-34, 4000));
    expect(last(g)).toBeCloseTo(10, 1);
  });

  it('attenuates a loud speaker (-16 dBFS -> -8 dB)', () => {
    const g = run(make(), sine(-16, 2000));
    expect(last(g)).toBeCloseTo(-8, 1);
  });

  it('works with speech-like signals', () => {
    const g = run(make(), speechLike(-32, 4000));
    expect(last(g)).toBeGreaterThan(7);
    expect(last(g)).toBeLessThan(9);
  });
});

describe('clamping (whispers and shouts)', () => {
  it('limits boost to maxGainDb for a whisper', () => {
    const g = run(make(), sine(-45, 5000));
    expect(last(g)).toBeCloseTo(DEFAULT_CONFIG.maxGainDb, 1);
    expect(Math.max(...g)).toBeLessThanOrEqual(DEFAULT_CONFIG.maxGainDb + 1e-9);
  });

  it('limits cut to minGainDb for steady loud speech', () => {
    const g = run(make(), sine(-6, 2000));
    expect(last(g)).toBeCloseTo(DEFAULT_CONFIG.minGainDb, 1);
    // The shout guard may briefly cut further at the onset, within its extra range.
    expect(Math.min(...g)).toBeGreaterThanOrEqual(DEFAULT_CONFIG.minGainDb - DEFAULT_CONFIG.shoutExtraCutDb - 1e-9);
  });

  it('respects custom limits', () => {
    const g = run(make({ minGainDb: -3, maxGainDb: 3 }), sine(-40, 5000));
    expect(last(g)).toBeCloseTo(3, 1);
  });
});

describe('voice activity gate', () => {
  it('never boosts background noise below the gate', () => {
    const g = run(make(), noise(-60, 5000));
    expect(g.every((x) => x === 0)).toBe(true);
  });

  it('holds the gain during silence after speech', () => {
    const n = make();
    run(n, sine(-34, 4000));
    const before = n.current.gainDb;
    const g = run(n, silence(5000));
    expect(g.every((x) => x === before)).toBe(true);
    expect(n.current.active).toBe(false);
  });

  it('holds the gain during low noise between phrases', () => {
    const n = make();
    run(n, sine(-34, 4000));
    const before = n.current.gainDb;
    const g = run(n, noise(-65, 3000));
    expect(g.every((x) => x === before)).toBe(true);
  });

  it('keeps the gate open through pauses shorter than the hangover', () => {
    const n = make();
    run(n, sine(-34, 1000));
    const activeDuringPause = blocks(silence(200), (b) => (n.processBlock(b), n.current.active));
    expect(activeDuringPause.every(Boolean)).toBe(true);
    run(n, silence(400));
    expect(n.current.active).toBe(false);
  });

  it('uses hysteresis: a level between close and open does not open the gate', () => {
    const n = make(); // open -50, close -55
    run(n, sine(-52, 2000));
    expect(n.current.active).toBe(false);
    expect(n.current.gainDb).toBe(0);
  });

  it('uses hysteresis: a level between close and open keeps an open gate open', () => {
    const n = make();
    run(n, sine(-45, 500));
    run(n, sine(-52, 1000));
    expect(n.current.active).toBe(true);
  });
});

describe('bursty speech with silences', () => {
  it('converges on the speech level, not on the average including gaps', () => {
    const n = make();
    const parts: Float32Array[] = [];
    for (let i = 0; i < 12; i++) parts.push(speechLike(-34, 300, i + 1), silence(500));
    const g = run(n, concat(...parts));
    expect(last(g)).toBeGreaterThan(9);
    expect(last(g)).toBeLessThan(11);
  });

  it('does not drift upward during the gaps', () => {
    const n = make();
    run(n, speechLike(-34, 300));
    const g = run(n, silence(500));
    expect(new Set(g).size).toBe(1);
  });
});

describe('smoothing', () => {
  it('has no sudden jumps between blocks', () => {
    const g = run(make(), concat(sine(-44, 3000), sine(-10, 3000), sine(-44, 3000)));
    const steps = g.slice(1).map((x, i) => x - g[i]);
    // Gain may drop quickly (attack, shout guard) but never jumps up abruptly.
    expect(Math.max(...steps)).toBeLessThan(2);
    expect(Math.min(...steps)).toBeGreaterThan(-12);
  });

  it('reacts faster to a level increase (attack) than to a decrease (release)', () => {
    const settle = (signal: Float32Array, from: number, to: number) => {
      const n = make();
      run(n, sine(from, 3000));
      const g = run(n, signal);
      const target = TARGET - to;
      const start = g[0];
      const idx = g.findIndex((x) => Math.abs(x - target) <= 0.1 * Math.abs(target - start));
      return idx;
    };
    const attackBlocks = settle(sine(-18, 3000), -30, -18); // louder -> gain goes down
    const releaseBlocks = settle(sine(-30, 3000), -18, -30); // quieter -> gain goes up
    expect(attackBlocks).toBeGreaterThan(0);
    expect(attackBlocks).toBeLessThan(releaseBlocks);
  });
});

describe('peak ceiling (limiter safety)', () => {
  it('caps the boost so peaks stay below the ceiling', () => {
    const n = make();
    run(n, spiky(-40, -4, 5000));
    // RMS asks for +12 (clamped), but peaks at -4 dBFS allow only ceiling(-1) - (-4) = +3 dB.
    expect(n.current.gainDb).toBeLessThanOrEqual(3 + 1e-6);
    expect(n.current.gainDb).toBeGreaterThan(2.5);
  });
});

describe('multiple participants', () => {
  it('keeps independent state while people talk at the same time', () => {
    const norm = new Normalizer({ sampleRate: SR, targetDb: TARGET });
    const a = sine(-34, 4000, 200);
    const b = sine(-16, 4000, 300);
    for (let i = 0; i + BLOCK <= a.length; i += BLOCK) {
      norm.processBlock('a', a.subarray(i, i + BLOCK));
      norm.processBlock('b', b.subarray(i, i + BLOCK));
    }
    expect(norm.gainDb('a')).toBeCloseTo(10, 1);
    expect(norm.gainDb('b')).toBeCloseTo(-8, 1);
  });

  it('a silent participant keeps unity gain while another talks', () => {
    const norm = new Normalizer({ sampleRate: SR, targetDb: TARGET });
    blocks(sine(-34, 3000), (blk) => {
      norm.processBlock('talker', blk);
      norm.processBlock('listener', new Float32Array(blk.length));
    });
    expect(norm.gainDb('talker')).toBeGreaterThan(9);
    expect(norm.gainDb('listener')).toBe(0);
  });

  it('handles join and leave', () => {
    const norm = new Normalizer({ sampleRate: SR, targetDb: TARGET });
    norm.add('x');
    blocks(sine(-34, 3000), (blk) => norm.processBlock('x', blk));
    expect(norm.gainDb('x')).toBeGreaterThan(9);
    expect(norm.remove('x')).toBe(true);
    expect(norm.has('x')).toBe(false);
    expect(norm.gainDb('x')).toBe(0);
    norm.add('x');
    expect(norm.gainDb('x')).toBe(0);
  });

  it('changing the target applies to everyone', () => {
    const norm = new Normalizer({ sampleRate: SR, targetDb: TARGET });
    blocks(sine(-30, 3000), (blk) => norm.processBlock('p', blk));
    expect(norm.gainDb('p')).toBeCloseTo(6, 1);
    norm.setConfig({ targetDb: -20 });
    blocks(sine(-30, 4000), (blk) => norm.processBlock('p', blk));
    expect(norm.gainDb('p')).toBeCloseTo(10, 1);
  });
});

describe('robustness', () => {
  it('rejects invalid configuration', () => {
    expect(() => make({ minGainDb: 5, maxGainDb: -5 })).toThrow(RangeError);
    expect(() => make({ gateOpenDb: -60, gateCloseDb: -50 })).toThrow(RangeError);
    expect(() => make({ attackMs: 0 })).toThrow(RangeError);
  });

  it('ignores empty blocks', () => {
    const n = make();
    expect(n.processBlock(new Float32Array(0))).toBe(0);
  });

  it('accepts different block sizes (e.g. 128-frame worklet blocks)', () => {
    const n = make();
    blocks(sine(-34, 4000), (b) => n.processBlock(b), 128);
    expect(n.current.gainDb).toBeCloseTo(10, 1);
  });
});

describe('shout guard', () => {
  const shoutRun = (over = {}) => {
    const n = make(over);
    run(n, speechLike(-30, 4000)); // settle on normal speech: about +6 dB
    const settled = n.current.gainDb;
    const g = run(n, speechLike(-12, 400, 3)); // sudden shout, 18 dB louder
    return { settled, g };
  };

  it('cuts the gain within ~100 ms of a sudden shout', () => {
    const { settled, g } = shoutRun();
    expect(settled).toBeGreaterThan(5);
    // 5 blocks of 20 ms = 100 ms after the shout starts
    expect(g[4]).toBeLessThan(settled - 10);
  });

  it('is much faster than without the guard', () => {
    const withGuard = shoutRun().g[4];
    const without = shoutRun({ shoutWindowMs: 0 }).g[4];
    expect(withGuard).toBeLessThan(without - 3);
  });

  it('ignores normal speech dynamics (no pumping on steady speech)', () => {
    const a = make();
    const b = make({ shoutWindowMs: 0 });
    const ga = run(a, speechLike(-30, 6000));
    const gb = run(b, speechLike(-30, 6000));
    expect(Math.abs(last(ga) - last(gb))).toBeLessThan(0.5);
  });

  it('rejects negative guard settings', () => {
    expect(() => make({ shoutMarginDb: -1 })).toThrow(RangeError);
  });
});
