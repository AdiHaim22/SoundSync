// Entry point. Runs in the page's MAIN world at document_start, before the
// site's own scripts, so our wrappers are in place before any call starts.
//
// Observes remote audio tracks, measures each participant locally, and
// normalizes their loudness. No audio leaves the machine; nothing is recorded.
// Settings arrive from the isolated-world bridge (content-bridge.ts).

import { installDebugApi } from './debug-api';
import { applySettings, resetLearning, snapshot } from './engine';
import { log, warn } from './log';
import { FROM_BRIDGE, FROM_MAIN, sanitizeSettings, type BridgeToMain, type MainToBridge } from './messages';
import { installPeerConnectionHook } from './peer-hook';
import { installPlaybackHooks } from './playback-hooks';
import { installDiscordHooks } from './services/discord';

const FLAG = '__voiceBalanceInstalled';
const w = window as unknown as Record<string, unknown>;

function post(msg: MainToBridge): void {
  window.postMessage(msg, location.origin);
}

function onBridgeMessage(ev: MessageEvent): void {
  if (ev.source !== window) return;
  const msg = ev.data as BridgeToMain | undefined;
  if (!msg || msg.source !== FROM_BRIDGE) return;
  switch (msg.type) {
    case 'settings':
      applySettings(sanitizeSettings(msg.settings));
      break;
    case 'getState':
      post({ source: FROM_MAIN, type: 'reply', id: msg.id, payload: snapshot() });
      break;
    case 'reset':
      resetLearning(msg.key);
      post({ source: FROM_MAIN, type: 'reply', id: msg.id, payload: snapshot() });
      break;
  }
}

if (!w[FLAG]) {
  w[FLAG] = true;
  try {
    installPeerConnectionHook();
    installPlaybackHooks();
    if (/(^|\.)discord\.com$/i.test(location.hostname)) installDiscordHooks();
    installDebugApi();
    if (window === window.top) {
      window.addEventListener('message', onBridgeMessage);
      post({ source: FROM_MAIN, type: 'hello' });
      log(`installed on ${location.host}. Type __vb.help() for commands.`);
    }
  } catch (e) {
    warn('install failed', e);
  }
}
