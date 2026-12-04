// Console API for manual Phase 1 experiments: window.__vb
// Track arguments accept the 8-char short id printed in the logs.

import { labelFor, monitors, setLevelLogging } from './audio-monitor';
import { log, shortId, table, warn } from './log';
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
import { applyGain, restore, setElementVolume } from './volume-controller';

function resolve(id: string) {
  const info = findTrack(id);
  if (!info) warn(`no unique remote audio track matches "${id}". Run __vb.tracks()`);
  return info;
}

const api = {
  help() {
    log(`commands:
  __vb.tracks()               table of remote audio tracks (id, mid, ssrc, user, level, playback)
  __vb.levels(true|false)     turn the 1-second level log on/off
  __vb.gain('<id>', dB)       Method A: play track through our GainNode at dB (e.g. -12, +6)
  __vb.volume('<id>', 0..1)   Method B: set the page's own <audio> element volume
  __vb.restore('<id>')        undo gain/volume experiments for a track
  __vb.pcs()                  list peer connections
  __vb.name('<id>', 'Name')   label a participant (track id or user id); saved for next time
  __vb.name('<id>', null)     remove a label
  __vb.names()                list saved labels
Anywhere '<id>' is accepted you can also pass a saved name.`);
  },
  name(id: string, name: string | null) {
    const pid = /^\d{5,}$/.test(id) ? id : (() => {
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
  tracks() {
    table(
      [...tracks.values()].map((t) => {
        const m = monitors.get(t.track.id);
        const els = elementsByTrackId.get(t.track.id);
        return {
          name: displayNameFor(t),
          id: shortId(t.track.id),
          pc: t.pcId,
          mid: t.mid,
          ssrc: t.ssrc,
          user: participantFor(t),
          state: t.track.readyState,
          muted: t.track.muted,
          rmsDb: m ? Number(m.rmsDb.toFixed(1)) : undefined,
          rtpLevel: t.rtpAudioLevel,
          csrcs: t.csrcCount,
          pageElements: els?.size ?? 0,
          routedThroughGain: m?.routed ?? false,
        };
      }),
    );
  },
  levels(on = true) {
    setLevelLogging(on);
  },
  gain(id: string, db: number) {
    const info = resolve(id);
    if (info) applyGain(info, db);
  },
  volume(id: string, v: number) {
    const info = resolve(id);
    if (info) setElementVolume(info, v);
  },
  restore(id: string) {
    const info = resolve(id);
    if (info) restore(info);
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
  label(id: string) {
    const info = resolve(id);
    return info ? labelFor(info) : undefined;
  },
};

export function installDebugApi(): void {
  (window as unknown as { __vb: typeof api }).__vb = api;
}
