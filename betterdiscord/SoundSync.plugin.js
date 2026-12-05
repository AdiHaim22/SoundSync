/**
 * @name SoundSync
 * @author AdiHaim22
 * @description Automatically evens out how loud each person sounds in voice calls, on your side only. Never changes your saved Discord volumes. No audio is recorded or sent anywhere.
 * @version 0.4.0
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
var DEFAULT_PROFILES = [
  { name: "Gaming", targetDb: -10, smoothing: "fast", maxBoostDb: 6, maxCutDb: 15 },
  { name: "Chill", targetDb: -14, smoothing: "smooth", maxBoostDb: 6, maxCutDb: 12 },
  { name: "Movie night", targetDb: -18, smoothing: "smooth", maxBoostDb: 4, maxCutDb: 18 }
];
var MAX_PROFILES = 8;
function activeProfile(s) {
  return s.profiles.find(
    (p) => p.targetDb === s.targetDb && p.smoothing === s.smoothing && p.maxBoostDb === s.maxBoostDb && p.maxCutDb === s.maxCutDb
  );
}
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
  trims: {},
  manual: {},
  silenced: [],
  profiles: DEFAULT_PROFILES,
  levelIsPostVolume: false
};
var TARGET_RANGE_DB = { min: -30, max: 0 };
var TRIM_RANGE_DB = 6;
var SNOWFLAKE = /^\d{17,20}$/;
var clampNum = (v, min, max, fallback) => typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
function sanitizeDesktopSettings(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const d = DEFAULT_DESKTOP_SETTINGS;
  const trims = {};
  if (r.trims && typeof r.trims === "object") {
    for (const [id, v] of Object.entries(r.trims)) {
      const t = clampNum(v, -TRIM_RANGE_DB, TRIM_RANGE_DB, 0);
      if (SNOWFLAKE.test(id) && t !== 0) trims[id] = t;
    }
  }
  const manual = {};
  if (r.manual && typeof r.manual === "object") {
    for (const [id, v] of Object.entries(r.manual)) {
      if (SNOWFLAKE.test(id) && typeof v === "number" && Number.isFinite(v)) manual[id] = clampNum(v, 0, MAX_VOLUME, 100);
    }
  }
  const ids = (v) => Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === "string" && SNOWFLAKE.test(x)))] : [];
  const smoothingOf = (v, fallback) => typeof v === "string" && v in SMOOTHING ? v : fallback;
  let profiles = d.profiles;
  if (Array.isArray(r.profiles)) {
    profiles = r.profiles.filter((p) => !!p && typeof p === "object" && typeof p.name === "string").slice(0, MAX_PROFILES).map((p) => ({
      name: String(p.name).trim().slice(0, 24) || "Profile",
      targetDb: clampNum(p.targetDb, TARGET_RANGE_DB.min, TARGET_RANGE_DB.max, d.targetDb),
      smoothing: smoothingOf(p.smoothing, d.smoothing),
      maxBoostDb: clampNum(p.maxBoostDb, 0, 6, d.maxBoostDb),
      maxCutDb: clampNum(p.maxCutDb, 0, 30, d.maxCutDb)
    }));
  }
  return {
    enabled: typeof r.enabled === "boolean" ? r.enabled : d.enabled,
    targetDb: clampNum(r.targetDb, TARGET_RANGE_DB.min, TARGET_RANGE_DB.max, d.targetDb),
    maxBoostDb: clampNum(r.maxBoostDb, 0, 6, d.maxBoostDb),
    maxCutDb: clampNum(r.maxCutDb, 0, 30, d.maxCutDb),
    smoothing: smoothingOf(r.smoothing, d.smoothing),
    excluded: ids(r.excluded),
    trims,
    manual,
    silenced: ids(r.silenced),
    profiles,
    levelIsPostVolume: d.levelIsPostVolume
  };
}
function userMode(s, id) {
  if (s.silenced.includes(id)) return "silenced";
  if (id in s.manual) return "manual";
  return "auto";
}
function modePatch(s, id, mode, manualVolume) {
  const manual = { ...s.manual };
  const silenced = new Set(s.silenced);
  if (mode === "auto") {
    delete manual[id];
    silenced.delete(id);
  } else if (mode === "manual") {
    const v = manualVolume ?? manual[id] ?? UNITY_VOLUME;
    manual[id] = Math.max(0, Math.min(MAX_VOLUME, Math.round(Number.isFinite(v) ? v : UNITY_VOLUME)));
    silenced.delete(id);
  } else {
    silenced.add(id);
  }
  return { manual, silenced: [...silenced] };
}
function profilePatch(p) {
  return { targetDb: p.targetDb, smoothing: p.smoothing, maxBoostDb: p.maxBoostDb, maxCutDb: p.maxCutDb };
}
function saveProfileAs(s, name) {
  const n = name.trim().slice(0, 24);
  if (!n) return null;
  const p = { name: n, targetDb: s.targetDb, smoothing: s.smoothing, maxBoostDb: s.maxBoostDb, maxCutDb: s.maxCutDb };
  const i = s.profiles.findIndex((x) => x.name.toLowerCase() === n.toLowerCase());
  if (i >= 0) return s.profiles.map((x, j) => j === i ? p : x);
  if (s.profiles.length >= MAX_PROFILES) return null;
  return [...s.profiles, p];
}
function deleteProfileNamed(s, name) {
  return s.profiles.filter((p) => p.name !== name);
}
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
  /** Users Discord has reported as speaking at least once: only then is its "not speaking" trusted. */
  vadSeen = /* @__PURE__ */ new Set();
  constructor(settings = {}) {
    this.settings = sanitizeDesktopSettings({ ...DEFAULT_DESKTOP_SETTINGS, ...settings });
    if (settings.levelIsPostVolume !== void 0) this.settings.levelIsPostVolume = settings.levelIsPostVolume;
    this.normalizer = new Normalizer(normalizerConfigFor(this.settings));
  }
  get current() {
    return this.settings;
  }
  setSettings(patch) {
    this.settings = sanitizeDesktopSettings({ ...this.settings, ...patch, levelIsPostVolume: void 0 });
    if (patch.levelIsPostVolume !== void 0) this.settings.levelIsPostVolume = patch.levelIsPostVolume;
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
  /** Forget what was learned about one person (e.g. after a shout or a noise burst). */
  resetUser(id) {
    this.normalizer.remove(id);
  }
  /**
   * One tick. `force` resends every controlled volume, in case Discord reapplied
   * its own value (slider moved, reconnect).
   */
  step(readings, dtMs, force = false) {
    const s = this.settings;
    const excluded = new Set(s.excluded);
    const maxGainDb = Math.min(s.maxBoostDb, volumeToDb(MAX_VOLUME));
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
      if (r.discordSpeaking) this.vadSeen.add(r.id);
      const voiced = !(r.discordSpeaking === false && this.vadSeen.has(r.id));
      const amp = voiced && inDb > SILENCE_DB ? dbToLinear(inDb) : 0;
      const trimDb = s.trims[r.id] ?? 0;
      this.normalizer.setOverrides(r.id, trimDb ? { targetDb: s.targetDb + trimDb } : null);
      const gainDb = this.normalizer.processStats(r.id, { meanSquare: amp * amp, peak: amp, frames });
      const st = this.normalizer.state(r.id);
      const speaking = st?.active ?? false;
      const mode = userMode(s, r.id);
      const control = s.enabled && !isExcluded && !r.muted;
      if (control) {
        const volume = mode === "silenced" ? 0 : mode === "manual" ? s.manual[r.id] : dbToVolume(gainDb);
        const moved = ours === void 0 || (volume === 0 || ours === 0 ? volume !== ours : Math.abs(volumeToDb(volume) - volumeToDb(ours)) >= RESEND_THRESHOLD_DB);
        if (force || moved) {
          this.applied.set(r.id, volume);
          result.set.push({ id: r.id, volume });
        }
      } else if (ours !== void 0) {
        this.applied.delete(r.id);
        result.restore.push(r.id);
      }
      let status;
      if (r.muted) status = "muted";
      else if (isExcluded) status = "excluded";
      else if (!s.enabled) status = "off";
      else if (mode === "silenced") status = "silenced";
      else if (mode === "manual") status = "manual";
      else if (st?.speechDb == null) status = "learning";
      else if (st.gainDb >= maxGainDb - 0.5 || st.gainDb <= -s.maxCutDb + 0.5) status = "limit";
      else status = "balancing";
      result.views.push({
        id: r.id,
        measuredDb,
        inDb,
        gainDb,
        volume: this.applied.get(r.id) ?? null,
        speaking,
        excluded: isExcluded,
        status,
        trimDb,
        mode,
        manualVolume: mode === "manual" ? s.manual[r.id] : null
      });
    }
    for (const id of this.applied.keys()) if (!present.has(id)) this.applied.delete(id);
    for (const id of this.normalizer.ids()) if (!present.has(id)) this.normalizer.remove(id);
    for (const id of this.vadSeen) if (!present.has(id)) this.vadSeen.delete(id);
    return result;
  }
};

