// Wrap window.RTCPeerConnection so we see every connection the page creates,
// and every remote audio track it receives. The wrapper is a subclass, so
// `instanceof RTCPeerConnection` and all native behavior are preserved.

import { monitorTrack, unmonitorTrack } from './audio-monitor';
import { onTrackRemoved, startEngine } from './engine';
import { log, shortId, warn } from './log';
import { startStatsPolling } from './stats';
import { peerConnections, tracks, type RemoteTrackInfo } from './state';

let nextPcId = 1;

function describeConfig(config?: RTCConfiguration): Record<string, unknown> {
  if (!config) return {};
  // Never log iceServers in full: they contain TURN credentials.
  const { iceServers, ...rest } = config as RTCConfiguration & Record<string, unknown>;
  return { ...rest, iceServers: iceServers?.length ?? 0 };
}

function forgetTrack(trackId: string, reason: string): void {
  if (!tracks.has(trackId)) return;
  onTrackRemoved(trackId);
  tracks.delete(trackId);
  unmonitorTrack(trackId);
  log(`remote audio track ${shortId(trackId)} removed (${reason})`);
}

function onTrack(pcId: number, pc: RTCPeerConnection, ev: RTCTrackEvent): void {
  const { track, transceiver, receiver, streams } = ev;
  const mid = transceiver?.mid ?? null;
  const streamIds = streams.map((s) => s.id);
  log(
    `PC#${pcId} ontrack kind=${track.kind} track=${shortId(track.id)} mid=${mid} ` +
      `streams=[${streamIds.map(shortId).join(',')}] readyState=${track.readyState} muted=${track.muted}`,
  );
  if (track.kind !== 'audio') return;

  const existing = tracks.get(track.id);
  if (existing) {
    existing.mid = mid;
    existing.streamIds = streamIds;
    log(`  (track ${shortId(track.id)} re-announced, e.g. transceiver direction changed)`);
    return;
  }

  const info: RemoteTrackInfo = {
    track,
    pcId,
    pc,
    receiver,
    transceiver: transceiver ?? null,
    mid,
    streamIds,
    addedAt: Date.now(),
  };
  tracks.set(track.id, info);

  track.addEventListener('mute', () => log(`track ${shortId(track.id)} mute (no media flowing)`));
  track.addEventListener('unmute', () => log(`track ${shortId(track.id)} unmute (media flowing)`));
  track.addEventListener('ended', () => forgetTrack(track.id, 'track ended'));
  for (const s of streams) {
    s.addEventListener('removetrack', (e) => {
      // Discord removes a participant's track from its stream when they leave.
      if (e.track.id === track.id) forgetTrack(track.id, `removed from stream ${shortId(s.id)}`);
    });
  }

  try {
    monitorTrack(info);
  } catch (e) {
    warn(`failed to monitor track ${shortId(track.id)}`, e);
  }
}

function onCreated(pc: RTCPeerConnection, config?: RTCConfiguration): number {
  const id = nextPcId++;
  peerConnections.set(id, pc);
  log(`PC#${id} created`, describeConfig(config));
  pc.addEventListener('track', (ev) => onTrack(id, pc, ev as RTCTrackEvent));
  pc.addEventListener('connectionstatechange', () => log(`PC#${id} connectionState=${pc.connectionState}`));
  startStatsPolling();
  startEngine();
  return id;
}

function onClosed(id: number): void {
  peerConnections.delete(id);
  for (const [trackId, info] of tracks) {
    if (info.pcId === id) forgetTrack(trackId, `PC#${id} closed`);
  }
  log(`PC#${id} closed`);
}

export function installPeerConnectionHook(): void {
  const Native = window.RTCPeerConnection;
  if (!Native) {
    warn('RTCPeerConnection is not available in this frame');
    return;
  }

  class VBPeerConnection extends Native {
    #vbId: number;
    constructor(...args: unknown[]) {
      super(...(args as [RTCConfiguration?]));
      this.#vbId = onCreated(this, args[0] as RTCConfiguration | undefined);
    }
    override close(): void {
      super.close();
      onClosed(this.#vbId);
    }
  }
  Object.defineProperty(VBPeerConnection, 'name', { value: 'RTCPeerConnection' });

  window.RTCPeerConnection = VBPeerConnection;
  const w = window as unknown as Record<string, unknown>;
  if ('webkitRTCPeerConnection' in w) w.webkitRTCPeerConnection = VBPeerConnection;
}
