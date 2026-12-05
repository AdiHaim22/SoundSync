// Dev-only preview of the BetterDiscord dashboard with simulated participants.
// Build: npx esbuild tests/bd-preview.ts --bundle --outfile=dist/bd-preview.js
import { DEFAULT_DESKTOP_SETTINGS, type DesktopSettings, type UserView } from '../betterdiscord/src/core';
import { CSS, Dashboard, type DashboardHost } from '../betterdiscord/src/ui';

const style = document.createElement('style');
style.textContent = CSS;
document.head.append(style);

let settings: DesktopSettings = { ...DEFAULT_DESKTOP_SETTINGS };
const people = [
  { id: '1', name: 'Alex', base: -6 },
  { id: '2', name: 'Sam', base: -18 },
  { id: '3', name: 'Noa', base: -10 },
  { id: '4', name: 'Robin with a very long display name', base: -14 },
];
let views: UserView[] = [];
setInterval(() => {
  const t = performance.now() / 1000;
  views = people.map((p, i) => {
    const speaking = Math.sin(t * 0.7 + i * 1.7) > 0.2;
    const inDb = speaking ? p.base + Math.sin(t * 9 + i) * 4 : -120;
    const excluded = settings.excluded.includes(p.id);
    const control = settings.enabled && !excluded;
    const gainDb = Math.max(-settings.maxCutDb, Math.min(settings.maxBoostDb, settings.targetDb - p.base));
    return { id: p.id, measuredDb: inDb, inDb, gainDb, volume: control ? 100 : null, speaking, excluded };
  });
}, 100);

const host: DashboardHost = {
  settings: () => settings,
  update: (patch) => (settings = { ...settings, ...patch }),
  views: () => views,
  name: (id) => people.find((p) => p.id === id)?.name ?? id,
  inCall: () => true,
  resetLearning: () => {},
};
document.getElementById('page')!.append(new Dashboard(host, 'page').element);
document.getElementById('compact')!.append(new Dashboard(host, 'compact').element);
