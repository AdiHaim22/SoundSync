// SoundSync for the Discord desktop app (BetterDiscord plugin).
//
// Every TICK_MS: read each remote user's audio level from the voice connection's
// getStats(), run the shared normalizer, and set that user's volume on the
// connection only (connection.setLocalVolume). Discord's saved per-user volume
// is never written, and it is put back on disable, exclude, leave and stop.
// Nothing is recorded or sent anywhere.

import { DEFAULT_DESKTOP_SETTINGS, DesktopController, SMOOTHING, type DesktopSettings, type SmoothingId, type UserView } from './core';
import { DiscordVoice } from './discord';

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

  start(): void {
    this.voice = new DiscordVoice();
    this.ctl = new DesktopController(this.loadSettings());
    if (!this.voice.available) {
      BdApi.UI.showToast('SoundSync: Discord internals not found. This Discord version may not be supported.', { type: 'error' });
      BdApi.Logger.error(NAME, 'MediaEngineStore or UserStore not found');
      return;
    }
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    (window as unknown as Record<string, unknown>).__soundsync = {
      status: () => this.printStatus(),
      debug: (on = true) => {
        this.debug = on;
        return `debug ${on ? 'on' : 'off'}`;
      },
      settings: () => ({ ...this.ctl.current }),
    };
    BdApi.Logger.info(NAME, `started (${this.ctl.current.enabled ? 'on' : 'off'}, target ${this.ctl.current.targetDb} dB)`);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.restore(this.ctl?.releaseAll() ?? []);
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

  private update(patch: Partial<DesktopSettings>): void {
    const wasEnabled = this.ctl.current.enabled;
    this.ctl.setSettings(patch);
    BdApi.Data.save(NAME, 'settings', { ...this.ctl.current, version: SETTINGS_VERSION });
    if (wasEnabled && !this.ctl.current.enabled) this.restore(this.ctl.releaseAll());
  }

  getSettingsPanel(): HTMLElement {
    const root = document.createElement('div');
    root.style.cssText = 'color:var(--text-normal);display:flex;flex-direction:column;gap:14px;font-size:14px';

    const toggle = (label: string, checked: boolean, onChange: (on: boolean) => void) => {
      const l = document.createElement('label');
      l.style.cssText = 'display:flex;align-items:center;gap:8px;cursor:pointer';
      const c = document.createElement('input');
      c.type = 'checkbox';
      c.checked = checked;
      c.onchange = () => onChange(c.checked);
      l.append(c, label);
      return l;
    };

    const slider = (label: string, min: number, max: number, value: number, unit: string, onChange: (v: number) => void) => {
      const wrap = document.createElement('div');
      const head = document.createElement('div');
      head.style.cssText = 'display:flex;justify-content:space-between;margin-bottom:4px';
      const val = document.createElement('span');
      val.textContent = `${value} ${unit}`;
      head.append(label, val);
      const r = document.createElement('input');
      r.type = 'range';
      r.min = String(min);
      r.max = String(max);
      r.step = '1';
      r.value = String(value);
      r.style.width = '100%';
      r.oninput = () => {
        val.textContent = `${r.value} ${unit}`;
        onChange(Number(r.value));
      };
      wrap.append(head, r);
      return wrap;
    };

    const note = document.createElement('div');
    note.style.cssText = 'color:var(--text-muted);font-size:12px;line-height:1.4';
    note.textContent =
      'Evens out how loud each person sounds, on your side only. Changes are applied to the call only and never saved to your Discord volume sliders; turning SoundSync off gives everyone their slider volume back.';

    const choice = (label: string, options: [string, string][], value: string, onChange: (v: string) => void) => {
      const l = document.createElement('label');
      l.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:8px';
      const sel = document.createElement('select');
      sel.style.cssText = 'padding:4px 8px;border-radius:4px;background:var(--input-background,#1e1f22);color:var(--text-normal);border:0';
      for (const [v, text] of options) sel.add(new Option(text, v, false, v === value));
      sel.onchange = () => onChange(sel.value);
      l.append(label, sel);
      return l;
    };

    const s = this.ctl.current;
    root.append(
      toggle('Enabled', s.enabled, (on) => this.update({ enabled: on })),
      slider('Target level (higher = everyone louder)', -30, 0, s.targetDb, 'dB', (v) => this.update({ targetDb: v })),
      choice(
        'Reaction speed (Smooth = fewer jumps, slower to adapt)',
        Object.entries(SMOOTHING).map(([id, p]) => [id, p.label]),
        s.smoothing,
        (v) => this.update({ smoothing: v as SmoothingId }),
      ),
      slider('Max boost (Discord allows up to +6)', 0, 6, s.maxBoostDb, 'dB', (v) => this.update({ maxBoostDb: v })),
      slider('Max cut', 0, 30, s.maxCutDb, 'dB', (v) => this.update({ maxCutDb: v })),
    );

    const resetBtn = document.createElement('button');
    resetBtn.textContent = 'Reset learned levels';
    resetBtn.style.cssText = 'align-self:flex-start;padding:6px 12px;border-radius:4px;border:0;cursor:pointer;background:var(--button-secondary-background,#4e5058);color:#fff';
    resetBtn.onclick = () => this.ctl.resetLearning();
    root.append(resetBtn);

    // Live participant list.
    const table = document.createElement('table');
    table.style.cssText = 'width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums';
    const render = () => {
      if (!root.isConnected && rendered) return clearInterval(liveTimer);
      rendered = true;
      const excluded = new Set(this.ctl.current.excluded);
      table.replaceChildren();
      const head = table.insertRow();
      for (const h of ['Name', 'Level', 'Correction', 'Auto']) {
        const th = document.createElement('th');
        th.textContent = h;
        th.style.cssText = 'text-align:left;padding:4px;color:var(--text-muted);font-weight:600';
        head.append(th);
      }
      if (!this.views.length) {
        const r = table.insertRow().insertCell();
        r.colSpan = 4;
        r.style.cssText = 'padding:8px 4px;color:var(--text-muted)';
        r.textContent = 'Join a voice channel to see participants.';
        return;
      }
      for (const v of this.views) {
        const row = table.insertRow();
        const cells = [
          `${v.speaking ? '● ' : ''}${this.voice.name(v.id)}`,
          `${fmtDb(v.inDb)} dB`,
          v.volume === null ? 'off' : `${fmtDb(v.gainDb)} dB`,
        ];
        for (const text of cells) {
          const c = row.insertCell();
          c.textContent = text;
          c.style.padding = '4px';
        }
        const c = row.insertCell();
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.checked = !excluded.has(v.id);
        box.title = 'Uncheck to leave this person at their Discord volume';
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
}
