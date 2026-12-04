// User views: list row, card and mixer strip, plus the inline detail panel.
// Each UserItem owns the DOM for one participant in the current view and
// updates it in place (text only when it changes, meters via CSS variables).

import {
  LIMIT_MAX_DB,
  NAME_MAX_LENGTH,
  TARGET_MAX_DB,
  TARGET_MIN_DB,
  TRIM_LIMIT_DB,
  effectiveUser,
  type EffectiveUser,
  type ParticipantSnapshot,
  type Settings,
  type UserPrefs,
} from '../src/messages';
import { icon } from './icons';
import {
  STATUS_LABEL,
  clampPct,
  dbFromPct,
  derive,
  fmtDb,
  fmtDbfs,
  fmtPct,
  meterPct,
  pctFromDb,
  type Derived,
} from './levels';
import { Meter } from './meter';

export type ViewMode = 'list' | 'cards' | 'mixer';

export interface AppContext {
  settings: Settings;
  compact: boolean;
  isExpanded(key: string): boolean;
  toggleExpanded(key: string): void;
  /** Patch a user's preferences; a field set to undefined is removed. */
  setUser(key: string, patch: Partial<Record<keyof UserPrefs, unknown>>): void;
  resetUser(key: string): void;
  accent(key: string): string;
}

const HISTORY_LEN = 300; // 30 s at the 100 ms poll rate

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const initials = (name: string) => (name.trim()[0] ?? '?').toUpperCase();

function setText(el: HTMLElement | null, text: string): void {
  if (el && el.textContent !== text) el.textContent = text;
}

function setTip(el: HTMLElement | null, text: string): void {
  if (el && el.dataset.tip !== text) {
    el.dataset.tip = text;
    el.setAttribute('aria-label', text);
  }
}

export class UserItem {
  /** Snapshot with the user's custom display name applied (if any). */
  p: ParticipantSnapshot;
  /** Name detected by the service (or the engine's fallback label). */
  autoName: string;
  eff!: EffectiveUser;
  d!: Derived;
  lastSpokeAt = 0;
  readonly histIn = new Float32Array(HISTORY_LEN).fill(-120);
  readonly histOut = new Float32Array(HISTORY_LEN).fill(-120);
  histPos = 0;

  el: HTMLElement | null = null;
  visible = true;
  private view: ViewMode = 'list';
  private inMeter: Meter | null = null;
  private outMeter: Meter | null = null;
  private refs: Record<string, HTMLElement | null> = {};
  private detail: Detail | null = null;
  private zonesKey = '';

  constructor(
    p: ParticipantSnapshot,
    private ctx: AppContext,
  ) {
    this.p = p;
    this.autoName = p.name;
    this.refresh(p, 0);
  }

  get key(): string {
    return this.p.key;
  }

  /** Re-derive status after a settings change (no new data). */
  recompute(): void {
    const custom = this.ctx.settings.users[this.p.key]?.name;
    const name = this.p.serviceName ? this.autoName : (custom ?? this.autoName);
    if (this.p.name !== name) this.p = { ...this.p, name };
    this.eff = effectiveUser(this.ctx.settings, this.p.key);
    this.d = derive(this.p, this.eff, this.ctx.settings);
  }

  /** New data from a poll (cheap; no DOM). */
  refresh(p: ParticipantSnapshot, now: number): void {
    this.autoName = p.name;
    this.p = p;
    this.recompute();
    if (p.speaking) this.lastSpokeAt = now;
    this.histIn[this.histPos] = p.inDb;
    this.histOut[this.histPos] = p.outDb;
    this.histPos = (this.histPos + 1) % HISTORY_LEN;
  }

