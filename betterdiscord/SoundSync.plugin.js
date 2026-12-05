/**
 * @name SoundSync
 * @author AdiHaim22
 * @description Automatically evens out how loud each person sounds in voice calls, on your side only. Never changes your saved Discord volumes. No audio is recorded or sent anywhere.
 * @version 0.2.0
 * @source https://github.com/AdiHaim22/SoundSync
 */
// Generated from betterdiscord/src (SoundSync 0.2.0). Edit the sources, then run npm run build:bd.

"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// betterdiscord/src/plugin.ts
var plugin_exports = {};
__export(plugin_exports, {
  default: () => SoundSyncPlugin
});
module.exports = __toCommonJS(plugin_exports);

// src/normalizer.ts
var DEFAULT_CONFIG = {
  sampleRate: 48e3,
  targetDb: -24,
  windowMs: 400,
  minSpeechMs: 150,
  minGainDb: -12,
  maxGainDb: 12,
  attackMs: 50,
  releaseMs: 500,
  gateOpenDb: -50,
  gateCloseDb: -55,
  hangoverMs: 300,
  ceilingDb: -1,
  shoutWindowMs: 100,
  shoutMarginDb: 6,
  shoutExtraCutDb: 12
};
var SILENCE_DB = -120;
var SHOUT_RISE_DB = 3;
function toDb(meanSquare) {
  return meanSquare > 1e-12 ? Math.max(SILENCE_DB, 10 * Math.log10(meanSquare)) : SILENCE_DB;
}
function peakToDb(peak) {
  return peak > 1e-6 ? Math.max(SILENCE_DB, 20 * Math.log10(peak)) : SILENCE_DB;
}
function dbToLinear(db) {
  return Math.pow(10, db / 20);
}
function blockStats(samples) {
  let sum = 0;
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    sum += s * s;
    const a = s < 0 ? -s : s;
    if (a > peak) peak = a;
  }
  return { meanSquare: samples.length ? sum / samples.length : 0, peak, frames: samples.length };
}
function validate(c) {
  const fail = (msg) => {
    throw new RangeError(`NormalizerConfig: ${msg}`);
  };
  if (!(c.sampleRate > 0)) fail("sampleRate must be > 0");
  if (!(c.windowMs > 0)) fail("windowMs must be > 0");
  if (c.minSpeechMs < 0 || c.minSpeechMs > c.windowMs) fail("minSpeechMs must be in [0, windowMs]");
  if (c.minGainDb > c.maxGainDb) fail("minGainDb must be <= maxGainDb");
  if (!(c.attackMs > 0) || !(c.releaseMs > 0)) fail("attackMs and releaseMs must be > 0");
  if (c.gateCloseDb > c.gateOpenDb) fail("gateCloseDb must be <= gateOpenDb");
  if (c.hangoverMs < 0) fail("hangoverMs must be >= 0");
  if (c.shoutWindowMs < 0 || c.shoutMarginDb < 0 || c.shoutExtraCutDb < 0) fail("shout guard values must be >= 0");
}
var ParticipantNormalizer = class {
  config;
  window = [];
  windowMsTotal = 0;
  windowEnergy = 0;
  // sum of meanSquare * ms over the window
  gateOpen = false;
  hangoverLeftMs = 0;
  state = {
    gainDb: 0,
    targetGainDb: 0,
    blockDb: SILENCE_DB,
    speechDb: null,
    active: false
  };
  constructor(config = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
    validate(this.config);
  }
  get current() {
    return this.state;
  }
  setConfig(patch) {
    const next = { ...this.config, ...patch };
    validate(next);
    this.config = next;
  }
  reset() {
    this.window = [];
    this.windowMsTotal = 0;
    this.windowEnergy = 0;
    this.gateOpen = false;
    this.hangoverLeftMs = 0;
    this.state = { gainDb: 0, targetGainDb: 0, blockDb: SILENCE_DB, speechDb: null, active: false };
  }
  /** Process one block of samples (mono, float in [-1, 1]). Returns the gain in dB. */
  processBlock(samples) {
    return this.processStats(blockStats(samples));
  }
  /** Process precomputed statistics of one block. Returns the gain in dB. */
  processStats(stats) {
    const c = this.config;
    if (stats.frames <= 0) return this.state.gainDb;
    const blockMs = stats.frames / c.sampleRate * 1e3;
    const levelDb = toDb(stats.meanSquare);
    this.state.blockDb = levelDb;
    let voiced = false;
    if (this.gateOpen) {
      if (levelDb >= c.gateCloseDb) {
        this.hangoverLeftMs = c.hangoverMs;
        voiced = true;
      } else {
        this.hangoverLeftMs -= blockMs;
        if (this.hangoverLeftMs <= 0) this.gateOpen = false;
      }
    } else if (levelDb >= c.gateOpenDb) {
      this.gateOpen = true;
      this.hangoverLeftMs = c.hangoverMs;
      voiced = true;
    }
    this.state.active = this.gateOpen;
    if (!voiced) return this.state.gainDb;
    this.window.push({ meanSquare: stats.meanSquare, peakDb: peakToDb(stats.peak), ms: blockMs });
    this.windowMsTotal += blockMs;
    this.windowEnergy += stats.meanSquare * blockMs;
    while (this.window.length > 1 && this.windowMsTotal - this.window[0].ms >= c.windowMs) {
      const old = this.window.shift();
      this.windowMsTotal -= old.ms;
      this.windowEnergy -= old.meanSquare * old.ms;
    }
    if (this.windowMsTotal < c.minSpeechMs) return this.state.gainDb;
    const speechDb = toDb(Math.max(0, this.windowEnergy) / this.windowMsTotal);
    this.state.speechDb = speechDb;
    let desired = c.targetDb - speechDb;
    desired = Math.min(c.maxGainDb, Math.max(c.minGainDb, desired));
    let windowPeakDb = SILENCE_DB;
    for (const b of this.window) if (b.peakDb > windowPeakDb) windowPeakDb = b.peakDb;
    desired = Math.min(desired, c.ceilingDb - windowPeakDb);
    desired = Math.max(c.minGainDb, desired);
    if (c.shoutWindowMs > 0) {
      let ms = 0;
      let energy = 0;
      for (let i = this.window.length - 1; i >= 0 && ms < c.shoutWindowMs; i--) {
        ms += this.window[i].ms;
        energy += this.window[i].meanSquare * this.window[i].ms;
      }
      const recentDb = toDb(energy / ms);
      const assumedDb = c.targetDb - this.state.gainDb;
      if (recentDb > assumedDb + c.shoutMarginDb && recentDb > speechDb + SHOUT_RISE_DB) {
        const guard = c.targetDb - recentDb;
        desired = Math.max(c.minGainDb - c.shoutExtraCutDb, Math.min(desired, guard));
      }
    }
    this.state.targetGainDb = desired;
    const tau = desired < this.state.gainDb ? c.attackMs : c.releaseMs;
    const coef = Math.exp(-blockMs / tau);
    this.state.gainDb = desired + (this.state.gainDb - desired) * coef;
    return this.state.gainDb;
  }
};
var Normalizer = class {
  config;
  participants = /* @__PURE__ */ new Map();
  overrides = /* @__PURE__ */ new Map();
  constructor(config = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
    validate(this.config);
  }
  get configuration() {
    return this.config;
  }
  /** Change settings (e.g. the target level) for everyone, keeping each participant's state. */
  setConfig(patch) {
    const next = { ...this.config, ...patch };
    validate(next);
    this.config = next;
    for (const [id, p] of this.participants) p.setConfig({ ...next, ...this.overrides.get(id) });
  }
  /**
   * Per-participant settings on top of the shared configuration (e.g. an
   * individual target or correction limits). Pass null to clear. State is kept.
   */
  setOverrides(id, patch) {
    const prev = this.overrides.get(id);
    const same = !patch && !prev || !!patch && !!prev && Object.keys(patch).length === Object.keys(prev).length && Object.keys(patch).every((k) => patch[k] === prev[k]);
    if (same) return;
    const merged = { ...this.config, ...patch };
    validate(merged);
    if (patch) this.overrides.set(id, { ...patch });
    else this.overrides.delete(id);
    this.participants.get(id)?.setConfig(merged);
  }
  /** Effective configuration for one participant. */
  configFor(id) {
    return { ...this.config, ...this.overrides.get(id) };
  }
  /** Register a participant (join). Idempotent. */
  add(id) {
    let p = this.participants.get(id);
    if (!p) {
      p = new ParticipantNormalizer({ ...this.config, ...this.overrides.get(id) });
      this.participants.set(id, p);
    }
    return p;
  }
  /** Forget a participant (leave). A later add() starts from unity gain again. */
  remove(id) {
    this.overrides.delete(id);
    return this.participants.delete(id);
  }
  has(id) {
    return this.participants.has(id);
  }
  ids() {
    return [...this.participants.keys()];
  }
  /** Process a block for a participant (auto-registers unknown ids). Returns gain in dB. */
  processBlock(id, samples) {
    return this.add(id).processBlock(samples);
  }
  processStats(id, stats) {
    return this.add(id).processStats(stats);
  }
  /** Current gain in dB for a participant (0 if unknown). */
  gainDb(id) {
    return this.participants.get(id)?.current.gainDb ?? 0;
  }
  state(id) {
    return this.participants.get(id)?.current;
  }
};

