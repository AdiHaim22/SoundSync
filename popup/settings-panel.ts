// Audio settings sheet: presets, algorithm parameters, toggles and the list of
// users with individual settings. Kept out of the main dashboard.

import { DEFAULT_SETTINGS, LIMIT_MAX_DB, PRESETS, type PresetId, type Settings } from '../src/messages';
import { icon } from './icons';
import { dbFromPct, pctFromDb } from './levels';
import { TARGET_PCT_MAX, TARGET_PCT_MIN } from './views';

export interface SettingsHost {
  settings: Settings;
  update(patch: Partial<Settings>): void;
  nameOf(key: string): string;
  clearUser(key: string): void;
  clearAllUsers(): void;
  close(): void;
}

const SPEEDS = {
  slow: { label: 'Slow', attackMs: 100, releaseMs: 1000 },
  normal: { label: 'Normal', attackMs: 50, releaseMs: 500 },
  fast: { label: 'Fast', attackMs: 25, releaseMs: 250 },
} as const;
type SpeedId = keyof typeof SPEEDS;

const ALGO_KEYS = ['toleranceDb', 'maxBoostDb', 'maxCutDb', 'attackMs', 'releaseMs', 'gateDb'] as const;

function matchPreset(s: Settings): PresetId {
  for (const [id, p] of Object.entries(PRESETS)) {
    if (ALGO_KEYS.every((k) => p.values[k] === s[k])) return id as PresetId;
  }
  return 'custom';
}

function sliderRow(key: string, label: string, hint: string, min: number, max: number, step: number): string {
  return `
    <div class="s-row">
      <label for="s-${key}"><b>${label}</b><small>${hint}</small></label>
      <div class="d-slider"><input id="s-${key}" type="range" min="${min}" max="${max}" step="${step}" data-s="${key}"><output class="num" data-o="${key}"></output></div>
    </div>`;
}

function toggleRow(key: string, label: string, hint: string): string {
  return `
    <label class="s-row toggle-row">
      <span><b>${label}</b><small>${hint}</small></span>
      <input type="checkbox" class="switch" data-s="${key}">
    </label>`;
}

export class SettingsPanel {
  readonly el: HTMLDivElement;
  private inputs = new Map<string, HTMLInputElement>();
  private outputs = new Map<string, HTMLOutputElement>();
  private usersEl: HTMLUListElement;

