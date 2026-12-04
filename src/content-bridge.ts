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
  const stored = (await chrome.storage.local.get(DEFAULT_SETTINGS)) as Partial<Settings>;
  post({ source: FROM_BRIDGE, type: 'settings', settings: sanitizeSettings(stored) });
}

// The MAIN script may load before or after us: push now, and again when it says hello.
void pushSettings();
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
  post({ source: FROM_BRIDGE, type: req.type === 'vb:getState' ? 'getState' : 'reset', id });
  return true; // async response
});