// betterdiscord/src/core.ts
var UNITY_VOLUME = 100;
var MAX_VOLUME = 200;
var RESEND_THRESHOLD_DB = 0.2;
var SAMPLE_RATE = 48e3;
var SMOOTHING = {
  smooth: { label: "Smooth", attackMs: 600, releaseMs: 2500 },
  normal: { label: "Normal", attackMs: 300, releaseMs: 1200 },
  fast: { label: "Fast", attackMs: 120, releaseMs: 500 }
};
var DEFAULT_DESKTOP_SETTINGS = {
  enabled: true,
  targetDb: -12,
  maxBoostDb: 6,
  maxCutDb: 12,
  smoothing: "normal",
  excluded: [],
  levelIsPostVolume: false
};
function volumeToDb(volume) {
  return volume > 0 ? 20 * Math.log10(volume / UNITY_VOLUME) : -Infinity;
}
function dbToVolume(db) {
  return Math.min(MAX_VOLUME, Math.max(0, UNITY_VOLUME * dbToLinear(db)));
}
function levelToDb(level) {
  return level > 1e-6 ? Math.max(SILENCE_DB, 20 * Math.log10(level)) : SILENCE_DB;
}
function normalizerConfigFor(s) {
  return {
    sampleRate: SAMPLE_RATE,
    targetDb: s.targetDb,
    // Discord caps the volume at +6 dB; asking for more would only build up a wrong estimate.
    maxGainDb: Math.min(s.maxBoostDb, volumeToDb(MAX_VOLUME)),
    minGainDb: -s.maxCutDb,
    // audioLevel is peak-like and arrives every ~100 ms; no limiter is available,
    // so the peak cap keeps loud peaks at full scale at most.
    ceilingDb: 0,
    gateOpenDb: -45,
    gateCloseDb: -50,
    // Bridge the gaps between syllables (audioLevel often drops to 0 between them).
    hangoverMs: 600,
    // Average many noisy samples; start adapting after a short phrase.
    windowMs: 1500,
    minSpeechMs: 300,
    attackMs: (SMOOTHING[s.smoothing] ?? SMOOTHING.normal).attackMs,
    releaseMs: (SMOOTHING[s.smoothing] ?? SMOOTHING.normal).releaseMs,
    // Peaks swing a lot more than RMS: only react to a real jump (a shout), and a bit later.
    shoutWindowMs: 300,
    shoutMarginDb: 12,
    shoutExtraCutDb: 6
  };
}
var DesktopController = class {
  settings;
  normalizer;
  /** Volume we last sent, per user. Presence means "we control this user". */
  applied = /* @__PURE__ */ new Map();
  constructor(settings = {}) {
    this.settings = { ...DEFAULT_DESKTOP_SETTINGS, ...settings };
    this.normalizer = new Normalizer(normalizerConfigFor(this.settings));
  }
  get current() {
    return this.settings;
  }
  setSettings(patch) {
    this.settings = { ...this.settings, ...patch };
    this.normalizer.setConfig(normalizerConfigFor(this.settings));
  }
  /** Users whose volume we currently control. */
  controlled() {
    return [...this.applied.keys()];
  }
  /** Stop controlling everyone (disable, leave call, plugin stop). Returns users to restore. */
  releaseAll() {
    const ids = this.controlled();
    this.applied.clear();
    return ids;
  }
  /** Forget learned gains (everyone restarts at 0 dB). */
  resetLearning() {
    for (const id of this.normalizer.ids()) this.normalizer.remove(id);
  }
  /**
   * One tick. `force` resends every controlled volume, in case Discord reapplied
   * its own value (slider moved, reconnect).
   */
  step(readings, dtMs, force = false) {
    const s = this.settings;
    const excluded = new Set(s.excluded);
    const result = { set: [], restore: [], views: [] };
    const present = /* @__PURE__ */ new Set();
    const frames = Math.max(1, Math.round(Math.min(dtMs, 500) / 1e3 * SAMPLE_RATE));
    for (const r of readings) {
      present.add(r.id);
      const isExcluded = excluded.has(r.id);
      const ours = this.applied.get(r.id);
      const inEffect = ours ?? r.discordVolume;
      const measuredDb = levelToDb(r.level);
      const volumeDb = volumeToDb(inEffect);
      const inDb = !s.levelIsPostVolume ? measuredDb : Number.isFinite(volumeDb) ? Math.max(SILENCE_DB, measuredDb - volumeDb) : SILENCE_DB;
      const amp = inDb > SILENCE_DB ? dbToLinear(inDb) : 0;
      const gainDb = this.normalizer.processStats(r.id, { meanSquare: amp * amp, peak: amp, frames });
      const speaking = this.normalizer.state(r.id)?.active ?? false;
      const control = s.enabled && !isExcluded && !r.muted;
      if (control) {
        const volume = dbToVolume(gainDb);
        if (ours === void 0 || force || Math.abs(volumeToDb(volume) - volumeToDb(ours)) >= RESEND_THRESHOLD_DB) {
          this.applied.set(r.id, volume);
          result.set.push({ id: r.id, volume });
        }
      } else if (ours !== void 0) {
        this.applied.delete(r.id);
        result.restore.push(r.id);
      }
      result.views.push({
        id: r.id,
        measuredDb,
        inDb,
        gainDb,
        volume: this.applied.get(r.id) ?? null,
        speaking,
        excluded: isExcluded
      });
    }
    for (const id of this.applied.keys()) if (!present.has(id)) this.applied.delete(id);
    for (const id of this.normalizer.ids()) if (!present.has(id)) this.normalizer.remove(id);
    return result;
  }
};