  build(view: ViewMode): HTMLElement {
    this.view = view;
    this.detail = null;
    this.zonesKey = '';
    const p = this.p;
    const accent = this.ctx.accent(p.key);
    const avatar = `<span class="avatar" style="--accent:${accent}" aria-hidden="true">${esc(initials(p.name))}</span>`;
    const actions = `
      <button type="button" class="icon-btn act-mute"></button>
      <button type="button" class="icon-btn act-lock"></button>`;
    const el = document.createElement('div');
    el.dataset.key = p.key;
    if (view === 'list') {
      el.className = 'urow';
      el.innerHTML = `
        <div class="urow-head">
          <button type="button" class="urow-main" aria-expanded="false">
            ${avatar}
            <span class="who"><span class="uname"></span><span class="ustatus"></span></span>
            <span class="meter-wrap"><span class="slot-in"></span></span>
            <span class="outcol"><span class="out-val num"></span><span class="gain"></span></span>
            <span class="chev">${icon('chevron', 14)}</span>
          </button>
          <div class="uactions">${actions}</div>
        </div>
        <div class="detail-slot"></div>`;
    } else if (view === 'cards') {
      el.className = 'ucard';
      el.innerHTML = `
        <button type="button" class="ucard-main" aria-expanded="false">
          <span class="ucard-top">${avatar}<span class="who"><span class="uname"></span><span class="ustatus"></span></span></span>
          <span class="mlabel"><span>Incoming</span><span class="in-val num"></span></span>
          <span class="slot-in"></span>
          <span class="mlabel"><span>Output</span><span class="out-val num"></span></span>
          <span class="slot-out"></span>
          <span class="ucard-foot"><span class="gain"></span><span class="chev">${icon('chevron', 14)}</span></span>
        </button>
        <div class="uactions">${actions}</div>
        <div class="detail-slot"></div>`;
    } else {
      el.className = 'strip';
      el.innerHTML = `
        <button type="button" class="strip-head" aria-expanded="false">
          ${avatar}<span class="uname"></span><span class="ustatus"></span>
        </button>
        <span class="gain"></span>
        <div class="strip-body">
          <span class="slot-in"></span><span class="slot-out"></span>
          <input type="range" class="fader" min="${-TRIM_LIMIT_DB}" max="${TRIM_LIMIT_DB}" step="0.5">
        </div>
        <span class="trim-val num"></span>
        <div class="uactions">${actions}</div>`;
    }
    const q = <T extends HTMLElement>(sel: string) => el.querySelector<T>(sel);
    this.refs = {
      name: q('.uname'),
      avatar: q('.avatar'),
      status: q('.ustatus'),
      inVal: q('.in-val'),
      outVal: q('.out-val'),
      gain: q('.gain'),
      mute: q('.act-mute'),
      lock: q('.act-lock'),
      main: q('.urow-main, .ucard-main, .strip-head'),
      trimVal: q('.trim-val'),
      fader: q('.fader'),
      slot: q('.detail-slot'),
    };
    const vertical = view === 'mixer';
    this.inMeter = new Meter('in', vertical);
    q('.slot-in')!.replaceWith(this.inMeter.el);
    const outSlot = q('.slot-out');
    if (outSlot) {
      this.outMeter = new Meter('out', vertical);
      outSlot.replaceWith(this.outMeter.el);
    } else {
      this.outMeter = null;
    }
    if (view === 'list') {
      // Incoming value next to the single row meter.
      const v = document.createElement('span');
      v.className = 'in-val num';
      this.inMeter.el.after(v);
      this.refs.inVal = v;
    }

    this.refs.main!.addEventListener('click', () => this.ctx.toggleExpanded(this.key));
    this.refs.mute!.addEventListener('click', () => this.ctx.setUser(this.key, { muted: this.eff.muted ? undefined : true }));
    this.refs.lock!.addEventListener('click', () => this.ctx.setUser(this.key, { auto: !this.eff.auto }));
    const fader = this.refs.fader as HTMLInputElement | null;
    if (fader) {
      fader.setAttribute('aria-label', `Manual volume for ${p.name}`);
      fader.addEventListener('input', () => this.ctx.setUser(this.key, { trimDb: Number(fader.value) || undefined }));
      fader.addEventListener('dblclick', () => this.ctx.setUser(this.key, { trimDb: undefined }));
    }
    this.el = el;
    this.syncExpanded();
    this.render(performance.now(), true);
    return el;
  }

  /** Attach or remove the inline detail panel (list and cards). */
  syncExpanded(): void {
    const open = this.ctx.isExpanded(this.key);
    this.refs.main?.setAttribute('aria-expanded', String(open));
    this.el?.classList.toggle('expanded', open);
    if (this.view === 'mixer') return; // the mixer shows its detail in a shared panel
    if (open && !this.detail && this.refs.slot) {
      this.detail = new Detail(this, this.ctx);
      this.refs.slot.appendChild(this.detail.el);
    } else if (!open && this.detail) {
      this.detail.el.remove();
      this.detail = null;
    }
  }

