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

// ---- Voice channel member list ----------------------------------------------
// Discord's channel sidebar renders each voice member as an element whose class
// contains "voiceUser", with an avatar (background-image or <img>) and the
// display name in a "username" element. Avatar URLs contain the user id in two
// forms: /avatars/<id>/<hash> and /guilds/<guild>/users/<id>/avatars/<hash>.
// Default avatars (/embed/avatars/N.png) carry no id; those are matched by
// correlating Discord's speaking indicator with who we hear (learnFromSpeaking).

const AVATAR_ID_RES = [/\/users\/(\d{5,})\/avatars\//, /\/avatars\/(\d{5,})\//];
const VOICE_LIST_TTL_MS = 2000;

export interface VoiceMember {
  name: string;
  userId: string | null;
  speaking: boolean;
}

let voiceListCache: { at: number; members: VoiceMember[] } = { at: 0, members: [] };
/** Names learned by correlating speaking indicators with audio, per session. */
const learnedNames = new Map<string, string>();
/**
 * Every name seen for a user id during this page session (memory only; gone on
 * reload). Lets names survive when the voice channel list is not on screen,
 * e.g. while browsing another server during the call.
 */
const sessionNames = new Map<string, string>();

function userIdFromUrl(url: string): string | null {
  for (const re of AVATAR_ID_RES) {
    const m = url.match(re);
    if (m) return m[1];
  }
  return null;
}

export function readVoiceMembers(): VoiceMember[] {
  const now = Date.now();
  if (now - voiceListCache.at < VOICE_LIST_TTL_MS) return voiceListCache.members;
  const members: VoiceMember[] = [];
  try {
    const seenNames = new Set<string>();
    for (const row of document.querySelectorAll('[class*="voiceUser"]')) {
      // One row per member: skip "voiceUsers" list containers and nested parts.
      if (!/voiceUser(?!s)/.test(String(row.className))) continue;
      const nameEl = row.querySelector('[class*="usernameFont"], [class*="username"]');
      const name = nameEl?.textContent?.trim();
      if (!name || name.length > 40 || seenNames.has(name)) continue;
      seenNames.add(name);
      let userId: string | null = null;
      for (const a of row.querySelectorAll('img, [style*="avatars"]')) {
        const url = (a instanceof HTMLImageElement ? a.src : '') || (a as HTMLElement).style?.backgroundImage || '';
        userId = userIdFromUrl(url);
        if (userId) break;
      }
      const speaking = !!row.querySelector('[class*="speaking" i]') || /speaking/i.test(String(row.className));
      members.push({ name, userId, speaking });
    }
  } catch {
    /* DOM changed: fall back to other sources */
  }
  voiceListCache = { at: now, members };
  for (const m of members) if (m.userId) sessionNames.set(m.userId, m.name);
  return members;
}

function nameFromAnyAvatar(userId: string): string | null {
  try {
    const hits = document.querySelectorAll(
      `img[src*="/avatars/${userId}/"], [style*="/avatars/${userId}/"], img[src*="/users/${userId}/avatars/"], [style*="/users/${userId}/avatars/"]`,
    );
    for (const h of hits) {
      const name = textNear(h);
      if (name) return name;
    }
  } catch {
    /* ignore */
  }
  return null;
}

export function discordDisplayName(userId: string): string | null {
  // The voice list is the freshest source (it also updates sessionNames).
  const fromList = readVoiceMembers().find((m) => m.userId === userId);
  if (fromList) return fromList.name;
  const learned = learnedNames.get(userId);
  if (learned) return learned;
  const cached = nameCache.get(userId);
  const now = Date.now();
  let name = cached && now - cached.at < NAME_TTL_MS ? cached.name : null;
  if (!cached || now - cached.at >= NAME_TTL_MS) {
    name = nameFromAnyAvatar(userId);
    nameCache.set(userId, { name, at: now });
  }
  if (name) {
    sessionNames.set(userId, name);
    return name;
  }
  // Not on screen right now: use the last name we saw this session.
  return sessionNames.get(userId) ?? null;
}

/**
 * Learn names of members without an id in their avatar: when exactly one
 * participant is speaking according to the audio and exactly one unmatched
 * voice member shows Discord's speaking indicator, they are the same person.
 */
export function learnFromSpeaking(speakingUserIds: string[]): void {
  if (speakingUserIds.length !== 1) return;
  const userId = speakingUserIds[0];
  if (!/^\d{5,}$/.test(userId) || learnedNames.has(userId)) return;
  const members = readVoiceMembers();
  if (members.some((m) => m.userId === userId)) return; // already known by avatar
  const candidates = members.filter((m) => m.speaking && m.userId === null);
  if (candidates.length !== 1) return;
  const taken = new Set(learnedNames.values());
  if (taken.has(candidates[0].name)) return;
  learnedNames.set(userId, candidates[0].name);
  log(`discord: learned name "${candidates[0].name}" for user ${userId} from the speaking indicator`);
}

// ---- DOM diagnostics ---------------------------------------------------------
// Collects how Discord renders the people in the voice channel, so we can design
// automatic name detection. Read-only; prints to the local console only.

function classChain(el: Element, levels: number): string {
  const out: string[] = [];
  let cur: Element | null = el;
  for (let i = 0; cur && i < levels; i++, cur = cur.parentElement) {
    const cls = typeof cur.className === 'string' ? cur.className : '';
    const short = cls
      .split(/\s+/)
      .filter(Boolean)
      .map((c) => c.replace(/_[a-z0-9]{4,}$/i, '').replace(/-[a-zA-Z0-9_]{5,}$/, ''))
      .slice(0, 3)
      .join('.');
    out.push(`${cur.tagName.toLowerCase()}${short ? '.' + short : ''}`);
  }
  return out.join(' < ');
}

function avatarUrlOf(el: Element): string {
  const src = el instanceof HTMLImageElement ? el.src : '';
  const bg = (el as HTMLElement).style?.backgroundImage ?? '';
  const url = src || bg;
  const m = url.match(/\/(avatars\/\d+|embed\/avatars\/\d+|guilds\/\d+\/users\/\d+\/avatars)/);
  return m ? m[1] : url ? '(other image)' : '';
}

export function discordDomProbe(): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  const seen = new Set<Element>();
  const add = (kind: string, el: Element) => {
    if (seen.has(el) || rows.length >= 60) return;
    seen.add(el);
    rows.push({
      kind,
      avatar: avatarUrlOf(el),
      ariaLabel: el.getAttribute('aria-label') ?? el.closest('[aria-label]')?.getAttribute('aria-label') ?? '',
      nearText: textNear(el) ?? '',
      speakingClass: !!el.closest('[class*="speaking" i], [class*="Speaking"]') || /speaking/i.test(String(el.className)),
      dataAttrs: [...el.attributes].filter((a) => a.name.startsWith('data-')).map((a) => `${a.name}=${a.value.slice(0, 30)}`).join(' '),
      path: classChain(el, 6),
    });
  };
  document
    .querySelectorAll('[class*="voiceUser" i], [class*="voiceUsers" i] [class*="content" i]')
    .forEach((el) => add('voiceUser', el));
  document
    .querySelectorAll('img[src*="/avatars/"], [style*="/avatars/"]')
    .forEach((el) => add('avatar', el));
  document.querySelectorAll('[class*="speaking" i]').forEach((el) => add('speaking', el));
  return rows;
}

