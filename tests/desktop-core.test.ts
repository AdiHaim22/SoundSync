import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DESKTOP_SETTINGS,
  DEFAULT_PROFILES,
  DesktopController,
  MAX_PROFILES,
  MAX_VOLUME,
  activeProfile,
  dbToVolume,
  deleteProfileNamed,
  modePatch,
  profilePatch,
  sanitizeDesktopSettings,
  saveProfileAs,
  userMode,
  volumeToDb,
  type UserReading,
} from '../betterdiscord/src/core';

const A = '111111111111111111';
const B = '222222222222222222';
const amp = (db: number) => Math.pow(10, db / 20);

/** Simulates Discord: audioLevel is the input level (pre-volume), or input * volume when post-volume. */
function run(ctl: DesktopController, inputs: Record<string, number>, seconds: number, discordVolume = 100) {
  const post = ctl.current.levelIsPostVolume;
  const volumes: Record<string, number> = {};
  let last = ctl.step([], 100);
  for (let t = 0; t < seconds * 10; t++) {
    const readings: UserReading[] = Object.entries(inputs).map(([id, db]) => ({
      id,
      level: Math.min(1, amp(db) * (post ? (volumes[id] ?? discordVolume) / 100 : 1)),
      discordVolume,
    }));
    last = ctl.step(readings, 100);
    for (const { id, volume } of last.set) volumes[id] = volume;
    for (const id of last.restore) delete volumes[id];
  }
  return { volumes, last };
}

describe('volume units', () => {
  it('100 is unity, 200 is the max (+6 dB)', () => {
    expect(volumeToDb(100)).toBeCloseTo(0);
    expect(dbToVolume(0)).toBeCloseTo(100);
    expect(dbToVolume(-6.02)).toBeCloseTo(50, 0);
    expect(dbToVolume(20)).toBe(MAX_VOLUME);
  });
});

describe('DesktopController', () => {
  it('brings a loud and a quiet talker toward the same output level', () => {
    const ctl = new DesktopController({ targetDb: -20, maxBoostDb: 6, maxCutDb: 18 });
    const { volumes } = run(ctl, { [A]: -8, [B]: -24 }, 10);
    const outA = -8 + volumeToDb(volumes[A]);
    const outB = -24 + volumeToDb(volumes[B]);
    expect(outA).toBeCloseTo(-20, 0);
    expect(outB).toBeCloseTo(-20, 0);
  });

  it('ignores Discord slider volume when the level is pre-volume', () => {
    const ctl = new DesktopController({ targetDb: -20 });
    const { volumes } = run(ctl, { [A]: -10 }, 8, 18);
    expect(volumeToDb(volumes[A])).toBeCloseTo(-10, 0);
  });

  it('compensates for its own volume when the level is post-volume', () => {
    const ctl = new DesktopController({ targetDb: -20, levelIsPostVolume: true });
    const first = run(ctl, { [A]: -10 }, 10).volumes[A];
    const later = run(ctl, { [A]: -10 }, 10).volumes[A];
    expect(volumeToDb(later)).toBeCloseTo(volumeToDb(first), 0);
    expect(volumeToDb(later)).toBeCloseTo(-10, 0);
  });

  it('caps boosts at Discord max volume', () => {
    const ctl = new DesktopController({ targetDb: -10, maxBoostDb: 6 });
    const { volumes } = run(ctl, { [A]: -40 }, 6);
    expect(volumes[A]).toBeLessThanOrEqual(MAX_VOLUME);
  });

  it('never boosts silence', () => {
    const ctl = new DesktopController();
    const { last } = run(ctl, { [A]: -120 }, 3);
    expect(last.views[0].gainDb).toBe(0);
  });

  it('restores excluded users and users when disabled', () => {
    const ctl = new DesktopController();
    run(ctl, { [A]: -10, [B]: -10 }, 2);
    expect(ctl.controlled().sort()).toEqual([A, B]);
    ctl.setSettings({ excluded: [A] });
    const r = ctl.step(
      [
        { id: A, level: amp(-10), discordVolume: 100 },
        { id: B, level: amp(-10), discordVolume: 100 },
      ],
      100,
    );
    expect(r.restore).toEqual([A]);
    expect(ctl.controlled()).toEqual([B]);
    ctl.setSettings({ enabled: false });
    expect(ctl.releaseAll()).toEqual([B]);
  });

  it('does not touch locally muted users', () => {
    const ctl = new DesktopController();
    const r = ctl.step([{ id: A, level: amp(-10), discordVolume: 100, muted: true }], 100);
    expect(r.set).toEqual([]);
  });

  it('forgets users that left', () => {
    const ctl = new DesktopController();
    run(ctl, { [A]: -10, [B]: -10 }, 1);
    ctl.step([{ id: B, level: amp(-10), discordVolume: 100 }], 100);
    expect(ctl.controlled()).toEqual([B]);
  });
});

