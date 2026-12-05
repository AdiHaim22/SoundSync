// Dev-only preview of the BetterDiscord dashboard with simulated participants.
// Build: npx esbuild tests/bd-preview.ts --bundle --outfile=dist/bd-preview.js
import { DesktopController, deleteProfileNamed, modePatch, profilePatch, saveProfileAs, type UserView } from '../betterdiscord/src/core';
import { CSS, Dashboard, type DashboardHost } from '../betterdiscord/src/ui';

const style = document.createElement('style');
style.textContent = CSS;
document.head.append(style);

const ctl = new DesktopController();
const people = [
  { id: '100000000000000001', name: 'Alex', base: -6 },
  { id: '100000000000000002', name: 'Sam', base: -24 },
  { id: '100000000000000003', name: 'Noa', base: -10 },
  { id: '100000000000000004', name: 'Robin with a very long display name', base: -14, muted: true },
];
let views: UserView[] = [];
let ui: Record<string, unknown> = {};
setInterval(() => {
  const t = performance.now() / 1000;
  const readings = people.map((p, i) => {
    const speaking = Math.sin(t * 0.7 + i * 1.7) > 0.1;
    const level = speaking ? Math.pow(10, (p.base + (Math.random() - 0.5) * 8) / 20) : 0;
    return { id: p.id, level, discordVolume: 100, muted: !!p.muted, discordSpeaking: speaking };
  });
  views = ctl.step(readings, 100).views;
}, 100);

const host: DashboardHost = {
  settings: () => ctl.current,
  update: (patch) => ctl.setSettings(patch),
  views: () => views,
  name: (id) => people.find((p) => p.id === id)?.name ?? id,
  inCall: () => true,
  resetLearning: () => ctl.resetLearning(),
  resetUser: (id) => ctl.resetUser(id),
  setTrim: (id, db) => {
    const trims = { ...ctl.current.trims };
    if (db) trims[id] = db;
    else delete trims[id];
    ctl.setSettings({ trims });
  },
  setAuto: (id, on) => {
    const set = new Set(ctl.current.excluded);
    if (on) set.delete(id);
    else set.add(id);
    ctl.setSettings({ excluded: [...set] });
  },
  setMode: (id, mode, vol) => ctl.setSettings(modePatch(ctl.current, id, mode, vol)),
  applyProfile: (p) => ctl.setSettings(profilePatch(p)),
  saveProfile: (name) => {
    const profiles = saveProfileAs(ctl.current, name);
    if (profiles) ctl.setSettings({ profiles });
    return !!profiles;
  },
  deleteProfile: (name) => ctl.setSettings({ profiles: deleteProfileNamed(ctl.current, name) }),
  loadUi: () => ui,
  saveUi: (d) => (ui = d),
  track: () => () => {},
};
document.getElementById('page')!.append(new Dashboard(host, 'page').element);
document.getElementById('compact')!.append(new Dashboard(host, 'compact').element);