// betterdiscord/src/discord.ts
var DiscordVoice = class {
  media = BdApi.Webpack.getStore("MediaEngineStore");
  users = BdApi.Webpack.getStore("UserStore");
  channel = BdApi.Webpack.getStore("SelectedChannelStore");
  /** True when every internal we rely on was found. */
  get available() {
    return !!this.media?.getMediaEngine && !!this.users?.getUser;
  }
  /** The main voice connection (not Go Live streams), or null outside a call. */
  connection() {
    const engine = this.media?.getMediaEngine?.();
    let found = null;
    try {
      engine?.eachConnection?.((c) => {
        if (!found && (c?.context ?? "default") === "default" && typeof c.getStats === "function") found = c;
      });
    } catch {
      return null;
    }
    return found;
  }
  inCall() {
    return !!this.channel?.getVoiceChannelId?.();
  }
  /** Discord's own volume for a user (the slider value; 100 = unity). */
  discordVolume(userId) {
    const v = this.media?.getLocalVolume?.(userId);
    return typeof v === "number" && Number.isFinite(v) ? v : 100;
  }
  isLocalMuted(userId) {
    return !!this.media?.isLocalMute?.(userId);
  }
  name(userId) {
    const u = this.users?.getUser?.(userId);
    return u?.globalName ?? u?.username ?? `User \u2026${userId.slice(-4)}`;
  }
  /** One getStats() call, resolved via callback or promise, whichever the engine uses. */
  stats(conn, timeoutMs = 1e3) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("getStats timed out")), timeoutMs);
      const done = (s) => {
        clearTimeout(timer);
        resolve(s);
      };
      try {
        const r = conn.getStats(done);
        if (r && typeof r.then === "function") r.then(done, reject);
      } catch (e) {
        clearTimeout(timer);
        reject(e);
      }
    });
  }
  /** Per-user readings from a stats object: rtp.inbound[userId][] with type 'audio'. */
  readings(stats) {
    const inbound = stats?.rtp?.inbound;
    if (!inbound || typeof inbound !== "object") return [];
    const out = [];
    for (const [id, entries] of Object.entries(inbound)) {
      if (!/^\d{17,20}$/.test(id) || !Array.isArray(entries)) continue;
      const audio = entries.find((e) => e?.type === "audio" && typeof e.audioLevel === "number");
      if (!audio) continue;
      out.push({
        id,
        level: audio.audioLevel,
        discordVolume: this.discordVolume(id),
        muted: this.isLocalMuted(id)
      });
    }
    return out;
  }
};

