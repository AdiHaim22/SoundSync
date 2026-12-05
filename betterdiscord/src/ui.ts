// SoundSync dashboard for BetterDiscord, in two sizes:
//   'page':    the plugin's settings page (stats, controls, participants, advanced)
//   'compact': the floating panel opened from the voice bar during a call
// Plain DOM, no framework. Rows are updated in place so controls keep focus.
// Colors follow Discord's theme variables, with SoundSync's own palette as fallback.

import {
  MAX_PROFILES,
  MAX_VOLUME,
  SMOOTHING,
  TRIM_RANGE_DB,
  activeProfile,
  type DesktopSettings,
  type Profile,
  type SmoothingId,
  type UserMode,
  type UserStatus,
  type UserView,
} from './core';

export interface DashboardHost {
  settings(): Readonly<DesktopSettings>;
  update(patch: Partial<DesktopSettings>): void;
  views(): UserView[];
  name(id: string): string;
  inCall(): boolean;
  resetLearning(): void;
  resetUser(id: string): void;
  setTrim(id: string, db: number): void;
  setAuto(id: string, on: boolean): void;
  /** Auto (normalized), a fixed manual volume, or silenced by SoundSync. */
  setMode(id: string, mode: UserMode, manualVolume?: number): void;
  applyProfile(p: Profile): void;
  /** Returns false if the profile could not be saved (list full). */
  saveProfile(name: string): boolean;
  deleteProfile(name: string): void;
  /** Small UI state that outlives the panel (e.g. "hint seen"). */
  loadUi(): Record<string, unknown>;
  saveUi(data: Record<string, unknown>): void;
  /** Registers an open dashboard so the plugin can close it on stop. Returns the unregister function. */
  track(d: Dashboard): () => void;
}

export type DashboardMode = 'page' | 'compact';

const TARGET_MIN_DB = -30;
const TARGET_MAX_DB = 0;
const METER_FLOOR_DB = -60;
const METER_DECAY_DB_PER_S = 30;
const REFRESH_MS = 100;
/** Someone who spoke within this time stays at the top of the list. */
const SPEAKER_HOLD_MS = 4000;
/** Re-sort at most this often, so rows don't jump around. */
const RESORT_MS = 1000;
/** A settings-page dashboard that was never shown within this time is dropped. */
const ATTACH_GRACE_MS = 10000;

export const targetToPercent = (db: number) => Math.round(((db - TARGET_MIN_DB) / (TARGET_MAX_DB - TARGET_MIN_DB)) * 100);
export const percentToTarget = (p: number) => Math.round(TARGET_MIN_DB + (p / 100) * (TARGET_MAX_DB - TARGET_MIN_DB));

function fmtDb(db: number): string {
  if (!Number.isFinite(db) || db <= -100) return '–';
  const r = Math.round(db * 10) / 10;
  return `${r > 0 ? '+' : ''}${r.toFixed(1)}`;
}

const meterPct = (db: number) => Math.max(0, Math.min(100, ((db - METER_FLOOR_DB) / -METER_FLOOR_DB) * 100));

