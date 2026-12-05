// SoundSync for the Discord desktop app (BetterDiscord plugin).
//
// Every TICK_MS: read each remote user's audio level from the voice connection's
// getStats(), run the shared normalizer, and set that user's volume on the
// connection only (connection.setLocalVolume). Discord's saved per-user volume
// is never written, and it is put back on disable, exclude, leave and stop.
// Nothing is recorded or sent anywhere.

import { DEFAULT_DESKTOP_SETTINGS, DesktopController, type DesktopSettings, type UserView } from './core';
import { DiscordVoice } from './discord';
import { CSS, Dashboard, STYLE_ID, type DashboardHost } from './ui';
import { VoiceBar } from './voicebar';

const NAME = 'SoundSync';
const TICK_MS = 100;
/** Resend every controlled volume this often, in case Discord reapplied its own. */
const FORCE_EVERY_MS = 2000;
/** Bump when defaults change in a way saved settings must not override. */
const SETTINGS_VERSION = 2;

function fmtDb(db: number): string {
  if (!Number.isFinite(db) || db <= -100) return '–';
  return `${db > 0 ? '+' : ''}${db.toFixed(1)}`;
}

export default class SoundSyncPlugin {
  private voice!: DiscordVoice;
  private ctl!: DesktopController;
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = false;
  private lastTick = 0;
  private lastForce = 0;
  private views: UserView[] = [];
  private debug = false;
  private lastDebug = 0;
  private warned = false;
  private voiceBar: VoiceBar | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  start(): void {
    this.voice = new DiscordVoice();
    this.ctl = new DesktopController(this.loadSettings());
    if (!this.voice.available) {
      BdApi.UI.showToast('SoundSync: Discord internals not found. This Discord version may not be supported.', { type: 'error' });
      BdApi.Logger.error(NAME, 'MediaEngineStore or UserStore not found');
      return;
    }
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.addStyle();
    this.voiceBar = new VoiceBar(this.host);
    (window as unknown as Record<string, unknown>).__soundsync = {
      status: () => this.printStatus(),
      debug: (on = true) => {
        this.debug = on;
        return `debug ${on ? 'on' : 'off'}`;
      },
      settings: () => ({ ...this.ctl.current }),
      open: () => this.voiceBar?.toggle(),
    };
    BdApi.Logger.info(NAME, `started (${this.ctl.current.enabled ? 'on' : 'off'}, target ${this.ctl.current.targetDb} dB)`);
  }

  stop(): void {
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
    delete (window as unknown as Record<string, unknown>).__soundsync;
  }

  // ---- loop ----

  private async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const now = performance.now();
      const dt = this.lastTick ? now - this.lastTick : TICK_MS;
      this.lastTick = now;
      const conn = this.voice.connection();
      if (!conn || !this.voice.inCall()) {
        // The connection is gone with its volumes; just forget them.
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
      if (this.debug && now - this.lastDebug >= 1000) {
        this.lastDebug = now;
        console.table(Object.fromEntries(this.views.map((v) => [this.voice.name(v.id), this.row(v)])));
      }
    } catch (e) {
      if (!this.warned) BdApi.Logger.warn(NAME, 'tick failed', e);
      this.warned = true;
    } finally {
      this.busy = false;
    }
  }

  private restore(ids: string[]): void {
    if (!ids.length) return;
    const conn = this.voice?.connection();
    if (!conn) return;
    for (const id of ids) {
      try {
        conn.setLocalVolume(id, this.voice.discordVolume(id));
      } catch (e) {
        BdApi.Logger.warn(NAME, 'restore failed', id, e);
      }
    }
  }

  private row(v: UserView) {
    return {
      'in dB': fmtDb(v.inDb),
      'gain dB': fmtDb(v.gainDb),
      volume: v.volume === null ? 'Discord' : v.volume.toFixed(1),
      speaking: v.speaking,
      excluded: v.excluded,
    };
  }

  private printStatus(): void {
    const s = this.ctl.current;
    console.log(`[SoundSync] ${s.enabled ? 'ON' : 'OFF'}, target ${s.targetDb} dB, boost ≤ ${s.maxBoostDb} dB, cut ≤ ${s.maxCutDb} dB`);
    console.table(Object.fromEntries(this.views.map((v) => [this.voice.name(v.id), this.row(v)])));
  }

  // ---- settings ----

  private loadSettings(): DesktopSettings {
    const saved = (BdApi.Data.load(NAME, 'settings') ?? {}) as Partial<DesktopSettings> & { version?: number };
    // v1 had a wrong level model and too low a target: keep only the user's on/off and exclusions.
    const kept: Partial<DesktopSettings> =
      saved.version === SETTINGS_VERSION ? saved : { enabled: saved.enabled, excluded: saved.excluded };
    const out = { ...DEFAULT_DESKTOP_SETTINGS };
    for (const [k, v] of Object.entries(kept)) if (v !== undefined && k in out) (out as Record<string, unknown>)[k] = v;
    // Internal, not a user setting.
    out.levelIsPostVolume = DEFAULT_DESKTOP_SETTINGS.levelIsPostVolume;
    return out;
  }

  private addStyle(): void {
    document.getElementById(STYLE_ID)?.remove();
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    document.head.append(style);
  }

  private save(): void {
    this.saveTimer = null;
    BdApi.Data.save(NAME, 'settings', { ...this.ctl.current, version: SETTINGS_VERSION });
  }

  private update(patch: Partial<DesktopSettings>): void {
    const wasEnabled = this.ctl.current.enabled;
    this.ctl.setSettings(patch);
    // Sliders fire many times per second; write the file once they settle.
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.save(), 400);
    if (wasEnabled && !this.ctl.current.enabled) this.restore(this.ctl.releaseAll());
  }

  getSettingsPanel(): HTMLElement {
    if (!document.getElementById(STYLE_ID)) this.addStyle();
    const dash = new Dashboard(this.host, 'page');
    return dash.element;
  }

  private host: DashboardHost = {
    settings: () => this.ctl.current,
    update: (patch) => this.update(patch),
    views: () => this.views,
    name: (id) => this.voice.name(id),
    inCall: () => this.voice?.inCall() ?? false,
    resetLearning: () => this.ctl.resetLearning(),
  };
}
