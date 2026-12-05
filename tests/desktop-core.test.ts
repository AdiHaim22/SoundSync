import { describe, expect, it } from 'vitest';
import { DesktopController, MAX_VOLUME, dbToVolume, volumeToDb, type UserReading } from '../betterdiscord/src/core';

const A = '111111111111111111';
const B = '222222222222222222';
const amp = (db: number) => Math.pow(10, db / 20);

/** Simulates Discord: audioLevel = input level * applied volume (post-volume). */
function run(ctl: DesktopController, inputs: Record<string, number>, seconds: number, discordVolume = 100) {
  const volumes: Record<string, number> = {};
  let last = ctl.step([], 100);
  for (let t = 0; t < seconds * 10; t++) {
    const readings: UserReading[] = Object.entries(inputs).map(([id, db]) => ({
      id,
      level: Math.min(1, amp(db) * ((volumes[id] ?? discordVolume) / 100)),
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
    const { volumes } = run(ctl, { [A]: -8, [B]: -24 }, 6);
    const outA = -8 + volumeToDb(volumes[A]);
    const outB = -24 + volumeToDb(volumes[B]);
    expect(outA).toBeCloseTo(-20, 0);
    expect(outB).toBeCloseTo(-20, 0);
  });

  it('compensates for its own volume (no runaway with a post-volume level)', () => {
    const ctl = new DesktopController({ targetDb: -20 });
    const first = run(ctl, { [A]: -10 }, 6).volumes[A];
    const later = run(ctl, { [A]: -10 }, 6).volumes[A];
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
