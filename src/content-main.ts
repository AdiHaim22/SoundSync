// Entry point. Runs in the page's MAIN world at document_start, before the
// site's own scripts, so our wrappers are in place before any call starts.
//
// Phase 1 probe only: observes remote audio tracks, measures levels locally,
// and exposes manual gain experiments. No audio leaves the machine.

import { installDebugApi } from './debug-api';
import { log, warn } from './log';
import { installPeerConnectionHook } from './peer-hook';
import { installPlaybackHooks } from './playback-hooks';
import { installDiscordHooks } from './services/discord';

const FLAG = '__voiceBalanceInstalled';
const w = window as unknown as Record<string, unknown>;

if (!w[FLAG]) {
  w[FLAG] = true;
  try {
    installPeerConnectionHook();
    installPlaybackHooks();
    if (/(^|\.)discord\.com$/i.test(location.hostname)) installDiscordHooks();
    installDebugApi();
    if (window === window.top) log(`probe installed on ${location.host}. Type __vb.help() for commands.`);
  } catch (e) {
    warn('install failed', e);
  }
}