// betterdiscord/src/discord.ts
var DiscordVoice = class {
  media = BdApi.Webpack.getStore("MediaEngineStore");
  users = BdApi.Webpack.getStore("UserStore");
  channel = BdApi.Webpack.getStore("SelectedChannelStore");
  speaking = BdApi.Webpack.getStore("SpeakingStore");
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
  /** Discord's own voice activity, or undefined if the store isn't available. */
  isSpeaking(userId) {
    const v = this.speaking?.isSpeaking?.(userId);
    return typeof v === "boolean" ? v : void 0;
  }
  /**
   * Calls `fn` when Discord's media state changes (a slider moved, someone
   * joined, volumes were reapplied). Returns a function that unsubscribes.
   */
  onMediaChange(fn) {
    const store = this.media;
    if (!store?.addChangeListener) return () => {
    };
    store.addChangeListener(fn);
    return () => store.removeChangeListener?.(fn);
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
        muted: this.isLocalMuted(id),
        discordSpeaking: this.isSpeaking(id)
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
var SPEAKER_HOLD_MS = 4e3;
var RESORT_MS = 1e3;
var ATTACH_GRACE_MS = 1e4;
var targetToPercent = (db) => Math.round((db - TARGET_MIN_DB) / (TARGET_MAX_DB - TARGET_MIN_DB) * 100);
var percentToTarget = (p) => Math.round(TARGET_MIN_DB + p / 100 * (TARGET_MAX_DB - TARGET_MIN_DB));
function fmtDb(db) {
  if (!Number.isFinite(db) || db <= -100) return "\u2013";
  const r = Math.round(db * 10) / 10;
  return `${r > 0 ? "+" : ""}${r.toFixed(1)}`;
}
var meterPct = (db) => Math.max(0, Math.min(100, (db - METER_FLOOR_DB) / -METER_FLOOR_DB * 100));
var STATUS_TEXT = {
  balancing: "",
  learning: "learning\u2026",
  limit: "",
  off: "off",
  excluded: "excluded",
  muted: "muted",
  manual: "",
  silenced: "silenced"
};
var STATUS_HINT = {
  balancing: "Being balanced",
  learning: "Not heard enough speech yet. The correction starts after a few seconds of talking.",
  limit: "At the limit: the correction is as large as your Max boost / Max cut allow.",
  off: "SoundSync is off: Discord volume in use",
  excluded: "Auto-balance is off for this person: Discord volume in use",
  muted: "Muted in Discord: left alone",
  manual: "Fixed volume set by you (click the name to change)",
  silenced: "Silenced by SoundSync for this call (click the name to change)"
};
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== void 0) e.textContent = text;
  return e;
}
var STYLE_ID = "soundsync-style";
var CSS = `
.ss-root,.ss-vbtn{--ss-bg:var(--background-floating,#11141c);--ss-bg2:var(--background-secondary,#191d27);
  --ss-surface:var(--background-modifier-hover,#1c2030);--ss-line:var(--background-modifier-accent,#292d38);
  --ss-accent:var(--brand-500,var(--brand-experiment,#6366f1));--ss-text:var(--text-normal,#e2e8f0);
  --ss-text2:var(--interactive-normal,#a8adc2);--ss-muted:var(--text-muted,#8b93a7);--ss-ok:var(--status-positive,#34d399);
  --ss-warn:var(--status-warning,#fbbf24);--ss-track:var(--background-modifier-active,#2a2f3d);--ss-in:var(--text-muted,#5b6175)}
.ss-root{color:var(--ss-text);font:13px/1.4 var(--font-primary,'gg sans','Segoe UI',system-ui,sans-serif);display:flex;flex-direction:column;gap:12px}
.ss-root *{box-sizing:border-box}
.ss-page{background:var(--ss-bg);border:1px solid var(--ss-line);border-radius:12px;padding:16px}
.ss-compact{background:var(--ss-bg);border:1px solid var(--ss-line);border-radius:12px;padding:12px;width:360px;
  box-shadow:var(--elevation-high,0 12px 40px rgb(0 0 0/.5));gap:10px}
.ss-root:focus{outline:none}
.ss-head{display:flex;align-items:center;gap:10px}
.ss-logo{width:28px;height:28px;border-radius:7px;background:#11141c;border:1px solid #292d38;display:grid;
  grid-auto-flow:column;align-items:end;justify-content:center;gap:2px;padding:6px 5px;flex:none}
.ss-logo i{display:block;width:3px;border-radius:2px;background:#6366f1;height:10px}
.ss-logo i:last-child{background:#34d399}
.ss-title{font-weight:600;font-size:15px}
.ss-sub{color:var(--ss-muted);font-size:12px}
.ss-grow{flex:1;min-width:0}
.ss-switch{position:relative;width:38px;height:22px;border-radius:11px;background:var(--ss-track);border:0;cursor:pointer;transition:background .15s;flex:none}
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
.ss-seg{display:flex;background:var(--ss-bg2);border:1px solid var(--ss-line);border-radius:8px;padding:2px;gap:2px}
.ss-seg button{flex:1;border:0;background:none;color:var(--ss-text2);padding:5px 0;border-radius:6px;cursor:pointer;font:inherit}
.ss-seg button[aria-pressed=true]{background:var(--ss-accent);color:#fff}
.ss-stats{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
.ss-stat{background:var(--ss-bg2);border:1px solid var(--ss-line);border-radius:10px;padding:8px 10px}
.ss-stat b{display:block;font-size:18px;font-weight:600;font-variant-numeric:tabular-nums}
.ss-list{display:flex;flex-direction:column;gap:2px;max-height:340px;overflow-y:auto}
.ss-compact .ss-list{max-height:280px}
.ss-row{display:grid;grid-template-columns:minmax(0,1fr) 84px 72px 30px;align-items:center;gap:8px;padding:6px 8px;border-radius:8px}
.ss-row:hover,.ss-row.ss-open{background:var(--ss-surface)}
.ss-row.ss-off .ss-nm,.ss-row.ss-off .ss-gain{color:var(--ss-muted)}
.ss-name{display:flex;align-items:center;gap:6px;min-width:0;white-space:nowrap;border:0;background:none;color:inherit;font:inherit;padding:0;cursor:pointer;text-align:left}
.ss-nm{overflow:hidden;text-overflow:ellipsis}
.ss-trimtag{color:var(--ss-accent);font-size:11px;flex:none}
.ss-dot{width:7px;height:7px;border-radius:50%;background:transparent;flex:none}
.ss-dot.on{background:var(--ss-ok)}
.ss-meters{display:flex;flex-direction:column;gap:3px}
.ss-meter{height:4px;border-radius:2px;background:var(--ss-track);overflow:hidden}
.ss-meter i{display:block;height:100%;width:0;border-radius:2px;background:var(--ss-in)}
.ss-meter.out i{background:var(--ss-accent)}
.ss-gain{text-align:right;font-variant-numeric:tabular-nums;font-size:12px;white-space:nowrap}
.ss-gain.up{color:var(--ss-ok)}.ss-gain.down{color:var(--ss-warn)}
.ss-colhead{display:grid;grid-template-columns:minmax(0,1fr) 84px 72px 30px;gap:8px;padding:0 8px;color:var(--ss-muted);font-size:11px}
.ss-colhead span:nth-child(3){text-align:right}
.ss-detail{display:none;flex-direction:column;gap:8px;margin:0 8px 6px;padding:10px 12px;border-radius:8px;background:var(--ss-bg2);border:1px solid var(--ss-line)}
.ss-detail.ss-show{display:flex}
.ss-detail-part{display:flex;flex-direction:column;gap:8px}
.ss-detail-actions{display:flex;gap:8px;flex-wrap:wrap}
.ss-empty{color:var(--ss-muted);padding:14px 8px;text-align:center}
.ss-legend{display:flex;gap:12px;color:var(--ss-muted);font-size:11px;align-items:center}
.ss-legend i{display:inline-block;width:10px;height:4px;border-radius:2px;margin-right:4px;vertical-align:middle;background:var(--ss-in)}
.ss-legend i.out{background:var(--ss-accent)}
.ss-hint{display:flex;gap:8px;align-items:flex-start;background:var(--ss-bg2);border:1px solid var(--ss-line);border-radius:8px;padding:8px 10px;color:var(--ss-text2);font-size:12px;line-height:1.45}
.ss-hint button{border:0;background:none;color:var(--ss-muted);cursor:pointer;font-size:14px;line-height:1;padding:0}
.ss-details summary{cursor:pointer;color:var(--ss-text2);list-style:none}
.ss-details summary::before{content:'\u25B8 '}
.ss-details[open] summary::before{content:'\u25BE '}
.ss-details>div{display:flex;flex-direction:column;gap:12px;margin-top:10px}
.ss-btn{align-self:flex-start;border:1px solid var(--ss-line);background:var(--ss-bg2);color:var(--ss-text);padding:5px 10px;border-radius:8px;cursor:pointer;font:inherit;font-size:12px}
.ss-btn:hover{border-color:var(--ss-accent)}
.ss-note{color:var(--ss-muted);font-size:12px;line-height:1.45}
.ss-root :focus-visible{outline:2px solid var(--ss-accent);outline-offset:1px}
.ss-vbtn{position:relative;display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;border:0;border-radius:4px;background:none;cursor:pointer;flex:none;padding:0}
.ss-vbtn:hover{background:var(--background-modifier-hover,rgb(255 255 255/.06))}
.ss-vbtn .ss-logo{width:20px;height:20px;padding:4px 3px;gap:1.5px;border-radius:5px}
.ss-vbtn .ss-logo i{width:2px;height:8px}
.ss-vbtn.ss-disabled .ss-logo i{background:#5b6175}
.ss-vbtn.ss-active::after{content:'';position:absolute;right:3px;top:3px;width:6px;height:6px;border-radius:50%;background:#34d399;box-shadow:0 0 0 2px var(--background-secondary-alt,#232428)}
.ss-vbtn.ss-floating{position:fixed;left:12px;bottom:120px;z-index:1000;width:36px;height:36px;border-radius:10px;background:#11141c;border:1px solid #292d38}
.ss-pop{position:fixed;z-index:1001}
.ss-chips{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.ss-chip{display:inline-flex;align-items:center;gap:4px;border:1px solid var(--ss-line);background:var(--ss-bg2);color:var(--ss-text2);
  border-radius:999px;padding:3px 10px;cursor:pointer;font:inherit;font-size:12px}
.ss-chip:hover{border-color:var(--ss-accent)}
.ss-chip.on{background:var(--ss-accent);border-color:var(--ss-accent);color:#fff}
.ss-chip .ss-x{opacity:0;border:0;background:none;color:inherit;cursor:pointer;padding:0 0 0 2px;font-size:13px;line-height:1}
.ss-chip:hover .ss-x,.ss-chip .ss-x:focus-visible{opacity:.8}
.ss-chip.ss-add{border-style:dashed}
.ss-save{display:flex;gap:6px}
.ss-save input{flex:1;min-width:0;background:var(--ss-bg2);border:1px solid var(--ss-line);border-radius:8px;color:var(--ss-text);padding:4px 8px;font:inherit;font-size:12px}
.ss-headbtn{border:0;background:none;color:var(--ss-muted);cursor:pointer;width:26px;height:26px;border-radius:6px;display:grid;place-items:center;flex:none;padding:0}
.ss-headbtn:hover{background:var(--ss-surface);color:var(--ss-text)}
.ss-headbtn[aria-pressed=true]{color:var(--ss-accent)}
.ss-headbtn svg{width:16px;height:16px}
.ss-compact .ss-head{cursor:grab;user-select:none}
.ss-dragging .ss-head{cursor:grabbing}
.ss-detail .ss-seg button{padding:3px 0;font-size:12px}
@media (prefers-reduced-motion:reduce){.ss-switch,.ss-switch::after{transition:none}}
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
  b.type = "button";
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
function trimText(db) {
  return db === 0 ? "Same as everyone" : `${db > 0 ? "+" : ""}${db} dB ${db > 0 ? "louder" : "quieter"}`;
}
var Dashboard = class {
  constructor(host, mode) {
    this.host = host;
    this.mode = mode;
    this.element = this.build();
    this.untrack = host.track(this);
    this.refresh();
    this.timer = setInterval(() => {
      const connected = this.element.isConnected;
      if (connected) this.wasConnected = true;
      else if (this.wasConnected || performance.now() - this.created > ATTACH_GRACE_MS) return this.destroy();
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
  created = performance.now();
  wasConnected = false;
  lastSpoke = /* @__PURE__ */ new Map();
  order = [];
  lastSort = 0;
  openId = null;
  /** True while the pointer is over the list: keep the order still so clicks land where aimed. */
  hovering = false;
  untrack;
  /** Header row: the floating panel adds its pin button here and uses it as a drag handle. */
  head;
  chips;
  advRefs = [];
  destroy() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.untrack();
  }
  build() {
    const s = this.host.settings();
    const root = el("div", `ss-root ss-${this.mode}`);
    const head = el("div", "ss-head");
    this.head = head;
    const titles = el("div", "ss-grow");
    titles.append(el("div", "ss-title", "SoundSync"));
    this.sub = el("div", "ss-sub");
    this.sub.setAttribute("aria-live", "polite");
    titles.append(this.sub);
    this.power = switchButton(s.enabled, "SoundSync on/off", (on) => this.host.update({ enabled: on }));
    head.append(logo(), titles, this.power);
    root.append(head);
    if (this.mode === "compact" && !this.host.loadUi().hintSeen) {
      const hint = el("div", "ss-hint");
      const text = el(
        "span",
        void 0,
        "SoundSync learns each person while they talk, so corrections appear after a few seconds. Your Discord volume sliders are never changed. Click a name for personal settings."
      );
      const close = el("button", void 0, "\xD7");
      close.setAttribute("aria-label", "Dismiss");
      close.onclick = () => {
        hint.remove();
        this.host.saveUi({ ...this.host.loadUi(), hintSeen: true });
      };
      hint.append(text, close);
      root.append(hint);
    }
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
    tr.setAttribute("aria-label", "Target volume");
    tr.oninput = () => {
      tv.textContent = `${tr.value}%`;
      this.host.update({ targetDb: percentToTarget(Number(tr.value)) });
    };
    this.targetRange = tr;
    this.targetValue = tv;
    target.append(tl, tr);
    root.append(target);
    const profiles = el("div");
    profiles.append(el("div", "ss-label", "Profiles"));
    this.chips = el("div", "ss-chips");
    profiles.append(this.chips);
    root.append(profiles);
    this.renderChips();
    const speed = el("div");
    speed.append(el("div", "ss-label", "Reaction speed"));
    const seg = el("div", "ss-seg");
    seg.setAttribute("role", "group");
    seg.setAttribute("aria-label", "Reaction speed");
    for (const [id, p] of Object.entries(SMOOTHING)) {
      const b = el("button", void 0, p.label);
      b.type = "button";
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
    this.list.onmouseenter = () => this.hovering = true;
    this.list.onmouseleave = () => this.hovering = false;
    this.empty = el("div", "ss-empty", "Join a voice channel to see who is in the call.");
    root.append(colhead, this.list, this.empty);
    if (this.mode === "compact") root.append(this.advanced());
    if (this.mode === "page") {
      const legend = el("div", "ss-legend");
      const a = el("span");
      a.append(el("i"), "Incoming level");
      const b = el("span");
      b.append(el("i", "out"), "What you hear");
      legend.append(a, b, el("span", void 0, "Click a name for personal settings."));
      root.append(legend);
      root.append(this.advanced());
      root.append(
        el(
          "div",
          "ss-note",
          "Evens out how loud each person sounds, on your side only. Changes apply to the call only and never touch your saved Discord volume sliders; turning SoundSync off gives everyone their slider volume back. During a call, open the small panel with the SoundSync button next to Voice Connected, or Ctrl+Alt+S. Right-click a person for a quick Auto-balance switch."
        )
      );
    }
    return root;
  }
  advanced() {
    const s = this.host.settings();
    const adv = el("details", "ss-details");
    adv.append(el("summary", void 0, this.mode === "page" ? "Advanced" : "More settings"));
    const body = el("div");
    body.append(
      this.slider("Max boost", 0, 6, s.maxBoostDb, "dB", "Discord allows up to +6 dB per person.", (v) => this.host.update({ maxBoostDb: v }), (x) => x.maxBoostDb),
      this.slider("Max cut", 0, 30, s.maxCutDb, "dB", "How far a loud person can be turned down.", (v) => this.host.update({ maxCutDb: v }), (x) => x.maxCutDb)
    );
    const reset = el("button", "ss-btn", "Reset learned levels");
    reset.type = "button";
    reset.title = "Forget what was learned about everyone; SoundSync relearns as people talk";
    reset.onclick = () => this.host.resetLearning();
    body.append(reset);
    adv.append(body);
    return adv;
  }
  renderChips() {
    const s = this.host.settings();
    const active = activeProfile(s);
    this.chips.replaceChildren();
    for (const p of s.profiles) {
      const chip = el("button", `ss-chip${p === active ? " on" : ""}`);
      chip.type = "button";
      chip.title = `Target ${targetToPercent(p.targetDb)}%, ${SMOOTHING[p.smoothing].label}, boost ${p.maxBoostDb} dB, cut ${p.maxCutDb} dB`;
      chip.setAttribute("aria-pressed", String(p === active));
      chip.append(p.name);
      const x = el("span", "ss-x", "\xD7");
      x.setAttribute("role", "button");
      x.setAttribute("aria-label", `Delete profile ${p.name}`);
      x.title = "Delete profile";
      x.onclick = (e) => {
        e.stopPropagation();
        this.host.deleteProfile(p.name);
        this.renderChips();
      };
      chip.append(x);
      chip.onclick = () => {
        this.host.applyProfile(p);
        this.renderChips();
        this.syncControls();
      };
      this.chips.append(chip);
    }
    if (s.profiles.length < MAX_PROFILES) {
      const add = el("button", "ss-chip ss-add", "+ Save current");
      add.type = "button";
      add.title = "Save the current target, reaction speed and limits as a profile";
      add.onclick = () => {
        const form = el("div", "ss-save");
        const input = el("input");
        input.placeholder = "Profile name";
        input.maxLength = 24;
        const ok = el("button", "ss-btn", "Save");
        ok.type = "button";
        const cancel = el("button", "ss-btn", "Cancel");
        cancel.type = "button";
        const submit = () => {
          const name = input.value.trim();
          if (!name) return input.focus();
          if (this.host.saveProfile(name)) this.renderChips();
        };
        ok.onclick = submit;
        cancel.onclick = () => this.renderChips();
        input.onkeydown = (e) => {
          e.stopPropagation();
          if (e.key === "Enter") submit();
          if (e.key === "Escape") this.renderChips();
        };
        form.append(input, ok, cancel);
        add.replaceWith(form);
        input.focus();
      };
      this.chips.append(add);
    }
  }
  slider(label, min, max, value, unit, hint, onChange, get) {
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
    r.setAttribute("aria-label", label);
    r.oninput = () => {
      v.textContent = `${r.value} ${unit}`;
      onChange(Number(r.value));
    };
    wrap.append(l, r, el("div", "ss-note", hint));
    if (get) this.advRefs.push({ range: r, value: v, unit, get });
    return wrap;
  }
  makeRow(id) {
    const row = el("div", "ss-row");
    const name = el("button", "ss-name");
    name.type = "button";
    name.setAttribute("aria-expanded", "false");
    const dot = el("span", "ss-dot");
    const trimTag = el("span", "ss-trimtag");
    const label = el("span", "ss-nm");
    name.append(dot, label, trimTag);
    const meters = el("div", "ss-meters");
    const inM = el("div", "ss-meter");
    const outM = el("div", "ss-meter out");
    for (const [m, title] of [
      [inM, "Incoming level"],
      [outM, "What you hear"]
    ]) {
      m.setAttribute("role", "meter");
      m.setAttribute("aria-label", title);
      m.setAttribute("aria-valuemin", "0");
      m.setAttribute("aria-valuemax", "100");
      m.title = title;
    }
    const inBar = el("i");
    const outBar = el("i");
    inM.append(inBar);
    outM.append(outBar);
    meters.append(inM, outM);
    const gain = el("div", "ss-gain");
    const auto = switchButton(true, "Auto-balance", (on) => this.host.setAuto(id, on), true);
    row.append(name, meters, gain, auto);
    const detail = el("div", "ss-detail");
    const tl = el("div", "ss-label");
    const trimValue = el("span");
    tl.append(el("span", void 0, "Personal target"), trimValue);
    const trimRange = el("input", "ss-range");
    trimRange.type = "range";
    trimRange.min = String(-TRIM_RANGE_DB);
    trimRange.max = String(TRIM_RANGE_DB);
    trimRange.step = "1";
    trimRange.setAttribute("aria-label", "Personal target");
    trimRange.oninput = () => {
      trimValue.textContent = trimText(Number(trimRange.value));
      this.host.setTrim(id, Number(trimRange.value));
    };
    const actions = el("div", "ss-detail-actions");
    const resetTrim = el("button", "ss-btn", "Same as everyone");
    resetTrim.type = "button";
    resetTrim.onclick = () => {
      trimRange.value = "0";
      trimValue.textContent = trimText(0);
      this.host.setTrim(id, 0);
    };
    const relearn = el("button", "ss-btn", "Relearn this person");
    relearn.type = "button";
    relearn.title = "Forget what was learned, e.g. after a shout or a noise burst";
    relearn.onclick = () => this.host.resetUser(id);
    actions.append(resetTrim, relearn);
    const modeSeg = el("div", "ss-seg");
    modeSeg.setAttribute("role", "group");
    modeSeg.setAttribute("aria-label", "Mode");
    const modeButtons = [];
    const modes = [
      ["auto", "Auto", "Balanced automatically"],
      ["manual", "Manual", "A fixed volume you choose"],
      ["silenced", "Mute", "Silent for this call (SoundSync only; Discord mute is separate)"]
    ];
    for (const [mode, text, title] of modes) {
      const b = el("button", void 0, text);
      b.type = "button";
      b.title = title;
      b.onclick = () => {
        const v = this.host.views().find((x) => x.id === id);
        this.host.setMode(id, mode, mode === "manual" ? Number(manualRange.value) : void 0);
        if (v) this.applyMode(this.rows.get(id), mode);
      };
      modeButtons.push({ mode, b });
      modeSeg.append(b);
    }
    const autoPart = el("div", "ss-detail-part");
    autoPart.append(tl, trimRange, el("div", "ss-note", "Keep this person a bit louder or quieter than everyone else."), actions);
    const manualPart = el("div", "ss-detail-part");
    const ml = el("div", "ss-label");
    const manualValue = el("span", void 0, "100%");
    ml.append(el("span", void 0, "Volume"), manualValue);
    const manualRange = el("input", "ss-range");
    manualRange.type = "range";
    manualRange.min = "0";
    manualRange.max = String(MAX_VOLUME);
    manualRange.step = "5";
    manualRange.value = "100";
    manualRange.setAttribute("aria-label", "Manual volume");
    manualRange.oninput = () => {
      manualValue.textContent = `${manualRange.value}%`;
      this.host.setMode(id, "manual", Number(manualRange.value));
    };
    manualPart.append(ml, manualRange, el("div", "ss-note", "A fixed volume for this call; 100% is unchanged. Your Discord slider is not touched."));
    const silencedPart = el("div", "ss-detail-part");
    silencedPart.append(el("div", "ss-note", "Silent on your side for this call. Switch back to Auto or Manual to hear them again."));
    detail.append(modeSeg, autoPart, manualPart, silencedPart);
    name.onclick = () => {
      this.openId = this.openId === id ? null : id;
      for (const [rid, r] of this.rows) {
        const open = rid === this.openId;
        r.detail.classList.toggle("ss-show", open);
        r.row.classList.toggle("ss-open", open);
        r.name.parentElement?.setAttribute("aria-expanded", String(open));
      }
    };
    const refs = {
      row,
      detail,
      dot,
      name: label,
      trimTag,
      inMeter: inM,
      outMeter: outM,
      inBar,
      outBar,
      gain,
      auto,
      trimRange,
      trimValue,
      modeButtons,
      autoPart,
      manualPart,
      silencedPart,
      manualRange,
      manualValue,
      inDb: -120,
      outDb: -120
    };
    this.applyMode(refs, "auto");
    return refs;
  }
  applyMode(r, mode) {
    for (const { mode: m, b } of r.modeButtons) b.setAttribute("aria-pressed", String(m === mode));
    r.autoPart.style.display = mode === "auto" ? "" : "none";
    r.manualPart.style.display = mode === "manual" ? "" : "none";
    r.silencedPart.style.display = mode === "silenced" ? "" : "none";
  }
  /** Reflect settings changed elsewhere (the other view). Leaves a slider alone while it is being dragged. */
  syncControls() {
    const s = this.host.settings();
    for (const { id, b } of this.segButtons) b.setAttribute("aria-pressed", String(s.smoothing === id));
    for (const a of this.advRefs) {
      const want = a.get(s);
      if (document.activeElement !== a.range && Number(a.range.value) !== want) {
        a.range.value = String(want);
        a.value.textContent = `${want} ${a.unit}`;
      }
    }
    const active = activeProfile(s)?.name ?? null;
    const shown = this.chips.querySelector(".ss-chip.on")?.firstChild?.textContent ?? null;
    const editing = !!this.chips.querySelector("input");
    if (!editing && (active !== shown || this.chips.childElementCount !== s.profiles.length + (s.profiles.length < MAX_PROFILES ? 1 : 0)))
      this.renderChips();
    const pct = targetToPercent(s.targetDb);
    if (document.activeElement !== this.targetRange && percentToTarget(Number(this.targetRange.value)) !== s.targetDb) {
      this.targetRange.value = String(pct);
      this.targetValue.textContent = `${pct}%`;
    }
  }
  /** Recent speakers first, then by name. Re-sorted at most once a second. */
  sortOrder(views, now) {
    for (const v of views) if (v.speaking) this.lastSpoke.set(v.id, now);
    const ids = new Set(views.map((v) => v.id));
    const sameSet = this.order.length === ids.size && this.order.every((id) => ids.has(id));
    if (sameSet && (this.hovering || this.openId !== null || now - this.lastSort < RESORT_MS)) return this.order;
    this.lastSort = now;
    const recent = (id) => now - (this.lastSpoke.get(id) ?? -Infinity) < SPEAKER_HOLD_MS;
    this.order = [...ids].sort((a, b) => {
      const ra = recent(a) ? 0 : 1;
      const rb = recent(b) ? 0 : 1;
      return ra - rb || this.host.name(a).localeCompare(this.host.name(b));
    });
    return this.order;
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
    const balanced = views.filter((v) => v.volume !== null).length;
    this.sub.textContent = !inCall ? "Not in a voice call" : !s.enabled ? "Off: Discord volumes in use" : `Balancing ${balanced} of ${views.length}`;
    if (this.statIn) this.statIn.textContent = String(views.length);
    if (this.statSpeaking) this.statSpeaking.textContent = String(speaking);
    if (this.statBalanced) this.statBalanced.textContent = String(balanced);
    this.syncControls();
    const byId = new Map(views.map((v) => [v.id, v]));
    for (const id of this.sortOrder(views, now)) {
      const v = byId.get(id);
      let r = this.rows.get(id);
      if (!r) {
        r = this.makeRow(id);
        this.rows.set(id, r);
      }
      this.list.append(r.row, r.detail);
      const controlled = v.volume !== null;
      const outDb = v.inDb + (controlled ? v.gainDb : 0);
      r.inDb = Math.max(v.inDb, r.inDb - decay);
      r.outDb = Math.max(outDb, r.outDb - decay);
      const name = this.host.name(id);
      r.name.textContent = name;
      r.trimTag.textContent = v.trimDb ? `${v.trimDb > 0 ? "+" : ""}${v.trimDb}` : "";
      r.trimTag.title = v.trimDb ? `Personal target: ${trimText(v.trimDb)}` : "";
      r.dot.classList.toggle("on", v.speaking);
      const inPct = meterPct(r.inDb);
      const outPct = meterPct(r.outDb);
      r.inBar.style.width = `${inPct}%`;
      r.outBar.style.width = `${outPct}%`;
      r.inMeter.setAttribute("aria-valuenow", String(Math.round(inPct)));
      r.outMeter.setAttribute("aria-valuenow", String(Math.round(outPct)));
      const showDb = v.status === "balancing" || v.status === "limit";
      r.gain.textContent = v.status === "manual" && v.manualVolume !== null ? `${Math.round(v.manualVolume)}% fixed` : showDb ? `${fmtDb(v.gainDb)} dB${v.status === "limit" ? " \xB7 max" : ""}` : STATUS_TEXT[v.status];
      this.applyMode(r, v.mode);
      if (v.manualVolume !== null && document.activeElement !== r.manualRange) {
        r.manualRange.value = String(Math.round(v.manualVolume));
        r.manualValue.textContent = `${Math.round(v.manualVolume)}%`;
      }
      r.gain.title = STATUS_HINT[v.status];
      r.gain.className = `ss-gain${showDb && v.gainDb > 0.5 ? " up" : showDb && v.gainDb < -0.5 ? " down" : ""}`;
      r.row.classList.toggle("ss-off", !controlled);
      r.auto.setAttribute("aria-checked", String(!v.excluded));
      r.auto.title = r.auto.ariaLabel = `Auto-balance ${name}`;
      if (document.activeElement !== r.trimRange) {
        r.trimRange.value = String(v.trimDb);
        r.trimValue.textContent = trimText(v.trimDb);
      }
    }
    for (const [id, r] of this.rows) {
      if (byId.has(id)) continue;
      r.row.remove();
      r.detail.remove();
      this.rows.delete(id);
      if (this.openId === id) this.openId = null;
    }
    this.empty.style.display = views.length ? "none" : "";
  }
};

// betterdiscord/src/voicebar.ts
var CHECK_MS = 1e3;
var BUTTON_ID = "soundsync-voicebar-button";
var PIN_SVG = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M16 3a1 1 0 0 1 .7 1.7L15.4 6l2.6 4.4 1.3-.3a1 1 0 0 1 .9 1.7L16.4 15l4.3 4.3a1 1 0 0 1-1.4 1.4L15 16.4l-3.8 3.8a1 1 0 0 1-1.7-.9l.3-1.3L5.4 15.4 4.7 16.7A1 1 0 0 1 3 16l5-8.6L7.7 6A1 1 0 0 1 8 4.3 1 1 0 0 1 8.3 4h7.4z"/></svg>';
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
    const ui = host.loadUi().panel ?? {};
    this.pinned = ui.pinned === true;
    const p = ui.pos;
    if (p && Number.isFinite(p.left) && Number.isFinite(p.top)) this.pos = { left: p.left, top: p.top };
    this.timer = setInterval(() => this.sync(), CHECK_MS);
    this.sync();
  }
  host;
  button = null;
  pop = null;
  dash = null;
  timer;
  pinned = false;
  pos = null;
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
    const enabled = this.host.settings().enabled;
    const views = this.host.views();
    const balancing = views.filter((v) => v.status === "balancing" || v.status === "limit").length;
    b.classList.toggle("ss-disabled", !enabled);
    b.classList.toggle("ss-active", enabled && balancing > 0);
    b.title = !enabled ? "SoundSync: off (Ctrl+Alt+S)" : `SoundSync: balancing ${balancing} of ${views.length} (Ctrl+Alt+S)`;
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
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-label", "SoundSync");
    this.dash.element.tabIndex = -1;
    pop.append(this.dash.element);
    pop.addEventListener("mousedown", (e) => e.stopPropagation());
    this.addHeaderControls(this.dash);
    document.body.append(pop);
    this.pop = pop;
    this.place();
    this.dash.element.focus();
    this.button?.setAttribute("aria-expanded", "true");
    document.addEventListener("mousedown", this.onOutside, true);
    document.addEventListener("keydown", this.onKey, true);
  }
  close() {
    this.dash?.destroy();
    this.dash = null;
    const hadFocus = !!this.pop?.contains(document.activeElement);
    this.pop?.remove();
    this.pop = null;
    this.button?.setAttribute("aria-expanded", "false");
    if (hadFocus && this.button?.isConnected) this.button.focus();
    document.removeEventListener("mousedown", this.onOutside, true);
    document.removeEventListener("keydown", this.onKey, true);
    this.endDrag();
  }
  saveUi() {
    const ui = this.host.loadUi();
    const panel = { pinned: this.pinned };
    if (this.pos) panel.pos = this.pos;
    this.host.saveUi({ ...ui, panel });
  }
  /** Pin button, and dragging by the header (double-click it to snap back to the button). */
  addHeaderControls(dash) {
    const pin = document.createElement("button");
    pin.type = "button";
    pin.className = "ss-headbtn";
    pin.innerHTML = PIN_SVG;
    const syncPin = () => {
      pin.setAttribute("aria-pressed", String(this.pinned));
      pin.title = this.pinned ? "Pinned: stays open when you click elsewhere" : "Pin: keep open when you click elsewhere";
      pin.setAttribute("aria-label", pin.title);
    };
    syncPin();
    pin.onclick = () => {
      this.pinned = !this.pinned;
      syncPin();
      this.saveUi();
    };
    dash.head.append(pin);
    dash.head.addEventListener("mousedown", (e) => {
      if (e.button !== 0 || e.target.closest("button,input,select,a,label")) return;
      if (!this.pop) return;
      e.preventDefault();
      const r = this.pop.getBoundingClientRect();
      this.drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
      this.pop.classList.add("ss-dragging");
      document.addEventListener("mousemove", this.onDragMove, true);
      document.addEventListener("mouseup", this.onDragEnd, true);
    });
    dash.head.addEventListener("dblclick", (e) => {
      if (e.target.closest("button,input,select,a,label")) return;
      this.pos = null;
      this.saveUi();
      this.place();
    });
    dash.head.title = "Drag to move. Double-click to put it back above the button.";
  }
  drag = null;
  onDragMove = (e) => {
    if (!this.drag || !this.pop) return;
    this.pos = { left: e.clientX - this.drag.dx, top: e.clientY - this.drag.dy };
    this.place();
  };
  onDragEnd = () => {
    if (this.drag) this.saveUi();
    this.endDrag();
  };
  endDrag() {
    this.drag = null;
    this.pop?.classList.remove("ss-dragging");
    document.removeEventListener("mousemove", this.onDragMove, true);
    document.removeEventListener("mouseup", this.onDragEnd, true);
  }
  onOutside = (e) => {
    const t = e.target;
    if (this.pinned || this.pop?.contains(t) || this.button?.contains(t)) return;
    this.close();
  };
  onKey = (e) => {
    const t = e.target;
    if (e.key === "Escape" && !(t instanceof HTMLInputElement && t.type === "text" && this.pop?.contains(t))) {
      e.stopPropagation();
      this.close();
    }
  };
  /** Where the user dragged it, or above the button; always kept inside the window. */
  place() {
    if (!this.pop) return;
    const w0 = this.pop.offsetWidth || 340;
    if (this.pos) {
      this.pop.style.left = `${Math.max(8, Math.min(window.innerWidth - w0 - 8, this.pos.left))}px`;
      this.pop.style.top = `${Math.max(8, Math.min(window.innerHeight - 40, this.pos.top))}px`;
      return;
    }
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
var FORCE_MIN_GAP_MS = 300;
var FAILS_BEFORE_GIVING_UP = 30;
var SETTINGS_VERSION = 2;
function fmtDb2(db) {
  if (!Number.isFinite(db) || db <= -100) return "\u2013";
  return `${db > 0 ? "+" : ""}${db.toFixed(1)}`;
}
var isUserVolume = (node) => node?.props?.id === "user-volume";
function pathTo(node, match, depth = 0) {
  if (!node || typeof node !== "object" || depth > 10) return null;
  if (!Array.isArray(node) && match(node)) return [];
  const kids = Array.isArray(node) ? node : node.props?.children;
  if (Array.isArray(kids)) {
    for (let i = 0; i < kids.length; i++) {
      const rest = pathTo(kids[i], match, depth + 1);
      if (rest) return [{ list: kids, index: i }, ...rest];
    }
    return null;
  }
  return kids && typeof kids === "object" ? pathTo(kids, match, depth + 1) : null;
}
function findContaining(root, match) {
  const path = pathTo(root, match);
  if (!path?.length) return null;
  const last = path[path.length - 1];
  if (!match(last.list[last.index])) return last;
  return path.length >= 2 ? path[path.length - 2] : null;
}
var SoundSyncPlugin = class {
  voice;
  ctl;
  timer = null;
  busy = false;
  lastTick = 0;
  lastForce = 0;
  forceSoon = false;
  conn = null;
  views = [];
  debugOn = false;
  lastDebug = 0;
  fails = 0;
  gaveUp = false;
  voiceBar = null;
  dashboards = /* @__PURE__ */ new Set();
  saveTimer = null;
  unsubscribe = null;
  unpatchMenu = null;
  start() {
    this.voice = new DiscordVoice();
    this.ctl = new DesktopController(this.loadSettings());
    BdApi.DOM.addStyle(STYLE_ID, CSS);
    if (!this.voice.available) {
      BdApi.UI.showToast("SoundSync: Discord internals not found. This Discord version may not be supported.", { type: "error" });
      BdApi.Logger.error(NAME, "MediaEngineStore or UserStore not found");
      return;
    }
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.unsubscribe = this.voice.onMediaChange(() => {
      this.forceSoon = true;
    });
    this.voiceBar = new VoiceBar(this.host);
    this.patchUserMenu();
    document.addEventListener("keydown", this.onHotkey, true);
    BdApi.Logger.info(NAME, `started (${this.ctl.current.enabled ? "on" : "off"}). Console: BdApi.Plugins.get('SoundSync').instance.help()`);
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.unpatchMenu?.();
    this.unpatchMenu = null;
    document.removeEventListener("keydown", this.onHotkey, true);
    this.restore(this.ctl?.releaseAll() ?? []);
    this.voiceBar?.destroy();
    this.voiceBar = null;
    for (const d of [...this.dashboards]) d.destroy();
    this.dashboards.clear();
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.save();
    }
    BdApi.DOM.removeStyle(STYLE_ID);
    this.views = [];
    this.conn = null;
  }
  // ---- console helpers: BdApi.Plugins.get('SoundSync').instance.<name>() ----
  help() {
    console.log(
      [
        "SoundSync console commands (const ss = BdApi.Plugins.get('SoundSync').instance):",
        "  ss.status()      current settings and a table of everyone in the call",
        "  ss.debug()       print that table every second (ss.debug(false) to stop)",
        "  ss.open()        open or close the in-call panel (also Ctrl+Alt+S)"
      ].join("\n")
    );
  }
  status() {
    const s = this.ctl.current;
    console.log(`[SoundSync] ${s.enabled ? "ON" : "OFF"}, target ${s.targetDb} dB, boost \u2264 ${s.maxBoostDb} dB, cut \u2264 ${s.maxCutDb} dB, ${s.smoothing}`);
    console.table(Object.fromEntries(this.views.map((v) => [this.voice.name(v.id), this.row(v)])));
  }
  debug(on = true) {
    this.debugOn = on;
    return `debug ${on ? "on" : "off"}`;
  }
  open() {
    this.voiceBar?.toggle();
  }
  onHotkey = (e) => {
    if (e.ctrlKey && e.altKey && !e.shiftKey && !e.metaKey && e.code === "KeyS") {
      e.preventDefault();
      e.stopPropagation();
      if (this.voice.inCall()) this.voiceBar?.toggle();
      else BdApi.UI.showToast("SoundSync: join a voice channel first.");
    }
  };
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
        this.conn = null;
        this.fails = 0;
        return;
      }
      const newConn = conn !== this.conn;
      this.conn = conn;
      const readings = this.voice.readings(await this.voice.stats(conn));
      const force = newConn || now - this.lastForce >= FORCE_EVERY_MS || this.forceSoon && now - this.lastForce >= FORCE_MIN_GAP_MS;
      if (force) {
        this.lastForce = now;
        this.forceSoon = false;
      }
      const r = this.ctl.step(readings, dt, force);
      for (const { id, volume } of r.set) conn.setLocalVolume(id, volume);
      for (const id of r.restore) conn.setLocalVolume(id, this.voice.discordVolume(id));
      this.views = r.views;
      if (this.gaveUp) {
        this.gaveUp = false;
        BdApi.UI.showToast("SoundSync is working again.", { type: "success" });
      }
      this.fails = 0;
      if (this.debugOn && now - this.lastDebug >= 1e3) {
        this.lastDebug = now;
        this.status();
      }
    } catch (e) {
      this.fails++;
      if (this.fails === 1) BdApi.Logger.warn(NAME, "tick failed", e);
      if (this.fails === FAILS_BEFORE_GIVING_UP && !this.gaveUp) {
        this.gaveUp = true;
        this.restore(this.ctl.releaseAll());
        this.views = [];
        BdApi.UI.showToast("SoundSync can't read the call right now. Everyone is back to their Discord volume.", { type: "warning" });
      }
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
      status: v.status,
      "in dB": fmtDb2(v.inDb),
      "gain dB": fmtDb2(v.gainDb),
      "trim dB": v.trimDb,
      volume: v.volume === null ? "Discord" : v.volume.toFixed(1),
      speaking: v.speaking
    };
  }
  // ---- user context menu ----
  patchUserMenu() {
    const CM = BdApi.ContextMenu;
    if (!CM?.patch || !CM.buildItem) return;
    try {
      this.unpatchMenu = CM.patch("user-context", (tree, props) => {
        try {
          const id = props?.user?.id;
          if (this.debugOn) BdApi.Logger.info(NAME, "user-context menu", { id, keys: Object.keys(props ?? {}) });
          if (!id) return;
          const v = this.views.find((x) => x.id === id);
          if (!v) return;
          const auto = !this.ctl.current.excluded.includes(id);
          const detail = v.volume === null ? v.status : `${fmtDb2(v.gainDb)} dB`;
          const group = CM.buildItem({
            type: "group",
            items: [
              {
                type: "toggle",
                id: "soundsync-auto",
                label: `SoundSync auto-balance (${detail})`,
                checked: auto,
                // Flip the current state (the menu may have been open for a while).
                action: () => this.setAuto(id, this.ctl.current.excluded.includes(id))
              }
            ]
          });
          const spot = findContaining(tree, isUserVolume);
          if (spot) spot.list.splice(spot.index + 1, 0, group);
          else {
            const children = tree?.props?.children;
            if (Array.isArray(children)) children.push(group);
            else if (tree?.props) tree.props.children = [children, group];
          }
        } catch (e) {
          BdApi.Logger.warn(NAME, "context menu item failed", e);
        }
      });
    } catch (e) {
      BdApi.Logger.warn(NAME, "context menu patch failed", e);
    }
  }
  setAuto(id, on) {
    const set = new Set(this.ctl.current.excluded);
    if (on) set.delete(id);
    else set.add(id);
    this.update({ excluded: [...set] });
  }
  // ---- settings ----
  loadSettings() {
    const saved = BdApi.Data.load(NAME, "settings") ?? {};
    const kept = saved.version === SETTINGS_VERSION ? saved : { enabled: saved.enabled, excluded: saved.excluded };
    return sanitizeDesktopSettings(kept);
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
    if (wasEnabled && !this.ctl.current.enabled) {
      this.restore(this.ctl.releaseAll());
      BdApi.UI.showToast("SoundSync off: everyone is back to their Discord volume.");
    } else if (!wasEnabled && this.ctl.current.enabled) {
      BdApi.UI.showToast("SoundSync on.");
    }
  }
  getSettingsPanel() {
    BdApi.DOM.addStyle(STYLE_ID, CSS);
    return new Dashboard(this.host, "page").element;
  }
  host = {
    settings: () => this.ctl.current,
    update: (patch) => this.update(patch),
    views: () => this.views,
    name: (id) => this.voice.name(id),
    inCall: () => this.voice?.inCall() ?? false,
    resetLearning: () => {
      this.ctl.resetLearning();
      BdApi.UI.showToast("Learned levels reset. SoundSync relearns everyone as they talk.");
    },
    resetUser: (id) => {
      this.ctl.resetUser(id);
      BdApi.UI.showToast(`${this.voice.name(id)}: relearning.`);
    },
    setTrim: (id, db) => {
      const trims = { ...this.ctl.current.trims };
      const t = Math.max(-TRIM_RANGE_DB, Math.min(TRIM_RANGE_DB, Math.round(db)));
      if (t) trims[id] = t;
      else delete trims[id];
      this.update({ trims });
    },
    setAuto: (id, on) => this.setAuto(id, on),
    setMode: (id, mode, vol) => this.update(modePatch(this.ctl.current, id, mode, vol)),
    applyProfile: (p) => {
      this.update(profilePatch(p));
      BdApi.UI.showToast(`SoundSync profile: ${p.name}`);
    },
    saveProfile: (name) => {
      const profiles = saveProfileAs(this.ctl.current, name);
      if (!profiles) {
        BdApi.UI.showToast(`You can keep up to ${MAX_PROFILES} profiles. Delete one first.`, { type: "warning" });
        return false;
      }
      this.update({ profiles });
      return true;
    },
    deleteProfile: (name) => this.update({ profiles: deleteProfileNamed(this.ctl.current, name) }),
    loadUi: () => BdApi.Data.load(NAME, "ui") ?? {},
    saveUi: (data) => BdApi.Data.save(NAME, "ui", data),
    track: (d) => {
      this.dashboards.add(d);
      return () => this.dashboards.delete(d);
    }
  };
};
module.exports = module.exports.default;