// ---- Own user id ------------------------------------------------------------
// The client's voice IDENTIFY (op 0) carries our own user id. We only read it,
// to leave ourselves out when matching the member list to unidentified tracks.
let selfUserId: string | null = null;

function peekOutgoing(data: string): void {
  if (selfUserId || !data.includes('"op":0')) return;
  try {
    const msg = JSON.parse(data) as { op?: number; d?: { user_id?: unknown } };
    if (msg.op === 0 && msg.d?.user_id) {
      selfUserId = String(msg.d.user_id);
      log(`discord: own user id ${selfUserId}`);
    }
  } catch {
    /* not JSON */
  }
}

export function discordSelfUserId(): string | null {
  return selfUserId;
}

/**
 * Name for a track whose user is not known yet (Discord only tells us who owns a
 * track once that person speaks). By elimination: when exactly one track is
 * unidentified and exactly one channel member (other than us) is not matched to
 * any identified participant, they are the same person.
 */
export function nameByElimination(unidentifiedTracks: number, identifiedUserIds: string[]): string | null {
  if (unidentifiedTracks !== 1) return null;
  const known = new Set(identifiedUserIds);
  const knownNames = new Set(identifiedUserIds.map((id) => discordDisplayName(id)).filter(Boolean));
  const members = readVoiceMembers().filter((m) => {
    if (m.userId) return m.userId !== selfUserId && !known.has(m.userId);
    return !knownNames.has(m.name);
  });
  // Members without an id in their avatar might be us; only trust a single clear candidate.
  if (members.length !== 1) return null;
  if (members[0].userId === null && selfUserId === null) return null;
  return members[0].name;
}

export function installDiscordHooks(): void {
  const NativeWebSocket = window.WebSocket;
  if (!NativeWebSocket) return;

  class VBWebSocket extends NativeWebSocket {
    #voice = false;
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols);
      try {
        const host = new URL(String(url)).hostname;
        if (VOICE_HOST.test(host)) {
          this.#voice = true;
          log(`discord: voice gateway socket opened (${host})`);
          this.addEventListener('message', onVoiceMessage);
        }
      } catch (e) {
        warn('discord WebSocket hook error', e);
      }
    }
    override send(data: Parameters<WebSocket["send"]>[0]): void {
      if (this.#voice && typeof data === 'string') peekOutgoing(data);
      super.send(data);
    }
  }
  Object.defineProperty(VBWebSocket, 'name', { value: 'WebSocket' });
  window.WebSocket = VBWebSocket;
}
