// Console API for debugging: window.__vb
// Track arguments accept the 8-char short id printed in the logs, or a user id.
// Names: shown automatically from the service; rename people in the popup.

import { monitors } from './audio-monitor';
import { participantKey, setLevelLogging, snapshot } from './engine';
import { log, shortId, table } from './log';
import { discordDisplayName, discordDomProbe, readVoiceMembers } from './services/discord';
import {
  elementsByTrackId,
  participantFor,
  peerConnections,
  tracks,
} from './state';


const api = {
  help() {
    log(`commands:
  __vb.state()                what the popup sees: participants, gains, settings
  __vb.tracks()               low-level table of remote audio tracks
  __vb.levels(true|false)     turn the 1-second level log on/off
  __vb.nameOf('<user id>')    the name shown for a user id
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
        name: participantFor(t) ? discordDisplayName(participantFor(t)!) : null,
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
  /** The name the extension would show for a Discord user id. */
  nameOf(userId: string) {
    return discordDisplayName(String(userId));
  },
  /** Names detected automatically from Discord's voice channel list. */
  voiceMembers() {
    const members = readVoiceMembers();
    table(members);
    table(
      [...tracks.values()].map((t) => {
        const pid = participantFor(t);
        return { user: pid, detected: pid ? discordDisplayName(pid) : null };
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
