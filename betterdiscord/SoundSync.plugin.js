/**
 * @name SoundSync
 * @author AdiHaim22
 * @description Automatically evens out how loud each person sounds in voice calls, on your side only. Never changes your saved Discord volumes. No audio is recorded or sent anywhere.
 * @version 0.1.1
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

// betterdiscord/src/plugin.ts
var NAME = "SoundSync";
var TICK_MS = 100;
var FORCE_EVERY_MS = 2e3;
var SETTINGS_VERSION = 2;
function fmtDb(db) {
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
  start() {
    this.voice = new DiscordVoice();
    this.ctl = new DesktopController(this.loadSettings());
    if (!this.voice.available) {
      BdApi.UI.showToast("SoundSync: Discord internals not found. This Discord version may not be supported.", { type: "error" });
      BdApi.Logger.error(NAME, "MediaEngineStore or UserStore not found");
      return;
    }
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    window.__soundsync = {
      status: () => this.printStatus(),
      debug: (on = true) => {
        this.debug = on;
        return `debug ${on ? "on" : "off"}`;
      },
      settings: () => ({ ...this.ctl.current })
    };
    BdApi.Logger.info(NAME, `started (${this.ctl.current.enabled ? "on" : "off"}, target ${this.ctl.current.targetDb} dB)`);
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.restore(this.ctl?.releaseAll() ?? []);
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
      "in dB": fmtDb(v.inDb),
      "gain dB": fmtDb(v.gainDb),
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
  update(patch) {
    const wasEnabled = this.ctl.current.enabled;
    this.ctl.setSettings(patch);
    BdApi.Data.save(NAME, "settings", { ...this.ctl.current, version: SETTINGS_VERSION });
    if (wasEnabled && !this.ctl.current.enabled) this.restore(this.ctl.releaseAll());
  }
  getSettingsPanel() {
    const root = document.createElement("div");
    root.style.cssText = "color:var(--text-normal);display:flex;flex-direction:column;gap:14px;font-size:14px";
    const toggle = (label, checked, onChange) => {
      const l = document.createElement("label");
      l.style.cssText = "display:flex;align-items:center;gap:8px;cursor:pointer";
      const c = document.createElement("input");
      c.type = "checkbox";
      c.checked = checked;
      c.onchange = () => onChange(c.checked);
      l.append(c, label);
      return l;
    };
    const slider = (label, min, max, value, unit, onChange) => {
      const wrap = document.createElement("div");
      const head = document.createElement("div");
      head.style.cssText = "display:flex;justify-content:space-between;margin-bottom:4px";
      const val = document.createElement("span");
      val.textContent = `${value} ${unit}`;
      head.append(label, val);
      const r = document.createElement("input");
      r.type = "range";
      r.min = String(min);
      r.max = String(max);
      r.step = "1";
      r.value = String(value);
      r.style.width = "100%";
      r.oninput = () => {
        val.textContent = `${r.value} ${unit}`;
        onChange(Number(r.value));
      };
      wrap.append(head, r);
      return wrap;
    };
    const note = document.createElement("div");
    note.style.cssText = "color:var(--text-muted);font-size:12px;line-height:1.4";
    note.textContent = "Evens out how loud each person sounds, on your side only. Changes are applied to the call only and never saved to your Discord volume sliders; turning SoundSync off gives everyone their slider volume back.";
    const choice = (label, options, value, onChange) => {
      const l = document.createElement("label");
      l.style.cssText = "display:flex;justify-content:space-between;align-items:center;gap:8px";
      const sel = document.createElement("select");
      sel.style.cssText = "padding:4px 8px;border-radius:4px;background:var(--input-background,#1e1f22);color:var(--text-normal);border:0";
      for (const [v, text] of options) sel.add(new Option(text, v, false, v === value));
      sel.onchange = () => onChange(sel.value);
      l.append(label, sel);
      return l;
    };
    const s = this.ctl.current;
    root.append(
      toggle("Enabled", s.enabled, (on) => this.update({ enabled: on })),
      slider("Target level (higher = everyone louder)", -30, 0, s.targetDb, "dB", (v) => this.update({ targetDb: v })),
      choice(
        "Reaction speed (Smooth = fewer jumps, slower to adapt)",
        Object.entries(SMOOTHING).map(([id, p]) => [id, p.label]),
        s.smoothing,
        (v) => this.update({ smoothing: v })
      ),
      slider("Max boost (Discord allows up to +6)", 0, 6, s.maxBoostDb, "dB", (v) => this.update({ maxBoostDb: v })),
      slider("Max cut", 0, 30, s.maxCutDb, "dB", (v) => this.update({ maxCutDb: v }))
    );
    const resetBtn = document.createElement("button");
    resetBtn.textContent = "Reset learned levels";
    resetBtn.style.cssText = "align-self:flex-start;padding:6px 12px;border-radius:4px;border:0;cursor:pointer;background:var(--button-secondary-background,#4e5058);color:#fff";
    resetBtn.onclick = () => this.ctl.resetLearning();
    root.append(resetBtn);
    const table = document.createElement("table");
    table.style.cssText = "width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums";
    const render = () => {
      if (!root.isConnected && rendered) return clearInterval(liveTimer);
      rendered = true;
      const excluded = new Set(this.ctl.current.excluded);
      table.replaceChildren();
      const head = table.insertRow();
      for (const h of ["Name", "Level", "Correction", "Auto"]) {
        const th = document.createElement("th");
        th.textContent = h;
        th.style.cssText = "text-align:left;padding:4px;color:var(--text-muted);font-weight:600";
        head.append(th);
      }
      if (!this.views.length) {
        const r = table.insertRow().insertCell();
        r.colSpan = 4;
        r.style.cssText = "padding:8px 4px;color:var(--text-muted)";
        r.textContent = "Join a voice channel to see participants.";
        return;
      }
      for (const v of this.views) {
        const row = table.insertRow();
        const cells = [
          `${v.speaking ? "\u25CF " : ""}${this.voice.name(v.id)}`,
          `${fmtDb(v.inDb)} dB`,
          v.volume === null ? "off" : `${fmtDb(v.gainDb)} dB`
        ];
        for (const text of cells) {
          const c2 = row.insertCell();
          c2.textContent = text;
          c2.style.padding = "4px";
        }
        const c = row.insertCell();
        const box = document.createElement("input");
        box.type = "checkbox";
        box.checked = !excluded.has(v.id);
        box.title = "Uncheck to leave this person at their Discord volume";
        box.onchange = () => {
          const set = new Set(this.ctl.current.excluded);
          if (box.checked) set.delete(v.id);
          else set.add(v.id);
          this.update({ excluded: [...set] });
        };
        c.append(box);
      }
    };
    let rendered = false;
    const liveTimer = setInterval(render, 500);
    render();
    root.append(table, note);
    return root;
  }
};
module.exports = module.exports.default;