  constructor(private host: SettingsHost) {
    const el = document.createElement('div');
    el.className = 'sheet';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-labelledby', 'sheet-title');
    el.hidden = true;
    el.innerHTML = `
      <div class="sheet-head">
        <h2 id="sheet-title">Audio settings</h2>
        <button type="button" class="icon-btn" data-a="close" data-tip="Close settings" aria-label="Close settings">${icon('close', 16)}</button>
      </div>
      <div class="sheet-body">
        <section>
          <h3>Preset</h3>
          <div class="seg presets" role="radiogroup" aria-label="Preset">
            ${Object.entries(PRESETS)
              .map(([id, p]) => `<button type="button" role="radio" data-preset="${id}">${p.label}</button>`)
              .join('')}
            <button type="button" role="radio" data-preset="custom">Custom</button>
          </div>
        </section>
        <section>
          <h3>Levels</h3>
          ${sliderRow('target', 'Default target volume', 'Your preferred listening level for everyone', TARGET_PCT_MIN, TARGET_PCT_MAX, 1)}
          ${sliderRow('toleranceDb', 'Normalization tolerance', 'How close to the target counts as balanced', 0.5, 6, 0.5)}
          ${sliderRow('maxBoostDb', 'Maximum amplification', 'Quiet speakers are never boosted more than this', 0, LIMIT_MAX_DB, 1)}
          ${sliderRow('maxCutDb', 'Maximum attenuation', 'Loud speakers are never lowered more than this', 0, LIMIT_MAX_DB, 1)}
        </section>
        <section>
          <h3>Timing</h3>
          <div class="s-row">
            <span class="lbl"><b>Adjustment speed</b><small>Sets attack and release together</small></span>
            <div class="seg speeds" role="radiogroup" aria-label="Adjustment speed">
              ${Object.entries(SPEEDS)
                .map(([id, sp]) => `<button type="button" role="radio" data-speed="${id}">${sp.label}</button>`)
                .join('')}
            </div>
          </div>
          ${sliderRow('attackMs', 'Attack time', 'How fast a too-loud voice is turned down', 5, 300, 5)}
          ${sliderRow('releaseMs', 'Release time', 'How fast a quiet voice is turned up', 50, 3000, 50)}
        </section>
        <section>
          <h3>Protection</h3>
          ${sliderRow('gateDb', 'Silence detection threshold', 'Below this the gain is frozen, so background noise is never boosted', -70, -30, 1)}
          ${toggleRow('clipProtection', 'Clipping protection', 'Safety limiter on the combined output')}
        </section>
        <section>
          <h3>Users</h3>
          ${toggleRow('autoNewUsers', 'Auto-balance new users', 'Off: people who join start locked (excluded)')}
          ${toggleRow('rememberUsers', 'Remember individual user settings', 'Off: per-user settings reset when Discord reloads')}
          <div class="s-users-head">
            <span class="lbl"><b>User-specific settings</b><small>Names, exclusions, mutes and overrides</small></span>
            <button type="button" class="btn ghost sm" data-a="clearAll">${icon('reset', 13)}<span>Clear all</span></button>
          </div>
          <ul class="s-users"></ul>
        </section>
        <section class="s-foot">
          <button type="button" class="btn ghost" data-a="defaults">${icon('reset', 14)}<span>Restore defaults</span></button>
          <span class="muted">${icon('info', 13)} Audio is processed locally. Nothing is recorded or sent.</span>
        </section>
      </div>`;
    el.querySelectorAll<HTMLInputElement>('[data-s]').forEach((i) => this.inputs.set(i.dataset.s!, i));
    el.querySelectorAll<HTMLOutputElement>('[data-o]').forEach((o) => this.outputs.set(o.dataset.o!, o));
    this.usersEl = el.querySelector('.s-users')!;
    this.el = el;

    for (const [key, input] of this.inputs) {
      input.addEventListener(input.type === 'checkbox' ? 'change' : 'input', () => this.onInput(key, input));
    }
    el.addEventListener('click', (ev) => {
      const t = (ev.target as Element).closest<HTMLElement>('button');
      if (!t) return;
      if (t.dataset.preset) this.applyPreset(t.dataset.preset as PresetId);
      else if (t.dataset.speed) this.applySpeed(t.dataset.speed as SpeedId);
      else if (t.dataset.a === 'close') host.close();
      else if (t.dataset.a === 'clearAll') host.clearAllUsers();
      else if (t.dataset.a === 'defaults') {
        const { enabled, users, ...defaults } = DEFAULT_SETTINGS;
        void enabled;
        void users;
        host.update(defaults);
      } else if (t.dataset.clear) host.clearUser(t.dataset.clear);
    });
    el.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        ev.stopPropagation();
        host.close();
      }
    });
  }

  private onInput(key: string, input: HTMLInputElement): void {
    if (input.type === 'checkbox') {
      this.host.update({ [key]: input.checked } as Partial<Settings>);
      return;
    }
    const v = Number(input.value);
    if (key === 'target') {
      this.host.update({ targetDb: Math.round(dbFromPct(v) * 10) / 10 });
      return;
    }
    const next = { ...this.host.settings, [key]: v };
    this.host.update({ [key]: v, preset: matchPreset(next) } as Partial<Settings>);
  }

  private applyPreset(id: PresetId): void {
    if (id === 'custom') this.host.update({ preset: 'custom' });
    else this.host.update({ ...PRESETS[id].values, preset: id });
  }

  private applySpeed(id: SpeedId): void {
    const sp = SPEEDS[id];
    const next = { ...this.host.settings, attackMs: sp.attackMs, releaseMs: sp.releaseMs };
    this.host.update({ attackMs: sp.attackMs, releaseMs: sp.releaseMs, preset: matchPreset(next) });
  }

  render(): void {
    if (this.el.hidden) return;
    const s = this.host.settings;
    const set = (key: string, value: number | boolean, text?: string) => {
      const i = this.inputs.get(key)!;
      if (document.activeElement !== i) {
        if (typeof value === 'boolean') i.checked = value;
        else i.value = String(value);
      }
      const o = this.outputs.get(key);
      if (o && text !== undefined) o.textContent = text;
    };
    set('target', Math.round(pctFromDb(s.targetDb)), `${Math.round(pctFromDb(s.targetDb))}%`);
    set('toleranceDb', s.toleranceDb, `±${s.toleranceDb} dB`);
    set('maxBoostDb', s.maxBoostDb, `+${s.maxBoostDb} dB`);
    set('maxCutDb', s.maxCutDb, `−${s.maxCutDb} dB`);
    set('attackMs', s.attackMs, `${s.attackMs} ms`);
    set('releaseMs', s.releaseMs, `${s.releaseMs} ms`);
    set('gateDb', s.gateDb, `−${Math.abs(s.gateDb)} dBFS`);
    set('clipProtection', s.clipProtection);
    set('autoNewUsers', s.autoNewUsers);
    set('rememberUsers', s.rememberUsers);

    this.el.querySelectorAll<HTMLElement>('[data-preset]').forEach((b) =>
      b.setAttribute('aria-checked', String(b.dataset.preset === s.preset)),
    );
    this.el.querySelectorAll<HTMLElement>('[data-speed]').forEach((b) => {
      const sp = SPEEDS[b.dataset.speed as SpeedId];
      b.setAttribute('aria-checked', String(sp.attackMs === s.attackMs && sp.releaseMs === s.releaseMs));
    });

    const entries = Object.entries(s.users);
    const html = entries.length
      ? entries
          .map(([key, u]) => {
            const tags: string[] = [];
            if (u.name) tags.push('Renamed');
            if (u.auto === false) tags.push('Excluded');
            if (u.auto === true && !s.autoNewUsers) tags.push('Included');
            if (u.muted) tags.push('Muted');
            if (u.trimDb) tags.push(`Volume ${u.trimDb > 0 ? '+' : '−'}${Math.abs(u.trimDb)} dB`);
            if (u.targetDb !== undefined) tags.push(`Target ${Math.round(pctFromDb(u.targetDb))}%`);
            if (u.maxBoostDb !== undefined || u.maxCutDb !== undefined) tags.push('Limits');
            const name = this.host.nameOf(key).replace(/[&<>"']/g, '');
            return `<li><span class="s-uname">${name}</span><span class="s-tags">${tags
              .map((t) => `<i>${t}</i>`)
              .join('')}</span><button type="button" class="icon-btn sm" data-clear="${key.replace(/"/g, '')}" data-tip="Clear settings for ${name}" aria-label="Clear settings for ${name}">${icon('close', 13)}</button></li>`;
          })
          .join('')
      : '<li class="empty-line">No user has individual settings.</li>';
    if (this.usersEl.dataset.html !== html) {
      this.usersEl.dataset.html = html;
      this.usersEl.innerHTML = html;
    }
  }

  open(): void {
    this.el.hidden = false;
    this.render();
    this.el.querySelector<HTMLElement>('[data-a="close"]')?.focus();
  }

  close(): void {
    this.el.hidden = true;
  }
}