  /** Write the current state to the DOM. Skipped by the caller while off screen. */
  render(now: number, force = false): void {
    if (!this.el || (!this.visible && !force)) return;
    const { p, d, eff, refs } = this;
    const s = this.ctx.settings;

    this.el.dataset.status = d.status;
    this.el.classList.toggle('speaking', p.speaking && d.status !== 'muted');
    this.el.classList.toggle('custom', eff.custom);
    setText(refs.name, p.name);
    if (refs.name) refs.name.title = p.name === this.autoName ? p.name : `${p.name} (${this.autoName})`;
    setText(refs.avatar, initials(p.name));
    let statusText = STATUS_LABEL[d.status];
    if (d.atLimit && d.status !== 'muted' && d.status !== 'locked') statusText += ' · at limit';
    if (eff.custom && this.view !== 'mixer') statusText += ' · custom';
    setText(refs.status, this.view === 'mixer' ? STATUS_LABEL[d.status] : statusText);

    // Meters: target marker and colour zones follow this user's own target.
    const targetPct = clampPct(pctFromDb(eff.targetDb));
    const zones = `${targetPct}|${s.toleranceDb}`;
    if (zones !== this.zonesKey) {
      this.zonesKey = zones;
      const yellow = clampPct(pctFromDb(eff.targetDb + s.toleranceDb));
      this.inMeter?.setZones(targetPct, yellow);
      this.outMeter?.setZones(targetPct, yellow);
    }
    this.inMeter?.set(meterPct(p.inDb), now);
    this.outMeter?.set(meterPct(p.outDb), now);

    setText(refs.inVal, fmtPct(p.speechDb));
    setTip(refs.inVal, `Incoming speech level: ${fmtDbfs(p.speechDb)}`);
    setText(refs.outVal, fmtPct(d.outLoudDb));
    setTip(refs.outVal, `Estimated output loudness: ${fmtDbfs(d.outLoudDb)} (target ${fmtPct(eff.targetDb)})`);
    this.renderGain();

    // Buttons
    const mute = refs.mute!;
    const muteHtml = icon(eff.muted ? 'volumeX' : 'volume', 15);
    if (mute.dataset.state !== String(eff.muted)) {
      mute.dataset.state = String(eff.muted);
      mute.innerHTML = muteHtml;
      mute.setAttribute('aria-pressed', String(eff.muted));
      mute.classList.toggle('on', eff.muted);
    }
    setTip(mute, eff.muted ? `Unmute ${p.name}` : `Mute ${p.name} (only for you)`);
    const lock = refs.lock!;
    if (lock.dataset.state !== String(eff.auto)) {
      lock.dataset.state = String(eff.auto);
      lock.innerHTML = icon(eff.auto ? 'unlock' : 'lock', 15);
      lock.setAttribute('aria-pressed', String(!eff.auto));
      lock.classList.toggle('on', !eff.auto);
    }
    setTip(lock, eff.auto ? `Lock ${p.name}: exclude from automatic balancing` : `Unlock ${p.name}: balance automatically`);

    if (refs.fader) {
      const f = refs.fader as HTMLInputElement;
      if (document.activeElement !== f && Number(f.value) !== eff.trimDb) f.value = String(eff.trimDb);
      setText(refs.trimVal, fmtDb(eff.trimDb));
    }
    this.detail?.render();
  }

