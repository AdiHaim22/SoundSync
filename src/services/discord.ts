// Discord-specific participant mapping (passive).
//
// The Discord voice gateway (wss://*.discord.media) sends JSON "Speaking" events
// (op 5) that contain { user_id, ssrc }. Combined with getStats() (ssrc -> track)
// this maps each remote audio track to a Discord user id. We only read messages;
// nothing is modified or sent.

import { log, warn } from '../log';
import { ssrcToParticipant } from '../state';

const VOICE_HOST = /\.discord\.media$/i;

function onVoiceMessage(ev: MessageEvent): void {
  if (typeof ev.data !== 'string') return; // binary ops (e.g. E2EE/DAVE) are ignored
  let msg: { op?: number; d?: Record<string, unknown> };
  try {
    msg = JSON.parse(ev.data);
  } catch {
    return;
  }
  const d = msg.d ?? {};
  switch (msg.op) {
    case 5: {
      // Speaking
      const ssrc = Number(d.ssrc);
      const user = String(d.user_id ?? '');
      if (!user || !Number.isFinite(ssrc)) return;
      if (ssrcToParticipant.get(ssrc) !== user) {
        ssrcToParticipant.set(ssrc, user);
        log(`discord: ssrc ${ssrc} -> user ${user} (speaking=${String(d.speaking)})`);
      }
      break;
    }
    case 11:
      log('discord: clients connected', d.user_ids);
      break;
    case 13:
      log('discord: client disconnected', d.user_id);
      break;
    case 12:
      if (d.audio_ssrc !== undefined && d.user_id) {
        ssrcToParticipant.set(Number(d.audio_ssrc), String(d.user_id));
        log(`discord: (op12) ssrc ${String(d.audio_ssrc)} -> user ${String(d.user_id)}`);
      }
      break;
  }
}

export function installDiscordHooks(): void {
  const NativeWebSocket = window.WebSocket;
  if (!NativeWebSocket) return;

  class VBWebSocket extends NativeWebSocket {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols);
      try {
        const host = new URL(String(url)).hostname;
        if (VOICE_HOST.test(host)) {
          log(`discord: voice gateway socket opened (${host})`);
          this.addEventListener('message', onVoiceMessage);
        }
      } catch (e) {
        warn('discord WebSocket hook error', e);
      }
    }
  }
  Object.defineProperty(VBWebSocket, 'name', { value: 'WebSocket' });
  window.WebSocket = VBWebSocket;
}
