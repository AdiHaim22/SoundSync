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

// Human-readable names for participant ids, set manually from the console.
// Stored in the site's localStorage (only names, never audio). We grab the
// localStorage reference at document_start because some sites (Discord)
// remove window.localStorage later.
const NAMES_KEY = 'voicebalance.participantNames';
let storage: Storage | null = null;
try {
  storage = window.localStorage;
} catch {
  storage = null;
}

export const participantNames = new Map<string, string>();
try {
  const raw = storage?.getItem(NAMES_KEY);
  if (raw) for (const [k, v] of Object.entries(JSON.parse(raw) as Record<string, string>)) participantNames.set(k, v);
} catch {
  /* ignore corrupt or unavailable storage */
}

export function setParticipantName(participantId: string, name: string | null): void {
  if (name) participantNames.set(participantId, name);
  else participantNames.delete(participantId);
  try {
    storage?.setItem(NAMES_KEY, JSON.stringify(Object.fromEntries(participantNames)));
  } catch {
    /* names just won't survive a reload */
  }
}

export function displayNameFor(info: RemoteTrackInfo): string | undefined {
  const id = participantFor(info);
  return id ? participantNames.get(id) : undefined;
}

export function findTrack(idOrPrefix: string): RemoteTrackInfo | undefined {
  const exact = tracks.get(idOrPrefix);
  if (exact) return exact;
  const all = [...tracks.values()];
  // A participant name or id (prefer the most recently added track for that person).
  const byPerson = all.filter((t) => {
    const pid = participantFor(t);
    return pid !== undefined && (pid === idOrPrefix || participantNames.get(pid) === idOrPrefix);
  });
  if (byPerson.length) return byPerson[byPerson.length - 1];
  const needle = idOrPrefix.replace(/[{}]/g, '');
  const matches = all.filter((t) => t.track.id.replace(/[{}]/g, '').startsWith(needle));
  return matches.length === 1 ? matches[0] : undefined;
}
