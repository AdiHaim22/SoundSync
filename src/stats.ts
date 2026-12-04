// Periodically read getStats() and receiver sources to learn, per remote audio
// track: its current SSRC, whether CSRCs are present (server-side mixing hint),
// and the receiver-reported audio level.

import { log, shortId } from './log';
import { participantNames, peerConnections, ssrcToParticipant, tracks } from './state';

const POLL_MS = 2000;
let timer: number | undefined;

async function pollOnce(): Promise<void> {
  for (const [pcId, pc] of peerConnections) {
    if (pc.connectionState === 'closed') continue;
    let report: RTCStatsReport;
    try {
      report = await pc.getStats();
    } catch {
      continue;
    }
    report.forEach((s) => {
      if (s.type !== 'inbound-rtp' || s.kind !== 'audio') return;
      const info = s.trackIdentifier ? tracks.get(s.trackIdentifier) : undefined;
      if (!info) return;
      const ssrc = Number(s.ssrc);
      if (info.ssrc !== ssrc) {
        const prev = info.ssrc;
        info.ssrc = ssrc;
        const who = ssrcToParticipant.get(ssrc);
        log(
          `PC#${pcId} track ${shortId(info.track.id)} mid=${s.mid ?? info.mid} ` +
            (prev === undefined ? `has ssrc ${ssrc}` : `SSRC CHANGED ${prev} -> ${ssrc} (transceiver reused?)`) +
            (who ? ` user=${who}` : '') +
            (who && participantNames.has(who) ? ` (${participantNames.get(who)})` : ''),
        );
      }
    });
  }

  for (const info of tracks.values()) {
    try {
      info.csrcCount = info.receiver.getContributingSources().length;
      const sync = info.receiver.getSynchronizationSources();
      info.rtpAudioLevel = sync.length ? sync[0].audioLevel : undefined;
      if (info.csrcCount > 0) {
        log(`track ${shortId(info.track.id)} carries ${info.csrcCount} CSRC(s): looks like a server-mixed stream`);
      }
    } catch {
      /* ignore */
    }
  }
}

export function startStatsPolling(): void {
  if (timer === undefined) timer = window.setInterval(() => void pollOnce(), POLL_MS);
}
