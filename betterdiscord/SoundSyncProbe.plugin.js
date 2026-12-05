/**
 * @name SoundSyncProbe
 * @author AdiHaim22
 * @description Feasibility probe for SoundSync on the Discord desktop app. Logs voice internals to the console. Changes nothing unless you run a test command, and restores volumes when stopped.
 * @version 0.0.1
 * @source https://github.com/AdiHaim22/SoundSync
 */
'use strict';

// Questions this probe answers (run the commands in DevTools, Ctrl+Shift+I):
//  1. Which media engine does the desktop app use, and what does a voice connection expose?
//  2. Can we read a separate audio level per remote user (getStats or similar)?
//  3. Can we set a per-user volume from code, and does it apply instantly?
//  4. Is it fast enough to drive a normalizer (stats latency, update rate)?
// Nothing is sent anywhere. Audio is never touched, only Discord's own volume value.

const NAME = 'SoundSyncProbe';
const SNOWFLAKE = /^\d{17,20}$/;

function db(x) {
  return x > 0 ? (20 * Math.log10(x)).toFixed(1) : '-inf';
}

function methodNames(obj) {
  const names = new Set();
  for (let o = obj; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
    for (const k of Object.getOwnPropertyNames(o)) {
      if (k === 'constructor') continue;
      try {
        if (typeof obj[k] === 'function') names.add(k);
      } catch {}
    }
  }
  return [...names].sort();
}

// Walk a stats object and collect every node that carries an audio level.
function findLevels(root, maxDepth = 8) {
  const out = [];
  const seen = new WeakSet();
  (function walk(node, path, userHint, depth) {
    if (!node || typeof node !== 'object' || depth > maxDepth || seen.has(node)) return;
    seen.add(node);
    const keys = node instanceof Map ? [...node.keys()] : Object.keys(node);
    const get = (k) => (node instanceof Map ? node.get(k) : node[k]);
    const hasLevel = ['audioLevel', 'totalAudioEnergy', 'audioEnergy', 'level', 'volume'].some(
      (k) => typeof get(k) === 'number',
    );
    if (hasLevel) {
      out.push({
        path,
        user: userHint ?? get('userId') ?? get('user_id') ?? null,
        ssrc: get('ssrc') ?? null,
        type: get('type') ?? get('kind') ?? get('mediaType') ?? null,
        audioLevel: get('audioLevel'),
        totalAudioEnergy: get('totalAudioEnergy'),
        totalSamplesDuration: get('totalSamplesDuration'),
        other: keys.filter((k) => /level|energy|volume/i.test(k) && !['audioLevel', 'totalAudioEnergy'].includes(k)),
      });
    }
    for (const k of keys) {
      const hint = SNOWFLAKE.test(String(k)) ? String(k) : userHint;
      walk(get(k), path ? `${path}.${k}` : String(k), hint, depth + 1);
    }
  })(root, '', null, 0);
  return out;
}

function callStats(conn, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('getStats timed out')), timeoutMs);
    try {
      const r = conn.getStats((s) => {
        clearTimeout(timer);
        resolve(s);
      });
      if (r && typeof r.then === 'function') {
        r.then((s) => {
          clearTimeout(timer);
          resolve(s);
        }, reject);
      }
    } catch (e) {
      clearTimeout(timer);
      reject(e);
    }
  });
}