  private renderGain(): void {
    const { p, d, eff } = this;
    const el = this.refs.gain;
    if (!el) return;
    let cls = 'gain';
    let html: string;
    let tip: string;
    if (!p.controlled) {
      const why = !this.ctx.settings.enabled ? 'Paused' : !eff.auto ? 'Auto off' : 'Not controlled';
      html = `<span>${why}</span>`;
      cls += ' idle';
      tip = !this.ctx.settings.enabled
        ? 'Automatic balancing is paused: Discord plays everyone as usual'
        : `${p.name} is played by Discord as usual`;
    } else if (eff.muted) {
      html = `${icon('volumeX', 12)}<span>Muted</span>`;
      cls += ' idle';
      tip = `${p.name} is muted for you`;
    } else if (p.speechDb === null && eff.auto && !eff.trimDb) {
      html = `<span>Waiting for speech</span>`;
      cls += ' idle';
      tip = `${p.name} has not spoken yet. Nothing is boosted until SoundSync hears speech.`;
    } else {
      const g = d.appliedDb;
      const dir = g > 0.25 ? 'up' : g < -0.25 ? 'down' : 'minus';
      cls += dir === 'up' ? ' boost' : dir === 'down' ? ' cut' : ' flat';
      html = `${icon(dir, 12)}<span class="num">${fmtDb(g)}</span>`;
      if (d.atLimit) {
        cls += ' limit';
        html += '<span class="limit-tag">MAX</span>';
      }
      const auto = eff.auto ? `automatic ${fmtDb(p.gainDb)}` : 'automatic off';
      const trim = eff.trimDb ? `, manual ${fmtDb(eff.trimDb)}` : '';
      tip =
        g > 0.25
          ? `Boosting ${p.name} by ${fmtDb(g)} (${auto}${trim})`
          : g < -0.25
            ? `Lowering ${p.name} by ${fmtDb(-g).replace('+', '')} (${auto}${trim})`
            : `No correction needed for ${p.name}`;
      if (d.atLimit && d.inDevDb !== null)
        tip += `. Limit reached: would need ${fmtDb(-d.inDevDb)} to hit the target.`;
      if (!p.speaking && p.speechDb !== null) tip += '. Gain held while silent (noise is never boosted).';
    }
    if (el.className !== cls) el.className = cls;
    if (el.dataset.html !== html) {
      el.dataset.html = html;
      el.innerHTML = html;
    }
    setTip(el, tip);
  }
}

/** Inline advanced controls and readouts for one user. */
export class Detail {
  readonly el: HTMLDivElement;
  private inMeter = new Meter('in');
  private outMeter = new Meter('out');
  private canvas: HTMLCanvasElement;
  private refs: Record<string, HTMLElement> = {};

