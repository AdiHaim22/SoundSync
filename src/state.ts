// Shared in-memory state for the Phase 1 probe. Nothing here is persisted.

export interface RemoteTrackInfo {
  track: MediaStreamTrack;
  pcId: number;
  pc: RTCPeerConnection;
  receiver: RTCRtpReceiver;
  transceiver: RTCRtpTransceiver | null;
  mid: string | null;
  streamIds: string[];
  addedAt: number;
  /** Last SSRC seen for this track in getStats(); may change if the transceiver is reused. */
  ssrc?: number;
  /** Number of contributing sources (CSRCs) seen on the receiver; >0 hints at server-side mixing. */
  csrcCount?: number;
  /** Receiver-reported audio level (0..1) from getSynchronizationSources(). */
  rtpAudioLevel?: number;
}

/** Remote audio tracks keyed by MediaStreamTrack.id. */
export const tracks = new Map<string, RemoteTrackInfo>();

/** Live peer connections keyed by our own sequential id. */
export const peerConnections = new Map<number, RTCPeerConnection>();

/** Media elements the page uses to play each remote track (filled by playback hooks). */
export const elementsByTrackId = new Map<string, Set<HTMLMediaElement>>();

/** Elements and audio contexts created by us, so the hooks can ignore them. */
export const ownElements = new WeakSet<HTMLMediaElement>();
export const ownContexts = new WeakSet<BaseAudioContext>();

/** Service-specific SSRC -> participant id mapping (e.g. Discord voice gateway). */
export const ssrcToParticipant = new Map<number, string>();

export function participantFor(info: RemoteTrackInfo): string | undefined {
  return info.ssrc !== undefined ? ssrcToParticipant.get(info.ssrc) : undefined;
}

// Early console labels (__vb.name) were replaced by names from the service and
// custom names set in the popup. Remove any labels left in the site's storage.
try {
  window.localStorage?.removeItem('voicebalance.participantNames');
} catch {
  /* storage unavailable */
}

export function findTrack(idOrPrefix: string): RemoteTrackInfo | undefined {
  const exact = tracks.get(idOrPrefix);
  if (exact) return exact;
  const all = [...tracks.values()];
  // A participant id (prefer the most recently added track for that person).
  const byPerson = all.filter((t) => participantFor(t) === idOrPrefix);
  if (byPerson.length) return byPerson[byPerson.length - 1];
  const needle = idOrPrefix.replace(/[{}]/g, '');
  const matches = all.filter((t) => t.track.id.replace(/[{}]/g, '').startsWith(needle));
  return matches.length === 1 ? matches[0] : undefined;
}
