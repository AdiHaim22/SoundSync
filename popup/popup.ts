// Popup: settings live in chrome.storage.local (the content bridge forwards them
// to the page). Live state is polled from the active tab while the popup is open.

import { DEFAULT_SETTINGS, sanitizeSettings, type ParticipantSnapshot, type PopupRequest, type Settings, type Snapshot } from '../src/messages';

const POLL_MS = 150;
const METER_FLOOR_DB = -70;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const enabledEl = $<HTMLInputElement>('enabled');
const targetEl = $<HTMLInputElement>('target');
const targetValueEl = $<HTMLOutputElement>('targetValue');
const statusEl = $<HTMLParagraphElement>('status');
const listEl = $<HTMLUListElement>('participants');
const emptyEl = $<HTMLParagraphElement>('empty');
const resetEl = $<HTMLButtonElement>('reset');
const rowTpl = $<HTMLTemplateElement>('rowTpl');

let settings: Settings = { ...DEFAULT_SETTINGS };
const rows = new Map<string, HTMLLIElement>();

async function loadSettings(): Promise<void> {
  settings = sanitizeSettings((await chrome.storage.local.get(DEFAULT_SETTINGS)) as Partial<Settings>);
  enabledEl.checked = settings.enabled;
  targetEl.value = String(settings.targetDb);
  targetValueEl.textContent = `${settings.targetDb} dB`;
}

async function saveSettings(patch: Partial<Settings>): Promise<void> {
  settings = sanitizeSettings({ ...settings, ...patch });
  await chrome.storage.local.set(settings);
}

async function ask(req: PopupRequest): Promise<Snapshot | null> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id === undefined) return null;
  try {
    return ((await chrome.tabs.sendMessage(tab.id, req)) as Snapshot | null) ?? null;
  } catch {
    return null; // no content script in this tab (not a supported site)
  }
}

const pct = (db: number) =>
  `${Math.max(0, Math.min(100, ((db - METER_FLOOR_DB) / -METER_FLOOR_DB) * 100)).toFixed(1)}%`;

const fmtGain = (db: number) => `${db >= 0 ? '+' : '−'}${Math.abs(db).toFixed(1)} dB`;

function renderRow(p: ParticipantSnapshot): HTMLLIElement {
  let li = rows.get(p.key);
  if (!li) {
    li = (rowTpl.content.firstElementChild as HTMLLIElement).cloneNode(true) as HTMLLIElement;
    const include = li.querySelector<HTMLInputElement>('.include')!;
    include.addEventListener('change', () => {
      const excluded = new Set(settings.excluded);
      if (include.checked) excluded.delete(p.key);
      else excluded.add(p.key);
      void saveSettings({ excluded: [...excluded] });
    });
    rows.set(p.key, li);
  }
  li.querySelector('.name')!.textContent = p.name;
  (li.querySelector('.name') as HTMLElement).title = p.key;
  li.classList.toggle('is-speaking', p.speaking);
  li.classList.toggle('excluded', p.excluded);
  const include = li.querySelector<HTMLInputElement>('.include')!;
  if (document.activeElement !== include) include.checked = !p.excluded;

  let gainText: string;
  if (p.pageMuted) gainText = 'muted';
  else if (p.excluded || !p.controlled) gainText = 'off';
  else if (p.speechDb === null) gainText = 'listening…';
  else gainText = fmtGain(p.gainDb);
  li.querySelector('.gain')!.textContent = gainText;

  (li.querySelector('.meter.in span') as HTMLElement).style.width = pct(p.inDb);
  (li.querySelector('.meter.out span') as HTMLElement).style.width = pct(p.outDb);
  return li;
}

function render(s: Snapshot | null): void {
  if (!s) {
    statusEl.textContent = 'Open Discord in this tab and join a voice channel.';
    statusEl.className = 'status';
    listEl.replaceChildren();
    rows.clear();
    emptyEl.hidden = true;
    return;
  }

  const n = s.participants.length;
  if (s.audioState === 'suspended') {
    statusEl.textContent = 'Audio is paused by the browser. Click anywhere in the Discord tab.';
    statusEl.className = 'status warn';
  } else if (!s.enabled) {
    statusEl.textContent = 'Off: Discord plays everyone as usual.';
    statusEl.className = 'status';
  } else if (n === 0) {
    statusEl.textContent = 'Ready. Waiting for a voice call…';
    statusEl.className = 'status';
  } else {
    const active = s.participants.filter((p) => p.controlled).length;
    statusEl.textContent = `Balancing ${active} of ${n} participant${n === 1 ? '' : 's'}`;
    statusEl.className = 'status ok';
  }

  const keep = new Set(s.participants.map((p) => p.key));
  for (const [key, li] of rows) {
    if (!keep.has(key)) {
      li.remove();
      rows.delete(key);
    }
  }
  const ordered = s.participants.map(renderRow);
  ordered.forEach((li, i) => {
    if (listEl.children[i] !== li) listEl.insertBefore(li, listEl.children[i] ?? null);
  });
  emptyEl.hidden = n > 0;
}

async function poll(): Promise<void> {
  render(await ask({ type: 'vb:getState' }));
  setTimeout(() => void poll(), POLL_MS);
}

enabledEl.addEventListener('change', () => void saveSettings({ enabled: enabledEl.checked }));
targetEl.addEventListener('input', () => {
  targetValueEl.textContent = `${targetEl.value} dB`;
  void saveSettings({ targetDb: Number(targetEl.value) });
});
resetEl.addEventListener('click', async () => {
  await saveSettings({ targetDb: DEFAULT_SETTINGS.targetDb, excluded: [] });
  await loadSettings();
  render(await ask({ type: 'vb:reset' }));
});

void loadSettings().then(poll);