describe('noisy peak-like levels', () => {
  it('keeps the volume steady while speech level fluctuates', () => {
    const ctl = new DesktopController({ targetDb: -12 });
    let seed = 1;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const vols: number[] = [];
    let applied = 100;
    for (let t = 0; t < 200; t++) {
      // Speech peaks around -10 dB +-8 dB, with frequent dips to silence between syllables.
      const level = rand() < 0.25 ? 0 : amp(-10 + (rand() - 0.5) * 16);
      const r = ctl.step([{ id: A, level, discordVolume: 100 }], 100);
      for (const s of r.set) applied = s.volume;
      if (t >= 100) vols.push(volumeToDb(applied));
    }
    const spread = Math.max(...vols) - Math.min(...vols);
    expect(spread).toBeLessThan(4);
    // Energy average of uniform -18..-2 dB is about -7.8 dB, so the gain settles near -12 - (-7.8).
    const mean = vols.reduce((a, b) => a + b, 0) / vols.length;
    expect(mean).toBeGreaterThan(-6);
    expect(mean).toBeLessThan(-2.5);
  });
});

describe('settings sanitizing', () => {
  it('repairs bad saved values instead of crashing', () => {
    const s = sanitizeDesktopSettings({ targetDb: 'loud', maxCutDb: -5, maxBoostDb: 50, smoothing: 'warp', excluded: ['x', A, A], trims: { [A]: 99, bad: 3 } });
    expect(s.targetDb).toBe(DEFAULT_DESKTOP_SETTINGS.targetDb);
    expect(s.maxCutDb).toBe(0);
    expect(s.maxBoostDb).toBe(6);
    expect(s.smoothing).toBe('normal');
    expect(s.excluded).toEqual([A]);
    expect(s.trims).toEqual({ [A]: 6 });
    expect(() => new DesktopController(s)).not.toThrow();
  });
  it('handles garbage', () => {
    expect(sanitizeDesktopSettings(null)).toEqual(DEFAULT_DESKTOP_SETTINGS);
  });
});

describe('status, trims and voice activity', () => {
  const read = (id: string, db: number, extra: Partial<UserReading> = {}): UserReading => ({ id, level: amp(db), discordVolume: 100, ...extra });

  it('reports learning, then balancing, then limit', () => {
    const ctl = new DesktopController({ targetDb: -12, maxBoostDb: 6 });
    expect(ctl.step([read(A, -14)], 100).views[0].status).toBe('learning');
    let r = ctl.step([read(A, -14)], 100);
    for (let i = 0; i < 30; i++) r = ctl.step([read(A, -14)], 100);
    expect(r.views[0].status).toBe('balancing');
    for (let i = 0; i < 40; i++) r = ctl.step([read(B, -40)], 100);
    expect(r.views[0].status).toBe('limit');
  });

  it('reports muted, excluded and off', () => {
    const ctl = new DesktopController({ excluded: [B] });
    const r = ctl.step([read(A, -10, { muted: true }), read(B, -10)], 100);
    expect(r.views.map((v) => v.status)).toEqual(['muted', 'excluded']);
    ctl.setSettings({ enabled: false });
    expect(ctl.step([read(A, -10)], 100).views[0].status).toBe('off');
  });

  it('a personal trim shifts that person only', () => {
    const ctl = new DesktopController({ targetDb: -12, trims: { [A]: 4 } });
    const { volumes } = run(ctl, { [A]: -12, [B]: -12 }, 10);
    expect(volumeToDb(volumes[A]) - volumeToDb(volumes[B])).toBeCloseTo(4, 0);
  });

  it('ignores level while Discord says not speaking (after it has seen speech)', () => {
    const ctl = new DesktopController({ targetDb: -12 });
    for (let i = 0; i < 40; i++) ctl.step([read(A, -12, { discordSpeaking: true })], 100);
    const before = ctl.step([read(A, -12, { discordSpeaking: true })], 100).views[0].gainDb;
    let r = ctl.step([read(A, -2, { discordSpeaking: false })], 100);
    for (let i = 0; i < 40; i++) r = ctl.step([read(A, -2, { discordSpeaking: false })], 100);
    expect(r.views[0].gainDb).toBeCloseTo(before, 1);
  });

  it('does not trust a never-true speaking hint', () => {
    const ctl = new DesktopController({ targetDb: -12 });
    let r = ctl.step([read(A, -20, { discordSpeaking: false })], 100);
    for (let i = 0; i < 40; i++) r = ctl.step([read(A, -20, { discordSpeaking: false })], 100);
    expect(r.views[0].gainDb).toBeGreaterThan(3);
  });

  it('resetUser forgets one person only', () => {
    const ctl = new DesktopController({ targetDb: -12 });
    let r = ctl.step([read(A, -20), read(B, -20)], 100);
    for (let i = 0; i < 40; i++) r = ctl.step([read(A, -20), read(B, -20)], 100);
    ctl.resetUser(A);
    r = ctl.step([read(A, -120), read(B, -120)], 100);
    expect(r.views[0].gainDb).toBe(0);
    expect(r.views[1].gainDb).toBeGreaterThan(3);
  });
});

