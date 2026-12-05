// Access to Discord desktop internals through BdApi, as found by the probe
// (docs/betterdiscord-findings.md). Everything is optional-chained: if Discord
// renames something, SoundSync stops doing anything instead of throwing.

import type { UserReading } from './core';

interface VoiceConnection {
  context?: string;
  getStats(cb?: (stats: unknown) => void): unknown;
  setLocalVolume(userId: string, volume: number): void;
}

interface InboundEntry {
  type?: string;
  audioLevel?: number;
}

export class DiscordVoice {
  private media = BdApi.Webpack.getStore('MediaEngineStore');
  private users = BdApi.Webpack.getStore('UserStore');
  private channel = BdApi.Webpack.getStore('SelectedChannelStore');
  private speaking = BdApi.Webpack.getStore('SpeakingStore');

  /** True when every internal we rely on was found. */
  get available(): boolean {
    return !!this.media?.getMediaEngine && !!this.users?.getUser;
  }

  /** The main voice connection (not Go Live streams), or null outside a call. */
  connection(): VoiceConnection | null {
    const engine = this.media?.getMediaEngine?.();
    let found: VoiceConnection | null = null;
    try {
      engine?.eachConnection?.((c: VoiceConnection) => {
        if (!found && (c?.context ?? 'default') === 'default' && typeof c.getStats === 'function') found = c;
      });
    } catch {
      return null;
    }
    return found;
  }

  inCall(): boolean {
    return !!this.channel?.getVoiceChannelId?.();
  }

  /** Discord's own volume for a user (the slider value; 100 = unity). */
  discordVolume(userId: string): number {
    const v = this.media?.getLocalVolume?.(userId);
    return typeof v === 'number' && Number.isFinite(v) ? v : 100;
  }

  isLocalMuted(userId: string): boolean {
    return !!this.media?.isLocalMute?.(userId);
  }

  /** Discord's own voice activity, or undefined if the store isn't available. */
  isSpeaking(userId: string): boolean | undefined {
    const v = this.speaking?.isSpeaking?.(userId);
    return typeof v === 'boolean' ? v : undefined;
  }

  /**
   * Calls `fn` when Discord's media state changes (a slider moved, someone
   * joined, volumes were reapplied). Returns a function that unsubscribes.
   */
  onMediaChange(fn: () => void): () => void {
    const store = this.media;
    if (!store?.addChangeListener) return () => {};
    store.addChangeListener(fn);
    return () => store.removeChangeListener?.(fn);
  }

  name(userId: string): string {
    const u = this.users?.getUser?.(userId);
    return u?.globalName ?? u?.username ?? `User …${userId.slice(-4)}`;
  }

  /** One getStats() call, resolved via callback or promise, whichever the engine uses. */
  stats(conn: VoiceConnection, timeoutMs = 1000): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('getStats timed out')), timeoutMs);
      const done = (s: unknown) => {
        clearTimeout(timer);
        resolve(s);
      };
      try {
        const r = conn.getStats(done) as { then?: unknown } | undefined;
        if (r && typeof r.then === 'function') (r as Promise<unknown>).then(done, reject);
      } catch (e) {
        clearTimeout(timer);
        reject(e);
      }
    });
  }

  /** Per-user readings from a stats object: rtp.inbound[userId][] with type 'audio'. */
  readings(stats: unknown): UserReading[] {
    const inbound = (stats as { rtp?: { inbound?: Record<string, InboundEntry[]> } })?.rtp?.inbound;
    if (!inbound || typeof inbound !== 'object') return [];
    const out: UserReading[] = [];
    for (const [id, entries] of Object.entries(inbound)) {
      if (!/^\d{17,20}$/.test(id) || !Array.isArray(entries)) continue;
      const audio = entries.find((e) => e?.type === 'audio' && typeof e.audioLevel === 'number');
      if (!audio) continue;
      out.push({
        id,
        level: audio.audioLevel!,
        discordVolume: this.discordVolume(id),
        muted: this.isLocalMuted(id),
        discordSpeaking: this.isSpeaking(id),
      });
    }
    return out;
  }
}
