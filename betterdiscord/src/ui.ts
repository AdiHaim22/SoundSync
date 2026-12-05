// SoundSync dashboard for BetterDiscord, in two sizes:
//   'page':    the plugin's settings page (stats, controls, participants, advanced)
//   'compact': the floating panel opened from the voice bar during a call
// Plain DOM, no framework. Rows are updated in place so controls keep focus.

import { SMOOTHING, type DesktopSettings, type SmoothingId, type UserView } from './core';

export interface DashboardHost {
  settings(): Readonly<DesktopSettings>;
  update(patch: Partial<DesktopSettings>): void;
  views(): UserView[];
  name(id: string): string;
  inCall(): boolean;
  resetLearning(): void;
}

export type DashboardMode = 'page' | 'compact';

const TARGET_MIN_DB = -30;
const TARGET_MAX_DB = 0;
const METER_FLOOR_DB = -60;
const METER_DECAY_DB_PER_S = 30;
const REFRESH_MS = 100;

export const targetToPercent = (db: number) => Math.round(((db - TARGET_MIN_DB) / (TARGET_MAX_DB - TARGET_MIN_DB)) * 100);
export const percentToTarget = (p: number) => Math.round(TARGET_MIN_DB + (p / 100) * (TARGET_MAX_DB - TARGET_MIN_DB));

function fmtDb(db: number): string {
  if (!Number.isFinite(db) || db <= -100) return '–';
  const r = Math.round(db * 10) / 10;
  return `${r > 0 ? '+' : ''}${r.toFixed(1)}`;
}