describe('per-person modes', () => {
  it('manual sets a fixed volume and silenced sets 0, auto balances again', () => {
    const ctl = new DesktopController({ targetDb: -20 });
    ctl.setSettings(modePatch(ctl.current, A, 'manual', 80));
    ctl.setSettings(modePatch(ctl.current, B, 'silenced'));
    let r = run(ctl, { [A]: -8, [B]: -24 }, 3);
    expect(r.volumes[A]).toBe(80);
    expect(r.volumes[B]).toBe(0);
    const va = r.last.views.find((v) => v.id === A)!;
    expect(va.status).toBe('manual');
    expect(va.manualVolume).toBe(80);
    expect(r.last.views.find((v) => v.id === B)!.status).toBe('silenced');

    ctl.setSettings(modePatch(ctl.current, A, 'auto'));
    ctl.setSettings(modePatch(ctl.current, B, 'auto'));
    r = run(ctl, { [A]: -8, [B]: -24 }, 10);
    expect(r.volumes[A]).toBeLessThan(80);
    expect(r.volumes[B]).toBeGreaterThan(0);
  });

  it('muting keeps the manual volume for when you unmute to Manual', () => {
    let s = sanitizeDesktopSettings({});
    s = { ...s, ...modePatch(s, A, 'manual', 140) };
    s = { ...s, ...modePatch(s, A, 'silenced') };
    expect(userMode(s, A)).toBe('silenced');
    s = { ...s, ...modePatch(s, A, 'manual') };
    expect(userMode(s, A)).toBe('manual');
    expect(s.manual[A]).toBe(140);
    s = { ...s, ...modePatch(s, A, 'auto') };
    expect(userMode(s, A)).toBe('auto');
    expect(s.manual[A]).toBeUndefined();
  });

  it('clamps manual volume to 0..MAX_VOLUME', () => {
    const s = sanitizeDesktopSettings({});
    expect(modePatch(s, A, 'manual', 999).manual![A]).toBe(MAX_VOLUME);
    expect(modePatch(s, A, 'manual', -5).manual![A]).toBe(0);
  });

  it('sanitize drops bad manual/silenced entries', () => {
    const s = sanitizeDesktopSettings({ manual: { [A]: 300, x: 50, [B]: 'loud' }, silenced: [B, 'nope'] });
    expect(s.manual).toEqual({ [A]: MAX_VOLUME });
    expect(s.silenced).toEqual([B]);
  });
});

describe('profiles', () => {
  it('applying a profile makes it active', () => {
    let s = sanitizeDesktopSettings({});
    s = { ...s, ...profilePatch(DEFAULT_PROFILES[0]) };
    expect(activeProfile(s)?.name).toBe(DEFAULT_PROFILES[0].name);
  });

  it('saves, replaces by name and deletes', () => {
    let s = sanitizeDesktopSettings({ targetDb: -16 });
    const n = s.profiles.length;
    s = { ...s, profiles: saveProfileAs(s, '  Late night ')! };
    expect(s.profiles).toHaveLength(n + 1);
    expect(activeProfile(s)?.name).toBe('Late night');
    s = { ...s, targetDb: -20 };
    s = { ...s, profiles: saveProfileAs(s, 'late NIGHT')! };
    expect(s.profiles).toHaveLength(n + 1);
    expect(s.profiles.find((p) => p.name === 'late NIGHT')?.targetDb).toBe(-20);
    s = { ...s, profiles: deleteProfileNamed(s, 'late NIGHT') };
    expect(s.profiles).toHaveLength(n);
  });

  it('refuses an empty name or a full list', () => {
    let s = sanitizeDesktopSettings({});
    expect(saveProfileAs(s, '   ')).toBeNull();
    while (s.profiles.length < MAX_PROFILES) s = { ...s, profiles: saveProfileAs(s, `p${s.profiles.length}`)! };
    expect(saveProfileAs(s, 'one more')).toBeNull();
  });

  it('sanitize caps profiles and drops invalid ones', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ name: `p${i}`, targetDb: -12, smoothing: 'normal', maxBoostDb: 6, maxCutDb: 12 }));
    expect(sanitizeDesktopSettings({ profiles: many }).profiles).toHaveLength(MAX_PROFILES);
    const fixed = sanitizeDesktopSettings({ profiles: [{ name: '  ', targetDb: 99 }, 'x', { targetDb: -3 }] }).profiles;
    expect(fixed).toHaveLength(1);
    expect(fixed[0].name).toBe('Profile');
    expect(fixed[0].targetDb).toBe(0);
  });
});