// betterdiscord/src/ui.ts
var TARGET_MIN_DB = -30;
var TARGET_MAX_DB = 0;
var METER_FLOOR_DB = -60;
var METER_DECAY_DB_PER_S = 30;
var REFRESH_MS = 100;
var targetToPercent = (db) => Math.round((db - TARGET_MIN_DB) / (TARGET_MAX_DB - TARGET_MIN_DB) * 100);
var percentToTarget = (p) => Math.round(TARGET_MIN_DB + p / 100 * (TARGET_MAX_DB - TARGET_MIN_DB));
function fmtDb(db) {
  if (!Number.isFinite(db) || db <= -100) return "\u2013";
  const r = Math.round(db * 10) / 10;
  return `${r > 0 ? "+" : ""}${r.toFixed(1)}`;
}
var meterPct = (db) => Math.max(0, Math.min(100, (db - METER_FLOOR_DB) / -METER_FLOOR_DB * 100));
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== void 0) e.textContent = text;
  return e;
}
var STYLE_ID = "soundsync-style";
var CSS = `
.ss-root,.ss-vbtn{--ss-bg:#11141c;--ss-bg2:#191d27;--ss-surface:#1c2030;--ss-line:#292d38;--ss-accent:#6366f1;--ss-accent2:#a5b4fc;
  --ss-text:#e2e8f0;--ss-text2:#a8adc2;--ss-muted:#8b93a7;--ss-ok:#34d399;--ss-warn:#fbbf24}
.ss-root{color:var(--ss-text);font:13px/1.4 'gg sans','Segoe UI',system-ui,sans-serif;display:flex;flex-direction:column;gap:12px}
.ss-root *{box-sizing:border-box}
.ss-page{background:var(--ss-bg);border:1px solid var(--ss-line);border-radius:12px;padding:16px}
.ss-compact{background:var(--ss-bg);border:1px solid var(--ss-line);border-radius:12px;padding:12px;width:340px;
  box-shadow:0 12px 40px rgb(0 0 0/.5);gap:10px}
.ss-head{display:flex;align-items:center;gap:10px}
.ss-logo{width:28px;height:28px;border-radius:7px;background:var(--ss-bg2);border:1px solid var(--ss-line);display:grid;
  grid-auto-flow:column;align-items:end;justify-content:center;gap:2px;padding:6px 5px}
.ss-logo i{display:block;width:3px;border-radius:2px;background:var(--ss-accent);height:10px}
.ss-logo i:last-child{background:var(--ss-ok)}
.ss-title{font-weight:600;font-size:15px}
.ss-sub{color:var(--ss-muted);font-size:12px}
.ss-grow{flex:1}
.ss-switch{position:relative;width:38px;height:22px;border-radius:11px;background:#3a3f4f;border:0;cursor:pointer;transition:background .15s;flex:none}
.ss-switch::after{content:'';position:absolute;top:3px;left:3px;width:16px;height:16px;border-radius:50%;background:#fff;transition:left .15s}
.ss-switch[aria-checked=true]{background:var(--ss-accent)}
.ss-switch[aria-checked=true]::after{left:19px}
.ss-switch.ss-small{width:30px;height:18px}
.ss-switch.ss-small::after{width:12px;height:12px}
.ss-switch.ss-small[aria-checked=true]::after{left:15px}
.ss-card{background:var(--ss-bg2);border:1px solid var(--ss-line);border-radius:10px;padding:10px 12px}
.ss-label{display:flex;justify-content:space-between;align-items:baseline;margin-bottom:6px;color:var(--ss-text2);font-size:12px}
.ss-big{color:var(--ss-text);font-size:18px;font-weight:600;font-variant-numeric:tabular-nums}
.ss-range{width:100%;accent-color:var(--ss-accent);margin:0}
.ss-seg{display:flex;background:var(--ss-surface);border-radius:8px;padding:2px;gap:2px}
.ss-seg button{flex:1;border:0;background:none;color:var(--ss-text2);padding:5px 0;border-radius:6px;cursor:pointer;font:inherit}
.ss-seg button[aria-pressed=true]{background:var(--ss-accent);color:#fff}
.ss-stats{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
.ss-stat{background:var(--ss-bg2);border:1px solid var(--ss-line);border-radius:10px;padding:8px 10px}
.ss-stat b{display:block;font-size:18px;font-weight:600;font-variant-numeric:tabular-nums}
.ss-list{display:flex;flex-direction:column;gap:2px;max-height:320px;overflow-y:auto}
.ss-compact .ss-list{max-height:260px}
.ss-row{display:grid;grid-template-columns:minmax(0,1fr) 92px 52px 30px;align-items:center;gap:10px;padding:6px 8px;border-radius:8px}
.ss-row:hover{background:var(--ss-surface)}
.ss-row.ss-off .ss-name,.ss-row.ss-off .ss-gain{color:var(--ss-muted)}
.ss-name{display:flex;align-items:center;gap:6px;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ss-dot{width:7px;height:7px;border-radius:50%;background:transparent;flex:none;transition:background .1s}
.ss-dot.on{background:var(--ss-ok)}
.ss-meters{display:flex;flex-direction:column;gap:3px}
.ss-meter{height:4px;border-radius:2px;background:var(--ss-surface);overflow:hidden}
.ss-meter i{display:block;height:100%;width:0;border-radius:2px;background:#5b6175}
.ss-meter.out i{background:var(--ss-accent)}
.ss-gain{text-align:right;font-variant-numeric:tabular-nums;font-size:12px}
.ss-gain.up{color:var(--ss-ok)}.ss-gain.down{color:var(--ss-warn)}
.ss-colhead{display:grid;grid-template-columns:minmax(0,1fr) 92px 52px 30px;gap:10px;padding:0 8px;color:var(--ss-muted);font-size:11px}
.ss-colhead span:nth-child(3){text-align:right}
.ss-empty{color:var(--ss-muted);padding:14px 8px;text-align:center}
.ss-legend{display:flex;gap:12px;color:var(--ss-muted);font-size:11px;align-items:center}
.ss-legend i{display:inline-block;width:10px;height:4px;border-radius:2px;margin-right:4px;vertical-align:middle;background:#5b6175}
.ss-legend i.out{background:var(--ss-accent)}
.ss-details summary{cursor:pointer;color:var(--ss-text2);list-style:none}
.ss-details summary::before{content:'\u25B8 '}
.ss-details[open] summary::before{content:'\u25BE '}
.ss-details>div{display:flex;flex-direction:column;gap:12px;margin-top:10px}
.ss-btn{align-self:flex-start;border:1px solid var(--ss-line);background:var(--ss-surface);color:var(--ss-text);padding:6px 12px;border-radius:8px;cursor:pointer;font:inherit}
.ss-btn:hover{border-color:var(--ss-accent)}
.ss-note{color:var(--ss-muted);font-size:12px;line-height:1.45}
.ss-vbtn{display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;border:0;border-radius:4px;background:none;cursor:pointer;flex:none;padding:0}
.ss-vbtn:hover{background:var(--background-modifier-hover,rgb(255 255 255/.06))}
.ss-vbtn .ss-logo{width:20px;height:20px;padding:4px 3px;gap:1.5px;border-radius:5px}
.ss-vbtn .ss-logo i{width:2px;height:8px}
.ss-vbtn.ss-disabled .ss-logo i{background:#5b6175}
.ss-vbtn.ss-floating{position:fixed;left:12px;bottom:120px;z-index:1000;width:36px;height:36px;border-radius:10px;background:#11141c;border:1px solid #292d38}
.ss-pop{position:fixed;z-index:1001}
`;
function logo() {
  const l = el("div", "ss-logo");
  for (const h of [8, 12, 12, 10]) {
    const i = el("i");
    i.style.height = `${h}px`;
    l.append(i);
  }
  return l;
}
function switchButton(checked, label, onChange, small = false) {
  const b = el("button", `ss-switch${small ? " ss-small" : ""}`);
  b.setAttribute("role", "switch");
  b.setAttribute("aria-label", label);
  b.title = label;
  b.setAttribute("aria-checked", String(checked));
  b.onclick = (e) => {
    e.stopPropagation();
    const on = b.getAttribute("aria-checked") !== "true";
    b.setAttribute("aria-checked", String(on));
    onChange(on);
  };
  return b;
}
var Dashboard = class {
  constructor(host, mode) {
    this.host = host;
    this.mode = mode;
    this.element = this.build();
    this.refresh();
    this.timer = setInterval(() => {
      if (!this.element.isConnected && this.wasConnected) return this.destroy();
      if (this.element.isConnected) this.wasConnected = true;
      this.refresh();
    }, REFRESH_MS);
  }
  host;
  mode;
  element;
  rows = /* @__PURE__ */ new Map();
  list;
  empty;
  power;
  sub;
  statIn;
  statSpeaking;
  statBalanced;
  targetRange;
  targetValue;
  segButtons = [];
  timer;
  last = performance.now();
  wasConnected = false;
  destroy() {
    clearInterval(this.timer);
  }
  build() {
    const s = this.host.settings();
    const root = el("div", `ss-root ss-${this.mode}`);
    const head = el("div", "ss-head");
    const titles = el("div", "ss-grow");
    titles.append(el("div", "ss-title", "SoundSync"));
    this.sub = el("div", "ss-sub");
    titles.append(this.sub);
    this.power = switchButton(s.enabled, "SoundSync on/off", (on) => this.host.update({ enabled: on }));
    head.append(logo(), titles, this.power);
    root.append(head);
    if (this.mode === "page") {
      const stats = el("div", "ss-stats");
      const stat = (label) => {
        const box = el("div", "ss-stat");
        const b = el("b", void 0, "0");
        box.append(el("span", "ss-sub", label), b);
        stats.append(box);
        return b;
      };
      this.statIn = stat("In call");
      this.statSpeaking = stat("Speaking");
      this.statBalanced = stat("Balanced");
      root.append(stats);
    }
    const target = el("div", "ss-card");
    const tl = el("div", "ss-label");
    const tv = el("span", "ss-big", `${targetToPercent(s.targetDb)}%`);
    tl.append(el("span", void 0, "Target volume"), tv);
    const tr = el("input", "ss-range");
    tr.type = "range";
    tr.min = "0";
    tr.max = "100";
    tr.step = "1";
    tr.value = String(targetToPercent(s.targetDb));
    tr.oninput = () => {
      const db = percentToTarget(Number(tr.value));
      tv.textContent = `${tr.value}%`;
      this.host.update({ targetDb: db });
    };
    this.targetRange = tr;
    this.targetValue = tv;
    target.append(tl, tr);
    root.append(target);
    const speed = el("div");
    speed.append(Object.assign(el("div", "ss-label"), { textContent: "Reaction speed" }));
    const seg = el("div", "ss-seg");
    for (const [id, p] of Object.entries(SMOOTHING)) {
      const b = el("button", void 0, p.label);
      b.setAttribute("aria-pressed", String(s.smoothing === id));
      b.title = id === "smooth" ? "Fewer jumps, slower to adapt" : id === "fast" ? "Adapts quickly, can jump more" : "Balanced";
      b.onclick = () => {
        this.host.update({ smoothing: id });
        this.syncControls();
      };
      this.segButtons.push({ id, b });
      seg.append(b);
    }
    speed.append(seg);
    root.append(speed);
    const colhead = el("div", "ss-colhead");
    for (const t of ["Person", "In / out", "Correction", "Auto"]) colhead.append(el("span", void 0, t));
    this.list = el("div", "ss-list");
    this.empty = el("div", "ss-empty", "Join a voice channel to see who is in the call.");
    root.append(colhead, this.list, this.empty);
    if (this.mode === "page") {
      const legend = el("div", "ss-legend");
      const a = el("span");
      a.append(el("i"), "Incoming level");
      const b = el("span");
      b.append(el("i", "out"), "What you hear");
      legend.append(a, b);
      root.append(legend);
      const adv = el("details", "ss-details");
      adv.append(el("summary", void 0, "Advanced"));
      const body = el("div");
      body.append(
        this.slider("Max boost", 0, 6, s.maxBoostDb, "dB", "Discord allows up to +6 dB per person.", (v) => this.host.update({ maxBoostDb: v })),
        this.slider("Max cut", 0, 30, s.maxCutDb, "dB", "How far a loud person can be turned down.", (v) => this.host.update({ maxCutDb: v }))
      );
      const reset = el("button", "ss-btn", "Reset learned levels");
      reset.onclick = () => this.host.resetLearning();
      body.append(reset);
      adv.append(body);
      root.append(adv);
      root.append(
        el(
          "div",
          "ss-note",
          "Evens out how loud each person sounds, on your side only. Changes apply to the call only and never touch your saved Discord volume sliders; turning SoundSync off gives everyone their slider volume back. During a call, open this panel from the SoundSync button next to Voice Connected."
        )
      );
    }
    return root;
  }
  slider(label, min, max, value, unit, hint, onChange) {
    const wrap = el("div");
    const l = el("div", "ss-label");
    const v = el("span", void 0, `${value} ${unit}`);
    l.append(el("span", void 0, label), v);
    const r = el("input", "ss-range");
    r.type = "range";
    r.min = String(min);
    r.max = String(max);
    r.step = "1";
    r.value = String(value);
    r.oninput = () => {
      v.textContent = `${r.value} ${unit}`;
      onChange(Number(r.value));
    };
    wrap.append(l, r, el("div", "ss-note", hint));
    return wrap;
  }
  makeRow(id) {
    const row = el("div", "ss-row");
    const name = el("div", "ss-name");
    const dot = el("span", "ss-dot");
    const label = el("span");
    name.append(dot, label);
    const meters = el("div", "ss-meters");
    const inM = el("div", "ss-meter");
    const outM = el("div", "ss-meter out");
    const inBar = el("i");
    const outBar = el("i");
    inM.append(inBar);
    outM.append(outBar);
    meters.append(inM, outM);
    const gain = el("div", "ss-gain");
    const auto = switchButton(true, "Automatic volume for this person", (on) => {
      const set = new Set(this.host.settings().excluded);
      if (on) set.delete(id);
      else set.add(id);
      this.host.update({ excluded: [...set] });
    }, true);
    row.append(name, meters, gain, auto);
    this.list.append(row);
    return { row, dot, name: label, inBar, outBar, gain, auto, inDb: -120, outDb: -120 };
  }
  /** Reflect settings changed elsewhere (the other view). Leaves a slider alone while it is being dragged. */
  syncControls() {
    const s = this.host.settings();
    for (const { id, b } of this.segButtons) b.setAttribute("aria-pressed", String(s.smoothing === id));
    const pct = targetToPercent(s.targetDb);
    if (document.activeElement !== this.targetRange && percentToTarget(Number(this.targetRange.value)) !== s.targetDb) {
      this.targetRange.value = String(pct);
      this.targetValue.textContent = `${pct}%`;
    }
  }
  refresh() {
    const now = performance.now();
    const decay = METER_DECAY_DB_PER_S * (now - this.last) / 1e3;
    this.last = now;
    const s = this.host.settings();
    const views = this.host.views();
    const inCall = this.host.inCall();
    this.power.setAttribute("aria-checked", String(s.enabled));
    const speaking = views.filter((v) => v.speaking).length;
    this.sub.textContent = !inCall ? "Not in a voice call" : !s.enabled ? "Off: Discord volumes in use" : `Balancing ${views.filter((v) => v.volume !== null).length} of ${views.length}`;
    if (this.statIn) this.statIn.textContent = String(views.length);
    if (this.statSpeaking) this.statSpeaking.textContent = String(speaking);
    if (this.statBalanced) this.statBalanced.textContent = String(views.filter((v) => v.volume !== null).length);
    this.syncControls();
    const seen = /* @__PURE__ */ new Set();
    const sorted = [...views].sort((a, b) => this.host.name(a.id).localeCompare(this.host.name(b.id)));
    for (const v of sorted) {
      seen.add(v.id);
      const r = this.rows.get(v.id) ?? this.makeRow(v.id);
      this.rows.set(v.id, r);
      this.list.append(r.row);
      const controlled = v.volume !== null;
      const outDb = v.inDb + (controlled ? v.gainDb : 0);
      r.inDb = Math.max(v.inDb, r.inDb - decay);
      r.outDb = Math.max(outDb, r.outDb - decay);
      r.name.textContent = this.host.name(v.id);
      r.dot.classList.toggle("on", v.speaking);
      r.inBar.style.width = `${meterPct(r.inDb)}%`;
      r.outBar.style.width = `${meterPct(r.outDb)}%`;
      r.gain.textContent = controlled ? `${fmtDb(v.gainDb)} dB` : "off";
      r.gain.className = `ss-gain${controlled && v.gainDb > 0.5 ? " up" : controlled && v.gainDb < -0.5 ? " down" : ""}`;
      r.row.classList.toggle("ss-off", !controlled);
      r.auto.setAttribute("aria-checked", String(!v.excluded));
    }
    for (const [id, r] of this.rows) {
      if (seen.has(id)) continue;
      r.row.remove();
      this.rows.delete(id);
    }
    this.empty.style.display = views.length ? "none" : "";
  }
};