const meterPct = (db: number) =>
  Math.max(0, Math.min(100, ((db - METER_FLOOR_DB) / -METER_FLOOR_DB) * 100));

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export const STYLE_ID = 'soundsync-style';
export const CSS = `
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
.ss-details summary::before{content:'▸ '}
.ss-details[open] summary::before{content:'▾ '}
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

function logo(): HTMLElement {
  const l = el('div', 'ss-logo');
  for (const h of [8, 12, 12, 10]) {
    const i = el('i');
    i.style.height = `${h}px`;
    l.append(i);
  }
  return l;
}

export function switchButton(checked: boolean, label: string, onChange: (on: boolean) => void, small = false): HTMLButtonElement {
  const b = el('button', `ss-switch${small ? ' ss-small' : ''}`);
  b.setAttribute('role', 'switch');
  b.setAttribute('aria-label', label);
  b.title = label;
  b.setAttribute('aria-checked', String(checked));
  b.onclick = (e) => {
    e.stopPropagation();
    const on = b.getAttribute('aria-checked') !== 'true';
    b.setAttribute('aria-checked', String(on));
    onChange(on);
  };
  return b;
}

interface RowRefs {
  row: HTMLElement;
  dot: HTMLElement;
  name: HTMLElement;
  inBar: HTMLElement;
  outBar: HTMLElement;
  gain: HTMLElement;
  auto: HTMLButtonElement;
  inDb: number;
  outDb: number;
}

export class Dashboard {
  readonly element: HTMLElement;
  private rows = new Map<string, RowRefs>();
  private list!: HTMLElement;
  private empty!: HTMLElement;
  private power!: HTMLButtonElement;
  private sub!: HTMLElement;
  private statIn?: HTMLElement;
  private statSpeaking?: HTMLElement;
  private statBalanced?: HTMLElement;
  private targetRange!: HTMLInputElement;
  private targetValue!: HTMLElement;
  private segButtons: { id: string; b: HTMLButtonElement }[] = [];
  private timer: ReturnType<typeof setInterval>;
  private last = performance.now();

  constructor(private host: DashboardHost, private mode: DashboardMode) {
    this.element = this.build();
    this.refresh();
    this.timer = setInterval(() => {
      // The settings page has no close hook: stop once BetterDiscord removed it.
      if (!this.element.isConnected && this.wasConnected) return this.destroy();
      if (this.element.isConnected) this.wasConnected = true;
      this.refresh();
    }, REFRESH_MS);
  }
  private wasConnected = false;

  destroy(): void {
    clearInterval(this.timer);
  }

  private build(): HTMLElement {
    const s = this.host.settings();
    const root = el('div', `ss-root ss-${this.mode}`);

    // Header: logo, name, status, power.
    const head = el('div', 'ss-head');
    const titles = el('div', 'ss-grow');
    titles.append(el('div', 'ss-title', 'SoundSync'));
    this.sub = el('div', 'ss-sub');
    titles.append(this.sub);
    this.power = switchButton(s.enabled, 'SoundSync on/off', (on) => this.host.update({ enabled: on }));
    head.append(logo(), titles, this.power);
    root.append(head);

    if (this.mode === 'page') {
      const stats = el('div', 'ss-stats');
      const stat = (label: string) => {
        const box = el('div', 'ss-stat');
        const b = el('b', undefined, '0');
        box.append(el('span', 'ss-sub', label), b);
        stats.append(box);
        return b;
      };
      this.statIn = stat('In call');
      this.statSpeaking = stat('Speaking');
      this.statBalanced = stat('Balanced');
      root.append(stats);
    }

    // Target volume.
    const target = el('div', 'ss-card');
    const tl = el('div', 'ss-label');
    const tv = el('span', 'ss-big', `${targetToPercent(s.targetDb)}%`);
    tl.append(el('span', undefined, 'Target volume'), tv);
    const tr = el('input', 'ss-range');
    tr.type = 'range';
    tr.min = '0';
    tr.max = '100';
    tr.step = '1';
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

    // Reaction speed.
    const speed = el('div');
    speed.append(Object.assign(el('div', 'ss-label'), { textContent: 'Reaction speed' }));
    const seg = el('div', 'ss-seg');
    for (const [id, p] of Object.entries(SMOOTHING)) {
      const b = el('button', undefined, p.label);
      b.setAttribute('aria-pressed', String(s.smoothing === id));
      b.title = id === 'smooth' ? 'Fewer jumps, slower to adapt' : id === 'fast' ? 'Adapts quickly, can jump more' : 'Balanced';
      b.onclick = () => {
        this.host.update({ smoothing: id as SmoothingId });
        this.syncControls();
      };
      this.segButtons.push({ id, b });
      seg.append(b);
    }
    speed.append(seg);
    root.append(speed);

    // Participants.
    const colhead = el('div', 'ss-colhead');
    for (const t of ['Person', 'In / out', 'Correction', 'Auto']) colhead.append(el('span', undefined, t));
    this.list = el('div', 'ss-list');
    this.empty = el('div', 'ss-empty', 'Join a voice channel to see who is in the call.');
    root.append(colhead, this.list, this.empty);

    if (this.mode === 'page') {
      const legend = el('div', 'ss-legend');
      const a = el('span');
      a.append(el('i'), 'Incoming level');
      const b = el('span');
      b.append(el('i', 'out'), 'What you hear');
      legend.append(a, b);
      root.append(legend);

      const adv = el('details', 'ss-details');
      adv.append(el('summary', undefined, 'Advanced'));
      const body = el('div');
      body.append(
        this.slider('Max boost', 0, 6, s.maxBoostDb, 'dB', 'Discord allows up to +6 dB per person.', (v) => this.host.update({ maxBoostDb: v })),
        this.slider('Max cut', 0, 30, s.maxCutDb, 'dB', 'How far a loud person can be turned down.', (v) => this.host.update({ maxCutDb: v })),
      );
      const reset = el('button', 'ss-btn', 'Reset learned levels');
      reset.onclick = () => this.host.resetLearning();
      body.append(reset);
      adv.append(body);
      root.append(adv);

      root.append(
        el(
          'div',
          'ss-note',
          'Evens out how loud each person sounds, on your side only. Changes apply to the call only and never touch your saved Discord volume sliders; turning SoundSync off gives everyone their slider volume back. During a call, open this panel from the SoundSync button next to Voice Connected.',
        ),
      );
    }
    return root;
  }

  private slider(label: string, min: number, max: number, value: number, unit: string, hint: string, onChange: (v: number) => void) {
    const wrap = el('div');
    const l = el('div', 'ss-label');
    const v = el('span', undefined, `${value} ${unit}`);
    l.append(el('span', undefined, label), v);
    const r = el('input', 'ss-range');
    r.type = 'range';
    r.min = String(min);
    r.max = String(max);
    r.step = '1';
    r.value = String(value);
    r.oninput = () => {
      v.textContent = `${r.value} ${unit}`;
      onChange(Number(r.value));
    };
    wrap.append(l, r, el('div', 'ss-note', hint));
    return wrap;
  }

  private makeRow(id: string): RowRefs {
    const row = el('div', 'ss-row');
    const name = el('div', 'ss-name');
    const dot = el('span', 'ss-dot');
    const label = el('span');
    name.append(dot, label);
    const meters = el('div', 'ss-meters');
    const inM = el('div', 'ss-meter');
    const outM = el('div', 'ss-meter out');
    const inBar = el('i');
    const outBar = el('i');
    inM.append(inBar);
    outM.append(outBar);
    meters.append(inM, outM);
    const gain = el('div', 'ss-gain');
    const auto = switchButton(true, 'Automatic volume for this person', (on) => {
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
  private syncControls(): void {
    const s = this.host.settings();
    for (const { id, b } of this.segButtons) b.setAttribute('aria-pressed', String(s.smoothing === id));
    const pct = targetToPercent(s.targetDb);
    if (document.activeElement !== this.targetRange && percentToTarget(Number(this.targetRange.value)) !== s.targetDb) {
      this.targetRange.value = String(pct);
      this.targetValue.textContent = `${pct}%`;
    }
  }

  refresh(): void {
    const now = performance.now();
    const decay = (METER_DECAY_DB_PER_S * (now - this.last)) / 1000;
    this.last = now;
    const s = this.host.settings();
    const views = this.host.views();
    const inCall = this.host.inCall();

    this.power.setAttribute('aria-checked', String(s.enabled));
    const speaking = views.filter((v) => v.speaking).length;
    this.sub.textContent = !inCall
      ? 'Not in a voice call'
      : !s.enabled
        ? 'Off: Discord volumes in use'
        : `Balancing ${views.filter((v) => v.volume !== null).length} of ${views.length}`;
    if (this.statIn) this.statIn.textContent = String(views.length);
    if (this.statSpeaking) this.statSpeaking.textContent = String(speaking);
    if (this.statBalanced) this.statBalanced.textContent = String(views.filter((v) => v.volume !== null).length);
    this.syncControls();

    const seen = new Set<string>();
    const sorted = [...views].sort((a, b) => this.host.name(a.id).localeCompare(this.host.name(b.id)));
    for (const v of sorted) {
      seen.add(v.id);
      const r = this.rows.get(v.id) ?? this.makeRow(v.id);
      this.rows.set(v.id, r);
      this.list.append(r.row); // keeps sort order; no-op when already in place
      const controlled = v.volume !== null;
      const outDb = v.inDb + (controlled ? v.gainDb : 0);
      r.inDb = Math.max(v.inDb, r.inDb - decay);
      r.outDb = Math.max(outDb, r.outDb - decay);
      r.name.textContent = this.host.name(v.id);
      r.dot.classList.toggle('on', v.speaking);
      r.inBar.style.width = `${meterPct(r.inDb)}%`;
      r.outBar.style.width = `${meterPct(r.outDb)}%`;
      r.gain.textContent = controlled ? `${fmtDb(v.gainDb)} dB` : 'off';
      r.gain.className = `ss-gain${controlled && v.gainDb > 0.5 ? ' up' : controlled && v.gainDb < -0.5 ? ' down' : ''}`;
      r.row.classList.toggle('ss-off', !controlled);
      r.auto.setAttribute('aria-checked', String(!v.excluded));
    }
    for (const [id, r] of this.rows) {
      if (seen.has(id)) continue;
      r.row.remove();
      this.rows.delete(id);
    }
    this.empty.style.display = views.length ? 'none' : '';
  }
}
