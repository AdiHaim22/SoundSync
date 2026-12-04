import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, appliedGainDb, effectiveUser, needsControl, sanitizeSettings, type ParticipantSnapshot } from '../src/messages';
import { Normalizer } from '../src/normalizer';
import { normalizerConfig, userOverrides } from '../src/tuning';
import { dbFromPct, derive, pctFromDb } from '../popup/levels';
import { SR, blocks, sine } from './signals';

describe('settings', () => {
  it('migrates the old excluded list into per-user settings', () => {
    const s = sanitizeSettings({ excluded: ['42'] } as never);
    expect(s.users['42']).toEqual({ auto: false });
    expect(effectiveUser(s, '42').auto).toBe(false);
    expect(effectiveUser(s, '7').auto).toBe(true);
  });

  it('drops invalid per-user values and clamps the rest', () => {
    const s = sanitizeSettings({ users: { a: { trimDb: 99, muted: 'yes' }, b: {} } } as never);
    expect(s.users.a).toEqual({ trimDb: 12 });
    expect(s.users.b).toBeUndefined();
  });

  it('keeps a trimmed custom name and drops empty ones', () => {
    const s = sanitizeSettings({ users: { a: { name: '  Dani   B ' }, b: { name: '   ' }, c: { name: 'x'.repeat(80) } } } as never);
    expect(s.users.a).toEqual({ name: 'Dani B' });
    expect(s.users.b).toBeUndefined();
    expect(s.users.c.name).toHaveLength(40);
    expect(effectiveUser(s, 'a').custom).toBe(false); // a name is not an audio override
  });

  it('new users follow autoNewUsers', () => {
    const s = sanitizeSettings({ autoNewUsers: false });
    expect(effectiveUser(s, 'x').auto).toBe(false);
    expect(needsControl(effectiveUser(s, 'x'))).toBe(false);
  });

  it('applied gain: auto + trim, muted is silent, locked keeps only the trim', () => {
    const s = sanitizeSettings({ users: { m: { muted: true }, l: { auto: false, trimDb: 3 } } });
    expect(appliedGainDb(effectiveUser(s, 'n'), 5)).toBe(5);
    expect(appliedGainDb(effectiveUser(s, 'm'), 5)).toBe(-Infinity);
    expect(appliedGainDb(effectiveUser(s, 'l'), 5)).toBe(3);
  });
});

describe('UI level scale', () => {
  it('70% is the default target and the scale round-trips', () => {
    expect(pctFromDb(DEFAULT_SETTINGS.targetDb)).toBe(70);
    expect(dbFromPct(pctFromDb(-31.3))).toBeCloseTo(-31.3, 6);
    expect(dbFromPct(10)).toBeCloseTo(-48, 6);
    expect(dbFromPct(100)).toBeCloseTo(-12, 6);
  });
});

const snap = (over: Partial<ParticipantSnapshot>): ParticipantSnapshot => ({
  key: 'k',
  name: 'K',
  inDb: -30,
  outDb: -24,
  peakDb: -15,
  speechDb: -30,
  gainDb: 6,
  targetGainDb: 6,
  speaking: true,
  excluded: false,
  controlled: true,
  pageMuted: false,
  ...over,
});

describe('status', () => {
  const s = DEFAULT_SETTINGS;
  const st = (p: ParticipantSnapshot, settings = s) => derive(p, effectiveUser(settings, p.key), settings);

  it('balanced when output is within tolerance', () => {
    const d = st(snap({}));
    expect(d.status).toBe('balanced');
    expect(d.outLoudDb).toBeCloseTo(-24);
    expect(d.balanced).toBe(true);
  });

  it('adjusting while the gain is still moving', () => {
    expect(st(snap({ gainDb: 1, targetGainDb: 6 })).status).toBe('adjusting');
  });

  it('below target and at limit when the boost cap is reached', () => {
    const d = st(snap({ speechDb: -40, gainDb: 12, targetGainDb: 12 }));
    expect(d.status).toBe('below');
    expect(d.atLimit).toBe('boost');
    expect(d.needsAdjustment).toBe(true);
  });

  it('silent users keep their gain but are not counted as speaking', () => {
    expect(st(snap({ speaking: false })).status).toBe('silent');
    expect(st(snap({ speechDb: null, speaking: false })).outLoudDb).toBeNull();
  });

  it('muted, locked and clipping', () => {
    const s2 = sanitizeSettings({ users: { m: { muted: true }, l: { auto: false } } });
    expect(st(snap({ key: 'm' }), s2).status).toBe('muted');
    expect(st(snap({ key: 'l' }), s2).status).toBe('locked');
    expect(st(snap({ peakDb: 0 })).status).toBe('clipping');
  });
});

describe('per-user normalizer overrides', () => {
  it('an individual target and limit apply to one participant only', () => {
    const s = sanitizeSettings({ users: { quiet: { targetDb: -30, maxBoostDb: 4 } } });
    const n = new Normalizer({ ...normalizerConfig(s), sampleRate: SR });
    for (const id of ['quiet', 'other']) n.setOverrides(id, userOverrides(s, effectiveUser(s, id)));
    const sig = sine(-40, 4000);
    blocks(sig, (b) => {
      n.processBlock('quiet', b);
      return n.processBlock('other', b);
    });
    expect(n.gainDb('quiet')).toBeCloseTo(4, 1); // wants +10 to reach -30, capped at +4
    expect(n.gainDb('other')).toBeCloseTo(12, 1); // wants +16 to reach -24, capped at +12
  });

  it('global changes keep per-user overrides', () => {
    const n = new Normalizer({ sampleRate: SR });
    n.add('a');
    n.setOverrides('a', { targetDb: -30 });
    n.setConfig({ targetDb: -20 });
    expect(n.configFor('a').targetDb).toBe(-30);
    expect(n.configFor('b').targetDb).toBe(-20);
  });
});