  constructor(
    private item: UserItem,
    private ctx: AppContext,
  ) {
    const el = document.createElement('div');
    el.className = 'detail';
    const key = item.key;
    const id = (s: string) => `d-${s}-${key.replace(/[^a-z0-9]/gi, '')}`;
    el.innerHTML = `
      <div class="d-stats">
        <div class="d-stat"><span class="d-k">Applied gain</span><span class="d-v num" data-r="applied"></span></div>
        <div class="d-stat"><span class="d-k">Incoming loudness</span><span class="d-v num" data-r="incoming"></span></div>
        <div class="d-stat"><span class="d-k">Output loudness</span><span class="d-v num" data-r="output"></span></div>
        <div class="d-stat"><span class="d-k">Target</span><span class="d-v num" data-r="targetStat"></span></div>
      </div>
      <div class="d-meters">
        <span class="d-ml">In</span><span class="slot-in"></span>
        <span class="d-ml">Out</span><span class="slot-out"></span>
      </div>
      <div class="d-history">
        <canvas height="56" aria-label="Loudness over the last 30 seconds"></canvas>
        <span class="d-legend"><i class="lg-in"></i>Incoming <i class="lg-out"></i>Output <i class="lg-t"></i>Target · last 30 s</span>
      </div>
      <div class="d-controls">
        <div class="d-row">
          <label for="${id('name')}"><b>Display name</b><small data-r="nameHint">Only shown to you</small></label>
          <div class="d-name">
            <input id="${id('name')}" type="text" maxlength="${NAME_MAX_LENGTH}" autocomplete="off" spellcheck="false" data-r="name">
            <button type="button" class="icon-btn sm" data-r="nameReset">${icon('reset', 13)}</button>
          </div>
        </div>
        <label class="d-row toggle-row">
          <span><b>Automatic normalization</b><small>Off: SoundSync leaves this user's volume alone</small></span>
          <input type="checkbox" class="switch" data-r="auto">
        </label>
        <div class="d-row">
          <label for="${id('trim')}"><b>Manual volume</b><small>Added after the automatic correction</small></label>
          <div class="d-slider"><input id="${id('trim')}" type="range" min="${-TRIM_LIMIT_DB}" max="${TRIM_LIMIT_DB}" step="0.5" data-r="trim"><output class="num" data-r="trimVal"></output></div>
        </div>
        <div class="d-row">
          <label class="inline"><input type="checkbox" class="switch sm" data-r="ownTarget"><span><b>Own target</b><small>Override the global target for this user</small></span></label>
          <div class="d-slider"><input type="range" min="10" max="100" step="1" data-r="target" aria-label="Individual target volume"><output class="num" data-r="targetVal"></output></div>
        </div>
        <div class="d-row">
          <label for="${id('boost')}"><b>Max boost</b><small data-r="boostHint"></small></label>
          <div class="d-slider"><input id="${id('boost')}" type="range" min="0" max="${LIMIT_MAX_DB}" step="1" data-r="boost"><output class="num" data-r="boostVal"></output></div>
        </div>
        <div class="d-row">
          <label for="${id('cut')}"><b>Max cut</b><small data-r="cutHint"></small></label>
          <div class="d-slider"><input id="${id('cut')}" type="range" min="0" max="${LIMIT_MAX_DB}" step="1" data-r="cut"><output class="num" data-r="cutVal"></output></div>
        </div>
        <div class="d-actions">
          <button type="button" class="btn ghost" data-r="resetLearn">${icon('activity', 14)}<span>Re-measure</span></button>
          <button type="button" class="btn ghost" data-r="reset">${icon('reset', 14)}<span>Reset individual settings</span></button>
        </div>
      </div>`;
    el.querySelectorAll<HTMLElement>('[data-r]').forEach((n) => (this.refs[n.dataset.r!] = n));
    el.querySelector('.slot-in')!.replaceWith(this.inMeter.el);
    el.querySelector('.slot-out')!.replaceWith(this.outMeter.el);
    this.canvas = el.querySelector('canvas')!;
    this.el = el;

    const r = this.refs as Record<string, HTMLInputElement>;
    const set = (patch: Partial<Record<keyof UserPrefs, unknown>>) => ctx.setUser(key, patch);
    const saveName = () => {
      const v = r.name.value.replace(/\s+/g, ' ').trim();
      set({ name: v && v !== item.autoName ? v : undefined });
    };
    r.name.addEventListener('change', saveName);
    r.name.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        saveName();
        r.name.blur();
      } else if (ev.key === 'Escape') {
        ev.stopPropagation();
        r.name.value = item.p.name;
        r.name.blur();
      }
    });
    r.nameReset.dataset.tip = 'Use the name from Discord';
    r.nameReset.setAttribute('aria-label', 'Use the name from Discord');
    r.nameReset.addEventListener('click', () => {
      set({ name: undefined });
      r.name.value = item.autoName;
    });
    r.auto.addEventListener('change', () => set({ auto: r.auto.checked }));
    r.trim.addEventListener('input', () => set({ trimDb: Number(r.trim.value) || undefined }));
    r.ownTarget.addEventListener('change', () =>
      set({ targetDb: r.ownTarget.checked ? ctx.settings.targetDb : undefined }),
    );
    r.target.addEventListener('input', () => set({ targetDb: Math.round(dbFromPct(Number(r.target.value)) * 10) / 10 }));
    r.boost.addEventListener('input', () => {
      const v = Number(r.boost.value);
      set({ maxBoostDb: v === ctx.settings.maxBoostDb ? undefined : v });
    });
    r.cut.addEventListener('input', () => {
      const v = Number(r.cut.value);
      set({ maxCutDb: v === ctx.settings.maxCutDb ? undefined : v });
    });
    r.reset.addEventListener('click', () =>
      set({ auto: undefined, muted: undefined, trimDb: undefined, targetDb: undefined, maxBoostDb: undefined, maxCutDb: undefined }),
    );
    r.resetLearn.dataset.tip = 'Forget the measured level and learn it again from 0 dB';
    r.resetLearn.addEventListener('click', () => ctx.resetUser(key));
    this.render();
  }

  render(): void {
    const { p, d, eff } = this.item;
    const s = this.ctx.settings;
    const r = this.refs;
    const now = performance.now();
    const ti = clampPct(pctFromDb(eff.targetDb));
    const y = clampPct(pctFromDb(eff.targetDb + s.toleranceDb));
    this.inMeter.setZones(ti, y);
    this.outMeter.setZones(ti, y);
    this.inMeter.set(meterPct(p.inDb), now);
    this.outMeter.set(meterPct(p.outDb), now);

    setText(r.applied, p.controlled && !eff.muted ? fmtDb(d.appliedDb) : eff.muted ? 'Muted' : 'Off');
    setText(r.incoming, p.speechDb === null ? 'Not heard yet' : `${fmtPct(p.speechDb)} · ${fmtDbfs(p.speechDb)}`);
    setText(r.output, d.outLoudDb === null ? '—' : `${fmtPct(d.outLoudDb)} · ${fmtDbfs(d.outLoudDb)}`);
    setText(r.targetStat, `${fmtPct(eff.targetDb)} · ${fmtDbfs(eff.targetDb)}`);

    const inputs = r as Record<string, HTMLInputElement>;
    const idle = (el: HTMLInputElement) => document.activeElement !== el;
    const customName = s.users[p.key]?.name !== undefined;
    if (idle(inputs.name) && inputs.name.value !== p.name) inputs.name.value = p.name;
    inputs.name.placeholder = this.item.autoName;
    r.nameReset.hidden = !customName;
    setText(
      r.nameHint,
      customName && p.serviceName
        ? `Discord's name "${this.item.autoName}" is shown; yours is used when Discord shows none`
        : customName
          ? `Discord name: ${this.item.autoName}`
          : 'Only shown to you',
    );
    if (idle(inputs.auto)) inputs.auto.checked = eff.auto;
    if (idle(inputs.trim)) inputs.trim.value = String(eff.trimDb);
    setText(r.trimVal, fmtDb(eff.trimDb));
    const own = s.users[p.key]?.targetDb !== undefined;
    if (idle(inputs.ownTarget)) inputs.ownTarget.checked = own;
    inputs.target.disabled = !own;
    if (idle(inputs.target)) inputs.target.value = String(Math.round(pctFromDb(eff.targetDb)));
    setText(r.targetVal, fmtPct(eff.targetDb));
    if (idle(inputs.boost)) inputs.boost.value = String(eff.maxBoostDb);
    if (idle(inputs.cut)) inputs.cut.value = String(eff.maxCutDb);
    setText(r.boostVal, `+${eff.maxBoostDb} dB`);
    setText(r.cutVal, `−${eff.maxCutDb} dB`);
    setText(r.boostHint, s.users[p.key]?.maxBoostDb !== undefined ? 'Custom for this user' : 'Global setting');
    setText(r.cutHint, s.users[p.key]?.maxCutDb !== undefined ? 'Custom for this user' : 'Global setting');
    this.drawHistory(ti);
  }

  private drawHistory(targetPct: number): void {
    const c = this.canvas;
    const w = c.clientWidth;
    if (!w) return;
    const dpr = window.devicePixelRatio || 1;
    const h = 56;
    if (c.width !== Math.round(w * dpr)) {
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
    }
    const g = c.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const yOf = (pct: number) => h - 2 - (pct / 100) * (h - 4);
    g.strokeStyle = 'rgba(165,180,252,0.45)';
    g.setLineDash([3, 3]);
    g.beginPath();
    g.moveTo(0, yOf(targetPct));
    g.lineTo(w, yOf(targetPct));
    g.stroke();
    g.setLineDash([]);
    const { histIn, histOut, histPos } = this.item;
    const n = histIn.length;
    const line = (arr: Float32Array, color: string) => {
      g.strokeStyle = color;
      g.lineWidth = 1.5;
      g.beginPath();
      for (let i = 0; i < n; i++) {
        const v = arr[(histPos + i) % n];
        const x = (i / (n - 1)) * w;
        const y = yOf(meterPct(v));
        if (i) g.lineTo(x, y);
        else g.moveTo(x, y);
      }
      g.stroke();
    };
    line(histIn, 'rgba(148,163,184,0.7)');
    line(histOut, '#34D399');
  }
}

export const TARGET_PCT_MIN = Math.round(pctFromDb(TARGET_MIN_DB));
export const TARGET_PCT_MAX = Math.round(pctFromDb(TARGET_MAX_DB));
