// Where the popup gets its data and keeps its settings.
// - Real: the Discord tab's engine (via the content bridge) + chrome.storage.local.
// - Simulated: popup/sim.ts + an in-memory settings store (never touches real settings).

import { sanitizeSettings, type PopupRequest, type Settings, type Snapshot } from '../src/messages';

export interface DataSource {
  readonly simulated: boolean;
  poll(): Promise<Snapshot | null>;
  /** Forget learned gain for one user, or everyone. */
  reset(key?: string): Promise<void>;
  /** Called after every settings change (the real engine listens to storage instead). */
  setSettings(s: Settings): void;
  dispose(): void;
}

export interface SettingsStore {
  load(): Promise<Settings>;
  save(s: Settings): Promise<void>;
}

export const chromeStore: SettingsStore = {
  async load() {
    const raw = (await chrome.storage.local.get(null)) as Partial<Settings> & { excluded?: unknown };
    const s = sanitizeSettings(raw);
    if ('excluded' in raw) {
      // One-time migration from the old exclusion list into per-user settings.
      await chrome.storage.local.set(s);
      await chrome.storage.local.remove('excluded');
    }
    return s;
  },
  async save(s) {
    await chrome.storage.local.set(s);
  },
};

export function memoryStore(initial: Settings): SettingsStore {
  let s = structuredClone(initial);
  return {
    load: async () => structuredClone(s),
    save: async (next) => {
      s = structuredClone(next);
    },
  };
}

// The popup, the side panel and the pop-out window all talk to the Discord tab.
// Prefer the tab the user is looking at; otherwise the Discord tab that is
// playing audio, else the one used most recently. Re-resolved once a second.
const SERVICE_URLS = ['https://discord.com/*', 'https://*.discord.com/*'];
const RESOLVE_MS = 1000;
let targetTab: number | undefined;
let resolvedAt = 0;

async function resolveTarget(): Promise<number | undefined> {
  const now = Date.now();
  if (targetTab !== undefined && now - resolvedAt < RESOLVE_MS) return targetTab;
  resolvedAt = now;
  const [current] = await chrome.tabs.query({ active: true, currentWindow: true });
  const tabs = await chrome.tabs.query({ url: SERVICE_URLS });
  if (current?.id !== undefined && tabs.some((t) => t.id === current.id)) {
    targetTab = current.id;
  } else if (tabs.length) {
    const score = (t: chrome.tabs.Tab) =>
      (t.audible ? 4e15 : 0) + (t.active ? 2e15 : 0) + ((t as { lastAccessed?: number }).lastAccessed ?? 0);
    targetTab = tabs.sort((a, b) => score(b) - score(a))[0].id;
  } else {
    targetTab = undefined;
  }
  return targetTab;
}

async function ask(req: PopupRequest): Promise<Snapshot | null> {
  const id = await resolveTarget();
  if (id === undefined) return null;
  try {
    return ((await chrome.tabs.sendMessage(id, req)) as Snapshot | null) ?? null;
  } catch {
    resolvedAt = 0; // tab closed or reloading: look again next time
    return null;
  }
}

export const chromeSource: DataSource = {
  simulated: false,
  poll: () => ask({ type: 'vb:getState' }),
  reset: async (key) => {
    await ask({ type: 'vb:reset', key });
  },
  setSettings: () => {},
  dispose: () => {},
};