// betterdiscord/src/voicebar.ts
var CHECK_MS = 1e3;
var BUTTON_ID = "soundsync-voicebar-button";
function logo2() {
  const l = document.createElement("div");
  l.className = "ss-logo";
  for (const h of [5, 8, 8, 6]) {
    const i = document.createElement("i");
    i.style.height = `${h}px`;
    l.append(i);
  }
  return l;
}
var VoiceBar = class {
  constructor(host) {
    this.host = host;
    this.timer = setInterval(() => this.sync(), CHECK_MS);
    this.sync();
  }
  host;
  button = null;
  pop = null;
  dash = null;
  timer;
  destroy() {
    clearInterval(this.timer);
    this.close();
    this.button?.remove();
    this.button = null;
  }
  /** Open or close the panel (also used from the console: __soundsync.open()). */
  toggle() {
    if (this.pop) this.close();
    else this.open();
  }
  sync() {
    const inCall = this.host.inCall();
    if (!inCall) {
      this.close();
      this.button?.remove();
      this.button = null;
      return;
    }
    const anchor = document.querySelector('[class*="rtcConnectionStatus"]');
    const row = anchor?.parentElement ?? null;
    const b = this.button ?? this.makeButton();
    this.button = b;
    b.classList.toggle("ss-disabled", !this.host.settings().enabled);
    if (row) {
      b.classList.remove("ss-floating");
      if (b.parentElement !== row) row.insertBefore(b, anchor.nextSibling);
    } else {
      b.classList.add("ss-floating");
      if (b.parentElement !== document.body) document.body.append(b);
    }
    if (this.pop) this.place();
  }
  makeButton() {
    document.getElementById(BUTTON_ID)?.remove();
    const b = document.createElement("button");
    b.id = BUTTON_ID;
    b.className = "ss-vbtn";
    b.type = "button";
    b.title = "SoundSync";
    b.setAttribute("aria-label", "SoundSync");
    b.append(logo2());
    b.onclick = (e) => {
      e.stopPropagation();
      this.toggle();
    };
    return b;
  }
  open() {
    if (this.pop) return;
    this.dash = new Dashboard(this.host, "compact");
    const pop = document.createElement("div");
    pop.className = "ss-pop";
    pop.append(this.dash.element);
    pop.addEventListener("mousedown", (e) => e.stopPropagation());
    document.body.append(pop);
    this.pop = pop;
    this.place();
    document.addEventListener("mousedown", this.onOutside, true);
    document.addEventListener("keydown", this.onKey, true);
  }
  close() {
    this.dash?.destroy();
    this.dash = null;
    this.pop?.remove();
    this.pop = null;
    document.removeEventListener("mousedown", this.onOutside, true);
    document.removeEventListener("keydown", this.onKey, true);
  }
  onOutside = (e) => {
    const t = e.target;
    if (this.pop?.contains(t) || this.button?.contains(t)) return;
    this.close();
  };
  onKey = (e) => {
    if (e.key === "Escape") this.close();
  };
  /** Above the button, kept inside the window. */
  place() {
    if (!this.pop) return;
    const r = this.button?.isConnected ? this.button.getBoundingClientRect() : new DOMRect(12, window.innerHeight - 120, 36, 36);
    const w = this.pop.offsetWidth || 340;
    const h = this.pop.offsetHeight || 400;
    const left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left));
    const top = Math.max(8, r.top - h - 8);
    this.pop.style.left = `${left}px`;
    this.pop.style.top = `${top}px`;
  }
};