const STATUS_TEXT: Record<UserStatus, string> = {
  balancing: '',
  learning: 'learning…',
  limit: '',
  off: 'off',
  excluded: 'excluded',
  muted: 'muted',
  manual: '',
  silenced: 'silenced',
};
const STATUS_HINT: Record<UserStatus, string> = {
  balancing: 'Being balanced',
  learning: 'Not heard enough speech yet. The correction starts after a few seconds of talking.',
  limit: 'At the limit: the correction is as large as your Max boost / Max cut allow.',
  off: 'SoundSync is off: Discord volume in use',
  excluded: 'Auto-balance is off for this person: Discord volume in use',
  muted: 'Muted in Discord: left alone',
  manual: 'Fixed volume set by you (click the name to change)',
  silenced: 'Silenced by SoundSync for this call (click the name to change)',
};

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export const STYLE_ID = 'soundsync-style';
export const CSS = `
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
.ss-details summary::before{content:'▸ '}
.ss-details[open] summary::before{content:'▾ '}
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
  b.type = 'button';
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
  detail: HTMLElement;
  dot: HTMLElement;
  name: HTMLElement;
  trimTag: HTMLElement;
  inMeter: HTMLElement;
  outMeter: HTMLElement;
  inBar: HTMLElement;
  outBar: HTMLElement;
  gain: HTMLElement;
  auto: HTMLButtonElement;
  trimRange: HTMLInputElement;
  trimValue: HTMLElement;
  modeButtons: { mode: UserMode; b: HTMLButtonElement }[];
  autoPart: HTMLElement;
  manualPart: HTMLElement;
  silencedPart: HTMLElement;
  manualRange: HTMLInputElement;
  manualValue: HTMLElement;
  inDb: number;
  outDb: number;
}

function trimText(db: number): string {
  return db === 0 ? 'Same as everyone' : `${db > 0 ? '+' : ''}${db} dB ${db > 0 ? 'louder' : 'quieter'}`;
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
  private timer: ReturnType<typeof setInterval> | null;
  private last = performance.now();
  private created = performance.now();
  private wasConnected = false;
  private lastSpoke = new Map<string, number>();
  private order: string[] = [];
  private lastSort = 0;
  private openId: string | null = null;
  /** True while the pointer is over the list: keep the order still so clicks land where aimed. */
  private hovering = false;
  private untrack: () => void;
  /** Header row: the floating panel adds its pin button here and uses it as a drag handle. */
  head!: HTMLElement;
  private chips!: HTMLElement;
  private advRefs: { range: HTMLInputElement; value: HTMLElement; unit: string; get: (s: DesktopSettings) => number }[] = [];

  constructor(private host: DashboardHost, private mode: DashboardMode) {
    this.element = this.build();
    this.untrack = host.track(this);
    this.refresh();
    this.timer = setInterval(() => {
      // The settings page has no close hook: stop once BetterDiscord removed it,
      // or if it was never shown at all.
      const connected = this.element.isConnected;
      if (connected) this.wasConnected = true;
      else if (this.wasConnected || performance.now() - this.created > ATTACH_GRACE_MS) return this.destroy();
      this.refresh();
    }, REFRESH_MS);
  }

  destroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.untrack();
  }

  private build(): HTMLElement {
    const s = this.host.settings();
    const root = el('div', `ss-root ss-${this.mode}`);

    // Header: logo, name, status, power.
    const head = el('div', 'ss-head');
    this.head = head;
    const titles = el('div', 'ss-grow');
    titles.append(el('div', 'ss-title', 'SoundSync'));
    this.sub = el('div', 'ss-sub');
    this.sub.setAttribute('aria-live', 'polite');
    titles.append(this.sub);
    this.power = switchButton(s.enabled, 'SoundSync on/off', (on) => this.host.update({ enabled: on }));
    head.append(logo(), titles, this.power);
    root.append(head);

    if (this.mode === 'compact' && !this.host.loadUi().hintSeen) {
      const hint = el('div', 'ss-hint');
      const text = el(
        'span',
        undefined,
        'SoundSync learns each person while they talk, so corrections appear after a few seconds. Your Discord volume sliders are never changed. Click a name for personal settings.',
      );
      const close = el('button', undefined, '×');
      close.setAttribute('aria-label', 'Dismiss');
      close.onclick = () => {
        hint.remove();
        this.host.saveUi({ ...this.host.loadUi(), hintSeen: true });
      };
      hint.append(text, close);
      root.append(hint);
    }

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
    tr.setAttribute('aria-label', 'Target volume');
    tr.oninput = () => {
      tv.textContent = `${tr.value}%`;
      this.host.update({ targetDb: percentToTarget(Number(tr.value)) });
    };
    this.targetRange = tr;
    this.targetValue = tv;
    target.append(tl, tr);
    root.append(target);

    // Quick profiles.
    const profiles = el('div');
    profiles.append(el('div', 'ss-label', 'Profiles'));
    this.chips = el('div', 'ss-chips');
    profiles.append(this.chips);
    root.append(profiles);
    this.renderChips();

    // Reaction speed.
    const speed = el('div');
    speed.append(el('div', 'ss-label', 'Reaction speed'));
    const seg = el('div', 'ss-seg');
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', 'Reaction speed');
    for (const [id, p] of Object.entries(SMOOTHING)) {
      const b = el('button', undefined, p.label);
      b.type = 'button';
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
    this.list.onmouseenter = () => (this.hovering = true);
    this.list.onmouseleave = () => (this.hovering = false);
    this.empty = el('div', 'ss-empty', 'Join a voice channel to see who is in the call.');
    root.append(colhead, this.list, this.empty);

    if (this.mode === 'compact') root.append(this.advanced());

    if (this.mode === 'page') {
      const legend = el('div', 'ss-legend');
      const a = el('span');
      a.append(el('i'), 'Incoming level');
      const b = el('span');
      b.append(el('i', 'out'), 'What you hear');
      legend.append(a, b, el('span', undefined, 'Click a name for personal settings.'));
      root.append(legend);

      root.append(this.advanced());

      root.append(
        el(
          'div',
          'ss-note',
          'Evens out how loud each person sounds, on your side only. Changes apply to the call only and never touch your saved Discord volume sliders; turning SoundSync off gives everyone their slider volume back. During a call, open the small panel with the SoundSync button next to Voice Connected, or Ctrl+Alt+S. Right-click a person for a quick Auto-balance switch.',
        ),
      );
    }
    return root;
  }

  private advanced(): HTMLElement {
    const s = this.host.settings();
    const adv = el('details', 'ss-details');
    adv.append(el('summary', undefined, this.mode === 'page' ? 'Advanced' : 'More settings'));
    const body = el('div');
    body.append(
      this.slider('Max boost', 0, 6, s.maxBoostDb, 'dB', 'Discord allows up to +6 dB per person.', (v) => this.host.update({ maxBoostDb: v }), (x) => x.maxBoostDb),
      this.slider('Max cut', 0, 30, s.maxCutDb, 'dB', 'How far a loud person can be turned down.', (v) => this.host.update({ maxCutDb: v }), (x) => x.maxCutDb),
    );
    const reset = el('button', 'ss-btn', 'Reset learned levels');
    reset.type = 'button';
    reset.title = 'Forget what was learned about everyone; SoundSync relearns as people talk';
    reset.onclick = () => this.host.resetLearning();
    body.append(reset);
    adv.append(body);
    return adv;
  }

  private renderChips(): void {
    const s = this.host.settings();
    const active = activeProfile(s);
    this.chips.replaceChildren();
    for (const p of s.profiles) {
      const chip = el('button', `ss-chip${p === active ? ' on' : ''}`);
      chip.type = 'button';
      chip.title = `Target ${targetToPercent(p.targetDb)}%, ${SMOOTHING[p.smoothing].label}, boost ${p.maxBoostDb} dB, cut ${p.maxCutDb} dB`;
      chip.setAttribute('aria-pressed', String(p === active));
      chip.append(p.name);
      const x = el('span', 'ss-x', '×');
      x.setAttribute('role', 'button');
      x.setAttribute('aria-label', `Delete profile ${p.name}`);
      x.title = 'Delete profile';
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
      const add = el('button', 'ss-chip ss-add', '+ Save current');
      add.type = 'button';
      add.title = 'Save the current target, reaction speed and limits as a profile';
      add.onclick = () => {
        const form = el('div', 'ss-save');
        const input = el('input');
        input.placeholder = 'Profile name';
        input.maxLength = 24;
        const ok = el('button', 'ss-btn', 'Save');
        ok.type = 'button';
        const cancel = el('button', 'ss-btn', 'Cancel');
        cancel.type = 'button';
        const submit = () => {
          const name = input.value.trim();
          if (!name) return input.focus();
          if (this.host.saveProfile(name)) this.renderChips();
        };
        ok.onclick = submit;
        cancel.onclick = () => this.renderChips();
        input.onkeydown = (e) => {
          e.stopPropagation(); // keep Discord's own shortcuts out while typing
          if (e.key === 'Enter') submit();
          if (e.key === 'Escape') this.renderChips();
        };
        form.append(input, ok, cancel);
        add.replaceWith(form);
        input.focus();
      };
      this.chips.append(add);
    }
  }

  private slider(
    label: string,
    min: number,
    max: number,
    value: number,
    unit: string,
    hint: string,
    onChange: (v: number) => void,
    get?: (s: DesktopSettings) => number,
  ) {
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
    r.setAttribute('aria-label', label);
    r.oninput = () => {
      v.textContent = `${r.value} ${unit}`;
      onChange(Number(r.value));
    };
    wrap.append(l, r, el('div', 'ss-note', hint));
    if (get) this.advRefs.push({ range: r, value: v, unit, get });
    return wrap;
  }

  private makeRow(id: string): RowRefs {
    const row = el('div', 'ss-row');
    const name = el('button', 'ss-name');
    name.type = 'button';
    name.setAttribute('aria-expanded', 'false');
    const dot = el('span', 'ss-dot');
    const trimTag = el('span', 'ss-trimtag');
    const label = el('span', 'ss-nm');
    name.append(dot, label, trimTag);
    const meters = el('div', 'ss-meters');
    const inM = el('div', 'ss-meter');
    const outM = el('div', 'ss-meter out');
    for (const [m, title] of [
      [inM, 'Incoming level'],
      [outM, 'What you hear'],
    ] as const) {
      m.setAttribute('role', 'meter');
      m.setAttribute('aria-label', title);
      m.setAttribute('aria-valuemin', '0');
      m.setAttribute('aria-valuemax', '100');
      m.title = title;
    }
    const inBar = el('i');
    const outBar = el('i');
    inM.append(inBar);
    outM.append(outBar);
    meters.append(inM, outM);
    const gain = el('div', 'ss-gain');
    const auto = switchButton(true, 'Auto-balance', (on) => this.host.setAuto(id, on), true);
    row.append(name, meters, gain, auto);

    // Per-person details, opened by clicking the name.
    const detail = el('div', 'ss-detail');
    const tl = el('div', 'ss-label');
    const trimValue = el('span');
    tl.append(el('span', undefined, 'Personal target'), trimValue);
    const trimRange = el('input', 'ss-range');
    trimRange.type = 'range';
    trimRange.min = String(-TRIM_RANGE_DB);
    trimRange.max = String(TRIM_RANGE_DB);
    trimRange.step = '1';
    trimRange.setAttribute('aria-label', 'Personal target');
    trimRange.oninput = () => {
      trimValue.textContent = trimText(Number(trimRange.value));
      this.host.setTrim(id, Number(trimRange.value));
    };
    const actions = el('div', 'ss-detail-actions');
    const resetTrim = el('button', 'ss-btn', 'Same as everyone');
    resetTrim.type = 'button';
    resetTrim.onclick = () => {
      trimRange.value = '0';
      trimValue.textContent = trimText(0);
      this.host.setTrim(id, 0);
    };
    const relearn = el('button', 'ss-btn', 'Relearn this person');
    relearn.type = 'button';
    relearn.title = 'Forget what was learned, e.g. after a shout or a noise burst';
    relearn.onclick = () => this.host.resetUser(id);
    actions.append(resetTrim, relearn);

    // Mode: Auto (balanced) / Manual (fixed volume) / Mute (silenced by SoundSync).
    const modeSeg = el('div', 'ss-seg');
    modeSeg.setAttribute('role', 'group');
    modeSeg.setAttribute('aria-label', 'Mode');
    const modeButtons: { mode: UserMode; b: HTMLButtonElement }[] = [];
    const modes: [UserMode, string, string][] = [
      ['auto', 'Auto', 'Balanced automatically'],
      ['manual', 'Manual', 'A fixed volume you choose'],
      ['silenced', 'Mute', 'Silent for this call (SoundSync only; Discord mute is separate)'],
    ];
    for (const [mode, text, title] of modes) {
      const b = el('button', undefined, text);
      b.type = 'button';
      b.title = title;
      b.onclick = () => {
        const v = this.host.views().find((x) => x.id === id);
        this.host.setMode(id, mode, mode === 'manual' ? Number(manualRange.value) : undefined);
        if (v) this.applyMode(this.rows.get(id)!, mode);
      };
      modeButtons.push({ mode, b });
      modeSeg.append(b);
    }

    const autoPart = el('div', 'ss-detail-part');
    autoPart.append(tl, trimRange, el('div', 'ss-note', 'Keep this person a bit louder or quieter than everyone else.'), actions);

    const manualPart = el('div', 'ss-detail-part');
    const ml = el('div', 'ss-label');
    const manualValue = el('span', undefined, '100%');
    ml.append(el('span', undefined, 'Volume'), manualValue);
    const manualRange = el('input', 'ss-range');
    manualRange.type = 'range';
    manualRange.min = '0';
    manualRange.max = String(MAX_VOLUME);
    manualRange.step = '5';
    manualRange.value = '100';
    manualRange.setAttribute('aria-label', 'Manual volume');
    manualRange.oninput = () => {
      manualValue.textContent = `${manualRange.value}%`;
      this.host.setMode(id, 'manual', Number(manualRange.value));
    };
    manualPart.append(ml, manualRange, el('div', 'ss-note', 'A fixed volume for this call; 100% is unchanged. Your Discord slider is not touched.'));

    const silencedPart = el('div', 'ss-detail-part');
    silencedPart.append(el('div', 'ss-note', 'Silent on your side for this call. Switch back to Auto or Manual to hear them again.'));

    detail.append(modeSeg, autoPart, manualPart, silencedPart);

    name.onclick = () => {
      this.openId = this.openId === id ? null : id;
      for (const [rid, r] of this.rows) {
        const open = rid === this.openId;
        r.detail.classList.toggle('ss-show', open);
        r.row.classList.toggle('ss-open', open);
        r.name.parentElement?.setAttribute('aria-expanded', String(open));
      }
    };

    const refs: RowRefs = {
      row, detail, dot, name: label, trimTag, inMeter: inM, outMeter: outM, inBar, outBar, gain, auto, trimRange, trimValue,
      modeButtons, autoPart, manualPart, silencedPart, manualRange, manualValue, inDb: -120, outDb: -120,
    };
    this.applyMode(refs, 'auto');
    return refs;
  }

  private applyMode(r: RowRefs, mode: UserMode): void {
    for (const { mode: m, b } of r.modeButtons) b.setAttribute('aria-pressed', String(m === mode));
    r.autoPart.style.display = mode === 'auto' ? '' : 'none';
    r.manualPart.style.display = mode === 'manual' ? '' : 'none';
    r.silencedPart.style.display = mode === 'silenced' ? '' : 'none';
  }

  /** Reflect settings changed elsewhere (the other view). Leaves a slider alone while it is being dragged. */
  private syncControls(): void {
    const s = this.host.settings();
    for (const { id, b } of this.segButtons) b.setAttribute('aria-pressed', String(s.smoothing === id));
    for (const a of this.advRefs) {
      const want = a.get(s);
      if (document.activeElement !== a.range && Number(a.range.value) !== want) {
        a.range.value = String(want);
        a.value.textContent = `${want} ${a.unit}`;
      }
    }
    const active = activeProfile(s)?.name ?? null;
    const shown = this.chips.querySelector('.ss-chip.on')?.firstChild?.textContent ?? null;
    const editing = !!this.chips.querySelector('input');
    if (!editing && (active !== shown || this.chips.childElementCount !== s.profiles.length + (s.profiles.length < MAX_PROFILES ? 1 : 0)))
      this.renderChips();
    const pct = targetToPercent(s.targetDb);
    if (document.activeElement !== this.targetRange && percentToTarget(Number(this.targetRange.value)) !== s.targetDb) {
      this.targetRange.value = String(pct);
      this.targetValue.textContent = `${pct}%`;
    }
  }

  /** Recent speakers first, then by name. Re-sorted at most once a second. */
  private sortOrder(views: UserView[], now: number): string[] {
    for (const v of views) if (v.speaking) this.lastSpoke.set(v.id, now);
    const ids = new Set(views.map((v) => v.id));
    const sameSet = this.order.length === ids.size && this.order.every((id) => ids.has(id));
    if (sameSet && (this.hovering || this.openId !== null || now - this.lastSort < RESORT_MS)) return this.order;
    this.lastSort = now;
    const recent = (id: string) => now - (this.lastSpoke.get(id) ?? -Infinity) < SPEAKER_HOLD_MS;
    this.order = [...ids].sort((a, b) => {
      const ra = recent(a) ? 0 : 1;
      const rb = recent(b) ? 0 : 1;
      return ra - rb || this.host.name(a).localeCompare(this.host.name(b));
    });
    return this.order;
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
    const balanced = views.filter((v) => v.volume !== null).length;
    this.sub.textContent = !inCall
      ? 'Not in a voice call'
      : !s.enabled
        ? 'Off: Discord volumes in use'
        : `Balancing ${balanced} of ${views.length}`;
    if (this.statIn) this.statIn.textContent = String(views.length);
    if (this.statSpeaking) this.statSpeaking.textContent = String(speaking);
    if (this.statBalanced) this.statBalanced.textContent = String(balanced);
    this.syncControls();

    const byId = new Map(views.map((v) => [v.id, v]));
    for (const id of this.sortOrder(views, now)) {
      const v = byId.get(id)!;
      let r = this.rows.get(id);
      if (!r) {
        r = this.makeRow(id);
        this.rows.set(id, r);
      }
      // Keep DOM order equal to the sort order (no-op when already in place).
      this.list.append(r.row, r.detail);

      const controlled = v.volume !== null;
      const outDb = v.inDb + (controlled ? v.gainDb : 0);
      r.inDb = Math.max(v.inDb, r.inDb - decay);
      r.outDb = Math.max(outDb, r.outDb - decay);
      const name = this.host.name(id);
      r.name.textContent = name;
      r.trimTag.textContent = v.trimDb ? `${v.trimDb > 0 ? '+' : ''}${v.trimDb}` : '';
      r.trimTag.title = v.trimDb ? `Personal target: ${trimText(v.trimDb)}` : '';
      r.dot.classList.toggle('on', v.speaking);
      const inPct = meterPct(r.inDb);
      const outPct = meterPct(r.outDb);
      r.inBar.style.width = `${inPct}%`;
      r.outBar.style.width = `${outPct}%`;
      r.inMeter.setAttribute('aria-valuenow', String(Math.round(inPct)));
      r.outMeter.setAttribute('aria-valuenow', String(Math.round(outPct)));

      const showDb = v.status === 'balancing' || v.status === 'limit';
      r.gain.textContent =
        v.status === 'manual' && v.manualVolume !== null
          ? `${Math.round(v.manualVolume)}% fixed`
          : showDb
            ? `${fmtDb(v.gainDb)} dB${v.status === 'limit' ? ' · max' : ''}`
            : STATUS_TEXT[v.status];
      this.applyMode(r, v.mode);
      if (v.manualVolume !== null && document.activeElement !== r.manualRange) {
        r.manualRange.value = String(Math.round(v.manualVolume));
        r.manualValue.textContent = `${Math.round(v.manualVolume)}%`;
      }
      r.gain.title = STATUS_HINT[v.status];
      r.gain.className = `ss-gain${showDb && v.gainDb > 0.5 ? ' up' : showDb && v.gainDb < -0.5 ? ' down' : ''}`;
      r.row.classList.toggle('ss-off', !controlled);
      r.auto.setAttribute('aria-checked', String(!v.excluded));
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
    this.empty.style.display = views.length ? 'none' : '';
  }
}
