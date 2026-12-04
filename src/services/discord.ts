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

// Best-effort display names from the DOM: Discord shows avatars whose URL contains
// the user id (cdn.discordapp.com/avatars/<id>/...). We look for that avatar and
// read a short text label next to it. Users with a default avatar have no id in
// the URL, so callers must fall back to manual labels or the id.
const nameCache = new Map<string, { name: string | null; at: number }>();
const NAME_TTL_MS = 10_000;

function textNear(start: Element): string | null {
  let el: Element | null = start;
  for (let depth = 0; el && depth < 6; depth++, el = el.parentElement) {
    const labelled = el.getAttribute('aria-label');
    if (labelled && labelled.length <= 40 && !/avatar/i.test(labelled)) return labelled.trim();
    const candidates = el.querySelectorAll('[class*="username"], [class*="name"]');
    for (const c of candidates) {
      const t = c.textContent?.trim();
      if (t && t.length > 0 && t.length <= 40) return t;
    }
  }
  return null;
}

export function discordDisplayName(userId: string): string | null {
  const cached = nameCache.get(userId);
  const now = Date.now();
  if (cached && now - cached.at < NAME_TTL_MS) return cached.name;
  let name: string | null = null;
  try {
    const needle = `/avatars/${userId}/`;
    const hits = document.querySelectorAll(`img[src*="${needle}"], [style*="${needle}"]`);
    for (const h of hits) {
      name = textNear(h);
      if (name) break;
    }
  } catch {
    name = null;
  }
  nameCache.set(userId, { name, at: now });
  return name;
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