// betterdiscord/src/plugin.ts
var NAME = "SoundSync";
var TICK_MS = 100;
var FORCE_EVERY_MS = 2e3;
var SETTINGS_VERSION = 2;
function fmtDb2(db) {
  if (!Number.isFinite(db) || db <= -100) return "\u2013";
  return `${db > 0 ? "+" : ""}${db.toFixed(1)}`;
}
var SoundSyncPlugin = class {
  voice;
  ctl;
  timer = null;
  busy = false;
  lastTick = 0;
  lastForce = 0;
  views = [];
  debug = false;
  lastDebug = 0;
  warned = false;
  voiceBar = null;
  saveTimer = null;
  start() {
    this.voice = new DiscordVoice();
    this.ctl = new DesktopController(this.loadSettings());
    if (!this.voice.available) {
      BdApi.UI.showToast("SoundSync: Discord internals not found. This Discord version may not be supported.", { type: "error" });
      BdApi.Logger.error(NAME, "MediaEngineStore or UserStore not found");
      return;
    }
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.addStyle();
    this.voiceBar = new VoiceBar(this.host);
    window.__soundsync = {
      status: () => this.printStatus(),
      debug: (on = true) => {
        this.debug = on;
        return `debug ${on ? "on" : "off"}`;
      },
      settings: () => ({ ...this.ctl.current }),
      open: () => this.voiceBar?.toggle()
    };
    BdApi.Logger.info(NAME, `started (${this.ctl.current.enabled ? "on" : "off"}, target ${this.ctl.current.targetDb} dB)`);
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.restore(this.ctl?.releaseAll() ?? []);
    this.voiceBar?.destroy();
    this.voiceBar = null;
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.save();
    }
    document.getElementById(STYLE_ID)?.remove();
    delete window.__soundsync;
  }
  // ---- loop ----
  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      const now = performance.now();
      const dt = this.lastTick ? now - this.lastTick : TICK_MS;
      this.lastTick = now;
      const conn = this.voice.connection();
      if (!conn || !this.voice.inCall()) {
        this.ctl.releaseAll();
        this.views = [];
        return;
      }
      const readings = this.voice.readings(await this.voice.stats(conn));
      const force = now - this.lastForce >= FORCE_EVERY_MS;
      if (force) this.lastForce = now;
      const r = this.ctl.step(readings, dt, force);
      for (const { id, volume } of r.set) conn.setLocalVolume(id, volume);
      for (const id of r.restore) conn.setLocalVolume(id, this.voice.discordVolume(id));
      this.views = r.views;
      this.warned = false;
      if (this.debug && now - this.lastDebug >= 1e3) {
        this.lastDebug = now;
        console.table(Object.fromEntries(this.views.map((v) => [this.voice.name(v.id), this.row(v)])));
      }
    } catch (e) {
      if (!this.warned) BdApi.Logger.warn(NAME, "tick failed", e);
      this.warned = true;
    } finally {
      this.busy = false;
    }
  }
  restore(ids) {
    if (!ids.length) return;
    const conn = this.voice?.connection();
    if (!conn) return;
    for (const id of ids) {
      try {
        conn.setLocalVolume(id, this.voice.discordVolume(id));
      } catch (e) {
        BdApi.Logger.warn(NAME, "restore failed", id, e);
      }
    }
  }
  row(v) {
    return {
      "in dB": fmtDb2(v.inDb),
      "gain dB": fmtDb2(v.gainDb),
      volume: v.volume === null ? "Discord" : v.volume.toFixed(1),
      speaking: v.speaking,
      excluded: v.excluded
    };
  }
  printStatus() {
    const s = this.ctl.current;
    console.log(`[SoundSync] ${s.enabled ? "ON" : "OFF"}, target ${s.targetDb} dB, boost \u2264 ${s.maxBoostDb} dB, cut \u2264 ${s.maxCutDb} dB`);
    console.table(Object.fromEntries(this.views.map((v) => [this.voice.name(v.id), this.row(v)])));
  }
  // ---- settings ----
  loadSettings() {
    const saved = BdApi.Data.load(NAME, "settings") ?? {};
    const kept = saved.version === SETTINGS_VERSION ? saved : { enabled: saved.enabled, excluded: saved.excluded };
    const out = { ...DEFAULT_DESKTOP_SETTINGS };
    for (const [k, v] of Object.entries(kept)) if (v !== void 0 && k in out) out[k] = v;
    out.levelIsPostVolume = DEFAULT_DESKTOP_SETTINGS.levelIsPostVolume;
    return out;
  }
  addStyle() {
    document.getElementById(STYLE_ID)?.remove();
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = CSS;
    document.head.append(style);
  }
  save() {
    this.saveTimer = null;
    BdApi.Data.save(NAME, "settings", { ...this.ctl.current, version: SETTINGS_VERSION });
  }
  update(patch) {
    const wasEnabled = this.ctl.current.enabled;
    this.ctl.setSettings(patch);
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.save(), 400);
    if (wasEnabled && !this.ctl.current.enabled) this.restore(this.ctl.releaseAll());
  }
  getSettingsPanel() {
    if (!document.getElementById(STYLE_ID)) this.addStyle();
    const dash = new Dashboard(this.host, "page");
    return dash.element;
  }
  host = {
    settings: () => this.ctl.current,
    update: (patch) => this.update(patch),
    views: () => this.views,
    name: (id) => this.voice.name(id),
    inCall: () => this.voice?.inCall() ?? false,
    resetLearning: () => this.ctl.resetLearning()
  };
};
module.exports = module.exports.default;