module.exports = class SoundSyncProbe {
  constructor(meta) {
    this.meta = meta;
    this.timer = null;
    this.original = new Map(); // userId -> volume before our tests
    this.prevEnergy = new Map(); // key -> { e, d }
  }

  start() {
    const W = BdApi.Webpack;
    this.s = {
      media: W.getStore('MediaEngineStore'),
      rtc: W.getStore('RTCConnectionStore'),
      speaking: W.getStore('SpeakingStore'),
      voice: W.getStore('VoiceStateStore'),
      channel: W.getStore('SelectedChannelStore'),
      users: W.getStore('UserStore'),
    };
    this.audioActions = W.getByKeys('setLocalVolume', 'toggleSelfDeaf') ?? W.getByKeys('setLocalVolume');
    this.dispatcher = W.getByKeys('dispatch', 'subscribe', 'register');

    const api = {
      help: () => this.help(),
      report: () => this.report(),
      stats: () => this.stats(),
      watch: (ms) => this.watch(ms),
      unwatch: () => this.unwatch(),
      setVolume: (userId, volume) => this.setVolume(userId, volume),
      setVolumeDirect: (userId, volume) => this.setVolumeDirect(userId, volume),
      restore: () => this.restoreAll(),
    };
    window.__ssProbe = api;
    BdApi.Logger.info(NAME, 'Ready. Join a voice call, then type __ssProbe.help() in the console.');
    BdApi.UI.showToast('SoundSyncProbe ready: open DevTools (Ctrl+Shift+I) and type __ssProbe.help()');
  }

  stop() {
    this.unwatch();
    this.restoreAll();
    delete window.__ssProbe;
  }

  log(...a) {
    console.log('%c[SoundSyncProbe]', 'color:#6366f1;font-weight:bold', ...a);
  }

  help() {
    console.log(
      [
        'SoundSyncProbe commands (join a voice call with 2+ people first):',
        '  __ssProbe.report()                 engine, connection methods, participants and their Discord volume',
        '  __ssProbe.stats()                  one getStats() call: raw object + every audio level found in it',
        '  __ssProbe.watch(250)               poll levels every 250 ms, print a table each second (unwatch() to stop)',
        '  __ssProbe.setVolume(id, 50)        set a user volume through Discord (same as the slider, saved)',
        '  __ssProbe.setVolumeDirect(id, 50)  set it on the voice connection only (not saved)',
        '  __ssProbe.restore()                put back every volume changed by the probe',
        'Volumes use Discord units: 100 = default, 0..200.',
      ].join('\n'),
    );
  }

  connections() {
    const engine = this.s.media?.getMediaEngine?.();
    const conns = [];
    try {
      if (engine?.eachConnection) engine.eachConnection((c) => conns.push(c));
      else if (engine?.connections) conns.push(...engine.connections);
    } catch (e) {
      this.log('could not list connections', e);
    }
    return { engine, conns };
  }

  participants() {
    const channelId = this.s.channel?.getVoiceChannelId?.();
    if (!channelId) return { channelId: null, list: [] };
    const states = this.s.voice?.getVoiceStatesForChannel?.(channelId) ?? {};
    const me = this.s.users?.getCurrentUser?.()?.id;
    const list = Object.values(states)
      .map((v) => v.userId)
      .filter((id) => id && id !== me)
      .map((id) => ({
        userId: id,
        name: this.s.users?.getUser?.(id)?.globalName ?? this.s.users?.getUser?.(id)?.username ?? '?',
        discordVolume: this.s.media?.getLocalVolume?.(id),
        speaking: this.s.speaking?.isSpeaking?.(id),
      }));
    return { channelId, list };
  }

  report() {
    const { engine, conns } = this.connections();
    this.log('stores found:', Object.fromEntries(Object.entries(this.s).map(([k, v]) => [k, !!v])));
    this.log('audio actions (setLocalVolume):', !!this.audioActions, 'dispatcher:', !!this.dispatcher);
    this.log('engine:', engine?.constructor?.name, {
      engineType: this.s.media?.getMediaEngineType?.() ?? engine?.Engine?.name ?? null,
      isNative: !!window.DiscordNative,
      hasRTCPeerConnection: typeof window.RTCPeerConnection === 'function',
    });
    this.log('engine methods:', methodNames(engine ?? {}));
    this.log(`voice connections: ${conns.length}`);
    conns.forEach((c, i) => {
      this.log(`connection #${i}`, c?.constructor?.name, { context: c?.context, ids: Object.keys(c ?? {}).slice(0, 40) });
      this.log(`connection #${i} methods:`, methodNames(c));
    });
    const p = this.participants();
    this.log('voice channel:', p.channelId);
    console.table(p.list);
    if (!conns.length) this.log('No voice connection. Join a voice channel and run report() again.');
  }

  async stats() {
    const { conns } = this.connections();
    if (!conns.length) return this.log('No voice connection.');
    for (const [i, c] of conns.entries()) {
      if (typeof c.getStats !== 'function') {
        this.log(`connection #${i} has no getStats()`);
        continue;
      }
      const t0 = performance.now();
      try {
        const s = await callStats(c);
        const ms = (performance.now() - t0).toFixed(1);
        this.log(`connection #${i} getStats() took ${ms} ms. Raw object:`, s);
        try {
          this.log('as JSON (first 4000 chars):', JSON.stringify(s).slice(0, 4000));
        } catch {}
        const levels = findLevels(s);
        this.log(`audio level entries found: ${levels.length}`);
        console.table(levels);
      } catch (e) {
        this.log(`connection #${i} getStats() failed:`, e);
      }
    }
  }

  watch(ms = 250) {
    this.unwatch();
    const { conns } = this.connections();
    const conn = conns.find((c) => typeof c.getStats === 'function');
    if (!conn) return this.log('No connection with getStats().');
    let busy = false;
    let lastPrint = 0;
    let calls = 0;
    let totalMs = 0;
    this.timer = setInterval(async () => {
      if (busy) return;
      busy = true;
      const t0 = performance.now();
      try {
        const s = await callStats(conn);
        calls++;
        totalMs += performance.now() - t0;
        const rows = {};
        for (const l of findLevels(s)) {
          const key = l.user ?? l.ssrc ?? l.path;
          const name = l.user ? this.s.users?.getUser?.(l.user)?.username ?? l.user : key;
          let rmsDb = null;
          if (typeof l.totalAudioEnergy === 'number' && typeof l.totalSamplesDuration === 'number') {
            const prev = this.prevEnergy.get(l.path);
            if (prev && l.totalSamplesDuration > prev.d) {
              rmsDb = db(Math.sqrt((l.totalAudioEnergy - prev.e) / (l.totalSamplesDuration - prev.d)));
            }
            this.prevEnergy.set(l.path, { e: l.totalAudioEnergy, d: l.totalSamplesDuration });
          }
          rows[name] = {
            type: l.type,
            audioLevel: l.audioLevel,
            'audioLevel dB': typeof l.audioLevel === 'number' ? db(l.audioLevel) : null,
            'window RMS dB': rmsDb,
            speaking: l.user ? this.s.speaking?.isSpeaking?.(l.user) : null,
            discordVolume: l.user ? this.s.media?.getLocalVolume?.(l.user) : null,
          };
        }
        if (performance.now() - lastPrint > 1000) {
          lastPrint = performance.now();
          this.log(`levels (getStats avg ${(totalMs / calls).toFixed(1)} ms over ${calls} calls)`);
          console.table(rows);
        }
      } catch (e) {
        this.log('watch: getStats failed, stopping', e);
        this.unwatch();
      } finally {
        busy = false;
      }
    }, ms);
    this.log(`watching every ${ms} ms. __ssProbe.unwatch() to stop.`);
  }

  unwatch() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.prevEnergy.clear();
  }

  remember(userId) {
    if (!this.original.has(userId)) this.original.set(userId, this.s.media?.getLocalVolume?.(userId) ?? 100);
  }

  setVolume(userId, volume) {
    userId = String(userId);
    this.remember(userId);
    const before = this.s.media?.getLocalVolume?.(userId);
    if (this.audioActions?.setLocalVolume) {
      this.audioActions.setLocalVolume(userId, volume);
    } else if (this.dispatcher) {
      this.dispatcher.dispatch({ type: 'AUDIO_SET_LOCAL_VOLUME', userId, volume, context: 'default' });
    } else {
      return this.log('No way to set volume found.');
    }
    this.log(`setVolume ${userId}: ${before} -> ${this.s.media?.getLocalVolume?.(userId)} (did you hear it change?)`);
  }

  setVolumeDirect(userId, volume) {
    userId = String(userId);
    this.remember(userId);
    const { conns } = this.connections();
    let applied = 0;
    for (const c of conns) {
      if (typeof c.setLocalVolume === 'function') {
        c.setLocalVolume(userId, volume);
        applied++;
      }
    }
    this.log(
      applied
        ? `setVolumeDirect ${userId} -> ${volume} on ${applied} connection(s). Discord's stored value is still ${this.s.media?.getLocalVolume?.(userId)}. Did you hear it change?`
        : 'No connection has setLocalVolume().',
    );
  }

  restoreAll() {
    if (!this.original.size) return;
    for (const [userId, vol] of this.original) {
      try {
        if (this.audioActions?.setLocalVolume) this.audioActions.setLocalVolume(userId, vol);
        else this.dispatcher?.dispatch({ type: 'AUDIO_SET_LOCAL_VOLUME', userId, volume: vol, context: 'default' });
        for (const c of this.connections().conns) if (typeof c.setLocalVolume === 'function') c.setLocalVolume(userId, vol);
      } catch (e) {
        this.log('restore failed for', userId, e);
      }
    }
    this.log(`restored ${this.original.size} volume(s)`);
    this.original.clear();
  }
};
