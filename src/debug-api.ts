// Console API for debugging: window.__vb
// Track arguments accept the 8-char short id printed in the logs, a user id, or a saved name.

import { monitors } from './audio-monitor';
import { participantKey, setLevelLogging, snapshot } from './engine';
import { log, shortId, table, warn } from './log';
import { discordDisplayName, discordDomProbe, readVoiceMembers } from './services/discord';
import {
  displayNameFor,
  elementsByTrackId,
  findTrack,
  participantFor,
  participantNames,
  peerConnections,
  setParticipantName,
  tracks,
} from './state';

function resolve(id: string) {
  const info = findTrack(id);
  if (!info) warn(`no unique remote audio track matches "${id}". Run __vb.tracks()`);
  return info;
}

const api = {
  help() {
    log(`commands:
  __vb.state()                what the popup sees: participants, gains, settings
  __vb.tracks()               low-level table of remote audio tracks
  __vb.levels(true|false)     turn the 1-second level log on/off
  __vb.name('<id>', 'Name')   label a participant (track id, user id or name); saved for next time
  __vb.name('<id>', null)     remove a label
  __vb.names()                list saved labels
  __vb.voiceMembers()         names detected automatically from the voice channel list
  __vb.domProbe()             diagnostics: how Discord shows the voice channel members
  __vb.pcs()                  list peer connections
Settings (on/off, target, exclusions) live in the extension popup.`);
  },
  state() {
    const s = snapshot();
    log(`enabled=${s.enabled} target=${s.targetDb} dBFS audio=${s.audioState} settingsLoaded=${s.settingsLoaded}`);
    table(
      s.participants.map((p) => ({
        name: p.name,
        speechDb: p.speechDb === null ? null : Number(p.speechDb.toFixed(1)),
        gainDb: Number(p.gainDb.toFixed(1)),
        speaking: p.speaking,
        controlled: p.controlled,
        excluded: p.excluded,
        pageMuted: p.pageMuted,
      })),
    );
  },
  tracks() {
    table(
      [...tracks.values()].map((t) => ({
        name: displayNameFor(t),
        id: shortId(t.track.id),
        key: participantKey(t),
        pc: t.pcId,
        mid: t.mid,
        ssrc: t.ssrc,
        state: t.track.readyState,
        muted: t.track.muted,
        csrcs: t.csrcCount,
        pageElements: elementsByTrackId.get(t.track.id)?.size ?? 0,
        routed: monitors.get(t.track.id)?.routed ?? false,
      })),
    );
  },
  levels(on = true) {
    setLevelLogging(on);
  },
  pcs() {
    table(
      [...peerConnections.entries()].map(([id, pc]) => ({
        id,
        connectionState: pc.connectionState,
        signalingState: pc.signalingState,
        transceivers: pc.getTransceivers().length,
        audioReceivers: pc.getReceivers().filter((r) => r.track?.kind === 'audio').length,
      })),
    );
  },
  name(id: string, name: string | null) {
    const pid = /^\d{5,}$/.test(id)
      ? id
      : (() => {
          const info = resolve(id);
          return info ? participantFor(info) : undefined;
        })();
    if (!pid) {
      warn(`cannot find a participant id for "${id}" yet (the person may need to speak once first)`);
      return;
    }
    setParticipantName(pid, name);
    log(name ? `user ${pid} is now labelled "${name}"` : `label removed for user ${pid}`);
  },
  names() {
    table([...participantNames.entries()].map(([user, name]) => ({ user, name })));
  },
  /** Names detected automatically from Discord's voice channel list. */
  voiceMembers() {
    const members = readVoiceMembers();
    table(members);
    table(
      [...tracks.values()].map((t) => {
        const pid = participantFor(t);
        return { user: pid, label: displayNameFor(t), detected: pid ? discordDisplayName(pid) : null };
      }),
    );
    return members;
  },
  /** Diagnostics for automatic name detection: how Discord renders the voice channel. */
  domProbe() {
    const speakingNow = snapshot()
      .participants.filter((p) => p.speaking)
      .map((p) => `${p.name} (${p.key})`);
    log(`speaking now according to the audio: ${speakingNow.join(', ') || 'nobody'}`);
    const rows = discordDomProbe();
    log(`found ${rows.length} candidate element(s) in the page`);
    table(rows);
    return rows;
  },
};

export function installDebugApi(): void {
  (window as unknown as { __vb: typeof api }).__vb = api;
}
