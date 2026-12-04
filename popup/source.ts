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

async function ask(req: PopupRequest): Promise<Snapshot | null> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id === undefined) return null;
  try {
    return ((await chrome.tabs.sendMessage(tab.id, req)) as Snapshot | null) ?? null;
  } catch {
    return null; // no content script in this tab (not a supported site)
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
