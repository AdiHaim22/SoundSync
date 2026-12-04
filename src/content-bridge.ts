// Isolated-world content script: the only part that can use chrome.* APIs.
// - Pushes settings from chrome.storage to the MAIN-world engine.
// - Relays popup requests (state, reset) to the engine and returns its reply.
// Only small control messages and level numbers cross this bridge, never audio.

import {
  DEFAULT_SETTINGS,
  FROM_BRIDGE,
  FROM_MAIN,
  sanitizeSettings,
  type BridgeToMain,
  type MainToBridge,
  type PopupRequest,
  type Settings,
} from './messages';

const REPLY_TIMEOUT_MS = 500;

function post(msg: BridgeToMain): void {
  window.postMessage(msg, location.origin);
}

async function pushSettings(): Promise<void> {
  const stored = (await chrome.storage.local.get(null)) as Partial<Settings>;
  post({ source: FROM_BRIDGE, type: 'settings', settings: sanitizeSettings(stored) });
}

// "Remember individual user settings" off: per-user settings last until Discord reloads.
async function forgetUsersIfNeeded(): Promise<void> {
  const { rememberUsers } = (await chrome.storage.local.get({ rememberUsers: DEFAULT_SETTINGS.rememberUsers })) as {
    rememberUsers: boolean;
  };
  if (rememberUsers === false && window === window.top) {
    const { users } = (await chrome.storage.local.get({ users: {} })) as { users: Record<string, { name?: string }> };
    const names: Record<string, { name: string }> = {};
    for (const [k, u] of Object.entries(users ?? {})) if (typeof u?.name === 'string') names[k] = { name: u.name };
    await chrome.storage.local.set({ users: names });
  }
}

// The MAIN script may load before or after us: push now, and again when it says hello.
void forgetUsersIfNeeded().then(pushSettings);
window.addEventListener('message', (ev: MessageEvent) => {
  if (ev.source !== window) return;
  const msg = ev.data as MainToBridge | undefined;
  if (msg?.source === FROM_MAIN && msg.type === 'hello') void pushSettings();
});

chrome.storage.onChanged.addListener((_changes, area) => {
  if (area === 'local') void pushSettings();
});

chrome.runtime.onMessage.addListener((req: PopupRequest, _sender, sendResponse) => {
  if (req?.type !== 'vb:getState' && req?.type !== 'vb:reset') return false;
  const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const onReply = (ev: MessageEvent) => {
    if (ev.source !== window) return;
    const msg = ev.data as MainToBridge | undefined;
    if (msg?.source !== FROM_MAIN || msg.type !== 'reply' || msg.id !== id) return;
    window.removeEventListener('message', onReply);
    clearTimeout(timer);
    sendResponse(msg.payload);
  };
  const timer = setTimeout(() => {
    window.removeEventListener('message', onReply);
    sendResponse(null);
  }, REPLY_TIMEOUT_MS);
  window.addEventListener('message', onReply);
  if (req.type === 'vb:getState') post({ source: FROM_BRIDGE, type: 'getState', id });
  else post({ source: FROM_BRIDGE, type: 'reset', id, key: req.key });
  return true; // async response
});
