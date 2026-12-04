// Popup controller. Settings live in chrome.storage.local (the content bridge
// forwards them to the page). Live state is polled from the active tab while
// the popup is open. With no Discord call, a clearly labelled simulation can
// be previewed instead (popup/sim.ts); it never writes the real settings.

import { DEFAULT_SETTINGS, sanitizeSettings, type Settings, type Snapshot, type UserPrefs } from '../src/messages';
import { icon } from './icons';
import { clampPct, dbFromPct, fmtDb, pctFromDb } from './levels';
import { SettingsPanel } from './settings-panel';
import { DEMO_ACCENTS, SimSource } from './sim';
import { chromeSource, chromeStore, memoryStore, type DataSource, type SettingsStore } from './source';
import { installTooltips } from './tooltip';
import { Detail, TARGET_PCT_MAX, TARGET_PCT_MIN, UserItem, type AppContext, type ViewMode } from './views';

const POLL_MS = 100;
const SAVE_DEBOUNCE_MS = 150;
const FILTER_REFRESH_MS = 1000;
const SPEAKING_RECENT_MS = 2500;
const UI_KEY = 'soundsync.ui';

type Filter = 'all' | 'speaking' | 'adjust' | 'muted' | 'excluded';
type Sort = 'name' | 'activity' | 'in' | 'out' | 'gain' | 'deviation';

interface UiPrefs {
  view: ViewMode;
  compact: boolean;
  sort: Sort;
}

const ACCENTS = ['#818CF8', '#38BDF8', '#F472B6', '#FB923C', '#2DD4BF', '#A78BFA', '#FACC15', '#4ADE80', '#F87171', '#60A5FA'];

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** Where this page is shown: the toolbar popup, Chrome's side panel, or a separate window. */
type Mode = 'popup' | 'panel' | 'window';
const MODE: Mode = location.pathname.endsWith('sidepanel.html')
  ? 'panel'
  : new URLSearchParams(location.search).get('mode') === 'window'
    ? 'window'
    : 'popup';
document.documentElement.classList.add(`mode-${MODE}`);
const WINDOW_URL = 'popup.html?mode=window';

function loadUi(): UiPrefs {
  const def: UiPrefs = { view: 'list', compact: false, sort: 'name' };
  try {
    return { ...def, ...(JSON.parse(localStorage.getItem(UI_KEY) ?? '{}') as Partial<UiPrefs>) };
  } catch {
    return def;
  }
}

class App implements AppContext {
  settings: Settings = structuredClone(DEFAULT_SETTINGS);
  ui = loadUi();
  compact = this.ui.compact;
  private store: SettingsStore = chromeStore;
  private source: DataSource = chromeSource;
  private items = new Map<string, UserItem>();
  private order: string[] = []; // sorted keys (stable between re-sorts)
  private shown: string[] = []; // keys currently in the DOM, in order
  private expanded = new Set<string>();
  private filter: Filter = 'all';
  private search = '';
  private filterAt = 0;
  private lastSnap: Snapshot | null = null;
  private connected: boolean | null = null;
  private saveTimer: number | undefined;
  private pollTimer: number | undefined;
  private rafPending = false;
  private observer: IntersectionObserver;
  private settingsPanel: SettingsPanel;
  private mixerDetail: { key: string; detail: Detail } | null = null;
  private generation = 0;

  private el = {
    app: $('app'),
    users: $('users'),
    empty: $('empty'),
    target: $<HTMLInputElement>('target'),
    targetValue: $<HTMLOutputElement>('targetValue'),
    autoBtn: $<HTMLButtonElement>('autoBtn'),
    resetBtn: $<HTMLButtonElement>('resetBtn'),
    desc: $('globalDesc'),
    pill: $('statusPill'),
    statConnected: $('statConnected'),
    statSpeaking: $('statSpeaking'),
    statBalanced: $('statBalanced'),
    channel: $('channelName'),
    search: $<HTMLInputElement>('search'),
    sort: $<HTMLSelectElement>('sort'),
    resort: $<HTMLButtonElement>('resortBtn'),
    viewSeg: $('viewSeg'),
    filters: $('filters'),
    colHead: $('colHead'),
    mixerDetail: $('mixerDetail'),
    simBanner: $('simBanner'),
    simCount: $<HTMLSelectElement>('simCount'),
    footStatus: $('footStatus'),
    footNote: $('footNote'),
    compactBtn: $<HTMLButtonElement>('compactBtn'),
    settingsBtn: $<HTMLButtonElement>('settingsBtn'),
  };

  constructor() {
    this.observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const item = this.items.get((e.target as HTMLElement).dataset.key ?? '');
          if (!item) continue;
          item.visible = e.isIntersecting;
          if (item.visible) item.render(performance.now(), true);
        }
      },
      { rootMargin: '80px' },
    );
    const app = this;
    this.settingsPanel = new SettingsPanel({
      get settings() {
        return app.settings;
      },
      update: (patch) => this.update(patch),
      nameOf: (key) => {
        const p = this.items.get(key)?.p;
        if (p?.serviceName) return p.name;
        return this.settings.users[key]?.name ?? p?.name ?? `User …${key.slice(-4)}`;
      },
      clearUser: (key) => this.replaceUser(key, null),
      clearAllUsers: () => this.update({ users: {} }),
      close: () => this.closeSettings(),
    });
    this.el.app.appendChild(this.settingsPanel.el);
    this.setupStatic();
    installTooltips(this.el.app);
  }

  // ---------- AppContext ----------

  isExpanded(key: string): boolean {
    return this.expanded.has(key);
  }

  toggleExpanded(key: string): void {
    if (this.expanded.has(key)) this.expanded.delete(key);
    else {
      if (this.ui.view === 'mixer') this.expanded.clear();
      this.expanded.add(key);
    }
    for (const it of this.items.values()) it.syncExpanded();
    this.syncMixerDetail();
  }

  setUser(key: string, patch: Partial<Record<keyof UserPrefs, unknown>>): void {
    const cur: Record<string, unknown> = { ...(this.settings.users[key] ?? {}) };
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) delete cur[k];
      else cur[k] = v;
    }
    // "auto" equal to the default for new users is not an individual setting.
    if (cur.auto === this.settings.autoNewUsers) delete cur.auto;
    this.replaceUser(key, cur as UserPrefs);
    if ('name' in patch) {
      if (this.ui.sort === 'name') this.resort();
      else this.applyOrder(true); // search results may change
    }
  }

  resetUser(key: string): void {
    void this.source.reset(key);
  }

  accent(key: string): string {
    if (DEMO_ACCENTS[key]) return DEMO_ACCENTS[key];
    let h = 0;
    for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) | 0;
    return ACCENTS[Math.abs(h) % ACCENTS.length];
  }

  // ---------- settings ----------

  private replaceUser(key: string, prefs: UserPrefs | null): void {
    const users = { ...this.settings.users };
    if (prefs && Object.keys(prefs).length) users[key] = prefs;
    else delete users[key];
    this.update({ users });
  }

  update(patch: Partial<Settings>): void {
    this.settings = sanitizeSettings({ ...this.settings, ...patch });
    this.source.setSettings(this.settings);
    clearTimeout(this.saveTimer);
    const store = this.store;
    const snapshot = this.settings;
    this.saveTimer = window.setTimeout(() => void store.save(snapshot), SAVE_DEBOUNCE_MS);
    for (const it of this.items.values()) it.recompute();
    this.renderGlobal();
    this.settingsPanel.render();
    this.filterAt = 0; // statuses may have changed
    this.scheduleRender();
  }

  // ---------- static wiring ----------

  private setupStatic(): void {
    const e = this.el;
    $('logo').innerHTML = icon('waveform', 18);
    $('searchIcon').innerHTML = icon('search', 14);
    $('sortIcon').innerHTML = icon('sort', 14);
    e.settingsBtn.innerHTML = icon('settings', 16);
    e.settingsBtn.dataset.tip = 'Audio settings';
    e.settingsBtn.setAttribute('aria-label', 'Audio settings');
    e.resetBtn.innerHTML = icon('reset', 15);
    e.resetBtn.dataset.tip = 'Reset: target back to 70% and re-measure everyone';
    e.resetBtn.setAttribute('aria-label', 'Reset target and re-measure everyone');
    e.resort.innerHTML = icon('reset', 13);
    e.resort.dataset.tip = 'Order is out of date: sort again';
    e.resort.setAttribute('aria-label', 'Sort again');
    e.target.min = String(TARGET_PCT_MIN);
    e.target.max = String(TARGET_PCT_MAX);
    const viewIcons = { list: 'list', cards: 'grid', mixer: 'mixer' } as const;
    const viewNames = { list: 'Compact list', cards: 'User cards', mixer: 'Audio mixer' };
    e.viewSeg.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((b) => {
      const v = b.dataset.view as ViewMode;
      b.innerHTML = icon(viewIcons[v], 15);
      b.dataset.tip = viewNames[v];
      b.setAttribute('aria-label', viewNames[v]);
    });

    e.target.addEventListener('input', () => {
      const pct = Number(e.target.value);
      this.update({ targetDb: Math.round(dbFromPct(pct) * 10) / 10 });
    });
    e.autoBtn.addEventListener('click', () => this.update({ enabled: !this.settings.enabled }));
    e.resetBtn.addEventListener('click', () => {
      this.update({ targetDb: DEFAULT_SETTINGS.targetDb });
      void this.source.reset();
    });
    e.compactBtn.addEventListener('click', () => {
      this.compact = !this.compact;
      this.ui.compact = this.compact;
      this.saveUi();
      this.applyUiClasses();
      this.rebuildAll();
    });
    e.settingsBtn.addEventListener('click', () => this.openSettings());
    this.setupPlacement();
    e.search.addEventListener('input', () => {
      this.search = e.search.value.trim().toLowerCase();
      this.applyOrder(true);
    });
    e.sort.value = this.ui.sort;
    e.sort.addEventListener('change', () => {
      this.ui.sort = e.sort.value as Sort;
      this.saveUi();
      this.resort();
    });
    e.resort.addEventListener('click', () => this.resort());
    e.viewSeg.addEventListener('click', (ev) => {
      const b = (ev.target as Element).closest<HTMLElement>('[data-view]');
      if (!b) return;
      this.ui.view = b.dataset.view as ViewMode;
      this.saveUi();
      if (this.ui.view === 'mixer' && this.expanded.size > 1) {
        const first = [...this.expanded][0];
        this.expanded = new Set([first]);
      }
      this.applyUiClasses();
      this.rebuildAll();
    });
    e.filters.addEventListener('click', (ev) => {
      const b = (ev.target as Element).closest<HTMLElement>('[data-filter]');
      if (!b) return;
      this.filter = b.dataset.filter as Filter;
      this.applyUiClasses();
      this.applyOrder(true);
    });
    // Arrow keys move between rows/cards/strips.
    e.users.addEventListener('keydown', (ev) => {
      if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(ev.key)) return;
      const t = ev.target as HTMLElement;
      if (!t.matches('.urow-main, .ucard-main, .strip-head')) return;
      const all = [...e.users.querySelectorAll<HTMLElement>('.urow-main, .ucard-main, .strip-head')];
      const i = all.indexOf(t);
      const fwd = ev.key === 'ArrowDown' || ev.key === 'ArrowLeft'; // RTL: left is "next"
      const next = all[i + (fwd ? 1 : -1)];
      if (next) {
        ev.preventDefault();
        next.focus();
      }
    });
    e.simCount.addEventListener('change', () => {
      if (this.source instanceof SimSource) {
        this.source.setCount(Number(e.simCount.value));
        void this.pollOnce();
      }
    });
    $('simExit').addEventListener('click', () => void this.stopSimulation());
    // Sticky global panel collapses to its essentials once the list is scrolled.
    const scroller = $('scroller');
    scroller.addEventListener(
      'scroll',
      () => {
        const on = e.app.classList.contains('scrolled');
        if (!on && scroller.scrollTop > 120) e.app.classList.add('scrolled');
        else if (on && scroller.scrollTop < 40) e.app.classList.remove('scrolled');
      },
      { passive: true },
    );
    document.addEventListener('keydown', (ev) => {
      if (ev.key === '/' && document.activeElement?.tagName !== 'INPUT') {
        ev.preventDefault();
        e.search.focus();
      }
    });
    this.applyUiClasses();
  }

  /** Buttons to move the dashboard into Chrome's side panel or its own window. */
  private setupPlacement(): void {
    if (typeof chrome === 'undefined' || !chrome.windows) return; // dev preview
    const panelBtn = $<HTMLButtonElement>('panelBtn');
    const popoutBtn = $<HTMLButtonElement>('popoutBtn');
    const label = (b: HTMLButtonElement, name: 'panel' | 'popout', text: string) => {
      b.innerHTML = icon(name, 16);
      b.dataset.tip = text;
      b.setAttribute('aria-label', text);
      b.hidden = false;
    };
    if (MODE !== 'panel' && chrome.sidePanel?.open) {
      label(panelBtn, 'panel', 'Open in the side panel (stays open next to Discord)');
      // sidePanel.open() must run directly in the click, so the window id is looked up beforehand.
      let windowId: number | undefined;
      const refresh = () =>
        void chrome.windows.getLastFocused({ windowTypes: ['normal'] }).then((w) => (windowId = w.id));
      refresh();
      panelBtn.addEventListener('pointerenter', refresh);
      panelBtn.addEventListener('focus', refresh);
      panelBtn.addEventListener('click', () => {
        if (windowId === undefined) return;
        void chrome.sidePanel.open({ windowId }).then(() => {
          if (MODE === 'popup') window.close();
        });
      });
    }
    if (MODE !== 'window') {
      label(popoutBtn, 'popout', 'Open in a separate window');
      popoutBtn.addEventListener('click', async () => {
        const url = chrome.runtime.getURL(WINDOW_URL);
        const [existing] = await chrome.runtime.getContexts({ documentUrls: [url] });
        if (existing?.windowId !== undefined && existing.windowId >= 0) {
          await chrome.windows.update(existing.windowId, { focused: true });
        } else {
          await chrome.windows.create({ url, type: 'popup', width: 700, height: 680 });
        }
        if (MODE === 'popup') window.close();
      });
    }
  }

  private saveUi(): void {
    try {
      localStorage.setItem(UI_KEY, JSON.stringify(this.ui));
    } catch {
      /* not important */
    }
  }

  private applyUiClasses(): void {
    const e = this.el;
    e.app.classList.toggle('compact', this.compact);
    e.users.className = `users view-${this.ui.view}`;
    e.colHead.hidden = this.ui.view !== 'list';
    e.compactBtn.innerHTML = icon(this.compact ? 'maximize' : 'minimize', 16);
    e.compactBtn.setAttribute('aria-pressed', String(this.compact));
    const tip = this.compact ? 'Comfortable density' : 'Compact density';
    e.compactBtn.dataset.tip = tip;
    e.compactBtn.setAttribute('aria-label', tip);
    e.viewSeg
      .querySelectorAll<HTMLElement>('[data-view]')
      .forEach((b) => b.setAttribute('aria-checked', String(b.dataset.view === this.ui.view)));
    e.filters
      .querySelectorAll<HTMLElement>('[data-filter]')
      .forEach((b) => b.setAttribute('aria-checked', String(b.dataset.filter === this.filter)));
  }

  private openSettings(): void {
    this.settingsPanel.open();
    this.el.app.classList.add('sheet-open');
  }

  private closeSettings(): void {
    this.settingsPanel.close();
    this.el.app.classList.remove('sheet-open');
    this.el.settingsBtn.focus();
  }

  // ---------- data ----------

  async start(): Promise<void> {
    // Outside the extension (dev preview page) there is no chrome.* API: simulation only.
    const inExtension = typeof chrome !== 'undefined' && !!chrome.storage?.local;
    if (!inExtension) this.store = memoryStore(DEFAULT_SETTINGS);
    $('simExit').hidden = !inExtension;
    this.settings = await this.store.load();
    this.renderGlobal();
    if (!inExtension || new URLSearchParams(location.search).has('sim')) await this.startSimulation();
    else this.loop();
  }

  private loop(): void {
    const gen = this.generation;
    void this.pollOnce().finally(() => {
      if (gen === this.generation) this.pollTimer = window.setTimeout(() => this.loop(), POLL_MS);
    });
  }

  private async pollOnce(): Promise<void> {
    const gen = this.generation;
    const snap = await this.source.poll();
    if (gen !== this.generation) return;
    this.ingest(snap);
  }

  private async startSimulation(): Promise<void> {
    this.generation++;
    clearTimeout(this.pollTimer);
    this.store = memoryStore(this.settings);
    this.source = new SimSource(this.settings, Number(this.el.simCount.value));
    this.clearItems();
    this.loop();
  }

  private async stopSimulation(): Promise<void> {
    this.generation++;
    clearTimeout(this.pollTimer);
    this.source.dispose();
    this.source = chromeSource;
    this.store = chromeStore;
    this.settings = await chromeStore.load();
    this.clearItems();
    this.renderGlobal();
    this.settingsPanel.render();
    this.loop();
  }

  private clearItems(): void {
    for (const it of this.items.values()) if (it.el) this.observer.unobserve(it.el);
    this.items.clear();
    this.order = [];
    this.shown = [];
    this.expanded.clear();
    this.el.users.replaceChildren();
    this.syncMixerDetail();
    this.connected = null;
  }

  private ingest(snap: Snapshot | null): void {
    this.lastSnap = snap;
    const now = performance.now();
    if (!snap) {
      if (this.connected !== false) {
        this.connected = false;
        this.clearItems();
        this.connected = false;
      }
      this.renderGlobal();
      this.renderEmpty();
      return;
    }
    this.connected = true;

    let membership = false;
    const seen = new Set<string>();
    for (const p of snap.participants) {
      seen.add(p.key);
      const it = this.items.get(p.key);
      if (it) {
        if (it.autoName !== p.name) membership = true; // name resolved later: re-sort by name
        it.refresh(p, now);
      } else {
        this.items.set(p.key, new UserItem(p, this));
        this.items.get(p.key)!.refresh(p, now);
        membership = true;
      }
    }
    for (const [key, it] of this.items) {
      if (seen.has(key)) continue;
      if (it.el) {
        this.observer.unobserve(it.el);
        it.el.remove();
      }
      this.items.delete(key);
      this.expanded.delete(key);
      membership = true;
    }
    if (membership) {
      // Joiners: alphabetical sort places them; dynamic sorts append them (no jumps).
      if (this.ui.sort === 'name') this.order = this.sorted();
      else {
        const known = this.order.filter((k) => this.items.has(k));
        const fresh = [...this.items.keys()].filter((k) => !known.includes(k)).sort((a, b) => this.cmpName(a, b));
        this.order = [...known, ...fresh];
      }
      this.syncMixerDetail();
    }
    this.applyOrder(membership || now - this.filterAt > FILTER_REFRESH_MS);
    this.renderGlobal();
    this.renderEmpty();
    this.scheduleRender();
  }

  // ---------- ordering & filtering ----------

  private cmpName(a: string, b: string): number {
    return (this.items.get(a)?.p.name ?? a).localeCompare(this.items.get(b)?.p.name ?? b);
  }

  private sorted(): string[] {
    const keys = [...this.items.keys()];
    const it = (k: string) => this.items.get(k)!;
    const desc = (f: (i: UserItem) => number | null) => (a: string, b: string) => {
      const va = f(it(a));
      const vb = f(it(b));
      if (va === vb) return this.cmpName(a, b);
      if (va === null) return 1;
      if (vb === null) return -1;
      return vb - va;
    };
    switch (this.ui.sort) {
      case 'activity':
        return keys.sort(desc((i) => (i.lastSpokeAt ? i.lastSpokeAt : null)));
      case 'in':
        return keys.sort(desc((i) => i.p.speechDb));
      case 'out':
        return keys.sort(desc((i) => i.d.outLoudDb));
      case 'gain':
        return keys.sort(desc((i) => (i.p.controlled ? Math.abs(i.d.appliedDb) : null)));
      case 'deviation':
        return keys.sort(desc((i) => (i.d.inDevDb === null ? null : Math.abs(i.d.inDevDb))));
      default:
        return keys.sort((a, b) => this.cmpName(a, b));
    }
  }

  private resort(): void {
    this.order = this.sorted();
    this.el.resort.hidden = true;
    this.applyOrder(true);
  }

  private matches(it: UserItem, now: number): boolean {
    if (this.search && !it.p.name.toLowerCase().includes(this.search)) return false;
    switch (this.filter) {
      case 'speaking':
        return it.p.speaking || now - it.lastSpokeAt < SPEAKING_RECENT_MS;
      case 'adjust':
        return it.d.needsAdjustment;
      case 'muted':
        return it.d.status === 'muted';
      case 'excluded':
        return !it.eff.auto;
      default:
        return true;
    }
  }

  /** Put the right elements in the right order. Filters are re-evaluated at most once a second. */
  private applyOrder(refreshFilter: boolean): void {
    const now = performance.now();
    let keys: string[];
    if (refreshFilter) {
      this.filterAt = now;
      keys = this.order.filter((k) => {
        const it = this.items.get(k);
        return it ? this.matches(it, now) : false;
      });
      if (this.ui.sort !== 'name') {
        const fresh = this.sorted().filter((k) => keys.includes(k));
        this.el.resort.hidden = fresh.join() === keys.join();
      } else this.el.resort.hidden = true;
    } else {
      keys = this.shown.filter((k) => this.items.has(k));
    }
    if (keys.join('\n') === this.shown.join('\n') && keys.every((k) => this.items.get(k)!.el?.isConnected)) return;

    const parent = this.el.users;
    let prev: Element | null = null;
    for (const k of keys) {
      const it = this.items.get(k)!;
      let el = it.el;
      if (!el) {
        el = it.build(this.ui.view);
        this.observer.observe(el);
      }
      const want: Element | null = prev ? prev.nextElementSibling : parent.firstElementChild;
      if (want !== el) parent.insertBefore(el, want);
      prev = el;
    }
    const keep = new Set(keys);
    for (const it of this.items.values()) {
      if (!keep.has(it.key) && it.el?.isConnected) it.el.remove();
    }
    this.shown = keys;
    this.renderEmpty();
  }

  private rebuildAll(): void {
    for (const it of this.items.values()) {
      if (it.el) {
        this.observer.unobserve(it.el);
        it.el.remove();
      }
      it.el = null;
    }
    this.shown = [];
    this.applyOrder(true);
    this.syncMixerDetail();
  }

  private syncMixerDetail(): void {
    const key = this.ui.view === 'mixer' ? [...this.expanded][0] : undefined;
    const it = key ? this.items.get(key) : undefined;
    if (this.mixerDetail && (!it || this.mixerDetail.key !== key)) {
      this.mixerDetail.detail.el.remove();
      this.mixerDetail = null;
    }
    if (it && !this.mixerDetail) {
      this.mixerDetail = { key: it.key, detail: new Detail(it, this) };
      const head = document.createElement('div');
      head.className = 'md-head';
      head.textContent = it.p.name;
      this.mixerDetail.detail.el.prepend(head);
      this.el.mixerDetail.appendChild(this.mixerDetail.detail.el);
    }
  }

  // ---------- rendering ----------

  private scheduleRender(): void {
    if (this.rafPending) return;
    this.rafPending = true;
    requestAnimationFrame(() => {
      this.rafPending = false;
      const now = performance.now();
      for (const k of this.shown) this.items.get(k)?.render(now);
      this.mixerDetail?.detail.render();
    });
  }

  private renderGlobal(): void {
    const e = this.el;
    const s = this.settings;
    const snap = this.lastSnap;
    const pct = Math.round(clampPct(pctFromDb(s.targetDb)));
    if (document.activeElement !== e.target) e.target.value = String(pct);
    e.targetValue.textContent = `${pct}%`;
    e.target.style.setProperty('--fill', `${((pct - TARGET_PCT_MIN) / (TARGET_PCT_MAX - TARGET_PCT_MIN)) * 100}%`);
    e.target.setAttribute('aria-valuetext', `${pct}% (${s.targetDb.toFixed(1)} dBFS)`);
    e.targetValue.dataset.tip = `${s.targetDb.toFixed(1)} dBFS speech level (relative listening scale)`;

    e.autoBtn.innerHTML = `<span>Auto balance</span>${icon('wand', 14)}`;
    e.autoBtn.setAttribute('aria-pressed', String(s.enabled));
    e.autoBtn.dataset.tip = s.enabled ? 'Pause automatic balancing' : 'Turn automatic balancing on';

    const sim = !!snap?.simulated;
    e.simBanner.hidden = !(this.source instanceof SimSource);
    e.app.classList.toggle('is-sim', sim);
    if (this.source instanceof SimSource) {
      e.simBanner.querySelector('.sim-text')!.innerHTML = `${icon('flask', 14)}<span><b>Simulated preview.</b> Synthetic voices, not real measurements. Settings here are not saved.</span>`;
      e.simCount.value = String(this.source.count);
    }

    // Status pill
    const pill = e.pill;
    let pillState: string;
    let pillText: string;
    if (!snap) {
      pillState = 'off';
      pillText = 'Not connected';
    } else if (!s.enabled) {
      pillState = 'paused';
      pillText = 'Paused';
    } else if (snap.audioState === 'suspended') {
      pillState = 'warn';
      pillText = 'Audio blocked';
    } else {
      pillState = 'on';
      pillText = 'Auto active';
    }
    if (sim) pillText += ' · Sim';
    pill.dataset.state = pillState;
    pill.querySelector('span')!.textContent = pillText;

    // Stats + description
    const items = [...this.items.values()];
    const n = items.length;
    const speaking = items.filter((i) => i.p.speaking && i.d.status !== 'muted').length;
    const balanced = items.filter((i) => i.d.balanced).length;
    e.statConnected.textContent = String(n);
    e.statSpeaking.textContent = String(speaking);
    e.statBalanced.textContent = String(balanced);
    e.statBalanced.dataset.tip = `Output within ±${s.toleranceDb} dB of the target`;

    let desc: string;
    if (!snap) desc = 'Open Discord in this tab and join a voice channel.';
    else if (!s.enabled) desc = 'Paused. Discord plays everyone at their normal volume.';
    else if (snap.audioState === 'suspended') desc = 'Audio is paused by the browser. Click anywhere in the Discord tab.';
    else if (n === 0) desc = 'Ready. Balancing starts when people join the voice channel.';
    else {
      const active = items.filter((i) => i.p.controlled && i.eff.auto).length;
      desc = `Balancing ${active} of ${n} user${n === 1 ? '' : 's'} toward ${pct}%.`;
      const limited = items.filter((i) => i.d.atLimit);
      if (limited.length === 1) {
        const i = limited[0];
        desc += ` ${i.p.name} is at the ${i.d.atLimit === 'boost' ? `+${i.eff.maxBoostDb}` : `−${i.eff.maxCutDb}`} dB limit.`;
      } else if (limited.length > 1) desc += ` ${limited.length} users are at their correction limit.`;
      if (snap.limiterDb < -0.5) desc += ` Clipping protection active (${fmtDb(snap.limiterDb)}).`;
    }
    if (e.desc.textContent !== desc) e.desc.textContent = desc;

    e.channel.innerHTML = `${icon('headphones', 14)}<span></span>`;
    e.channel.querySelector('span')!.textContent =
      snap?.channel ?? (snap ? (snap.service.includes('discord') ? 'Discord voice' : snap.service) : '—');

    const footOn = !!snap && s.enabled;
    e.footStatus.innerHTML = `${icon(footOn ? 'activity' : 'minus', 14)}<span>${
      !snap ? 'Not connected to a call' : footOn ? 'Automatic normalization enabled' : 'Automatic normalization paused'
    }</span>`;
    e.footStatus.dataset.state = footOn ? 'on' : 'off';
    e.footNote.textContent = sim ? 'Simulated data' : 'Audio stays on this computer';
  }

  private renderEmpty(): void {
    const e = this.el;
    let html = '';
    if (!this.lastSnap) {
      html = `
        <div class="empty-icon">${icon('headphones', 22)}</div>
        <b>No Discord call in this tab</b>
        <p>Open Discord in the browser, join a voice channel, then open SoundSync again.</p>
        <button type="button" class="btn" data-a="sim">${icon('flask', 14)}<span>Preview with simulated data</span></button>`;
    } else if (this.items.size === 0) {
      html = `
        <div class="empty-icon">${icon('users', 22)}</div>
        <b>No one in the voice channel yet</b>
        <p>People appear here as soon as their audio arrives.</p>`;
    } else if (this.shown.length === 0) {
      html = `
        <div class="empty-icon">${icon('search', 22)}</div>
        <b>No users match</b>
        <p>Try another search or filter.</p>
        <button type="button" class="btn ghost" data-a="clear">Show all users</button>`;
    }
    e.empty.hidden = !html;
    e.colHead.classList.toggle('hidden', !!html);
    if (e.empty.dataset.html !== html) {
      e.empty.dataset.html = html;
      e.empty.innerHTML = html;
      e.empty.querySelector('[data-a="sim"]')?.addEventListener('click', () => void this.startSimulation());
      e.empty.querySelector('[data-a="clear"]')?.addEventListener('click', () => {
        this.filter = 'all';
        this.search = '';
        e.search.value = '';
        this.applyUiClasses();
        this.applyOrder(true);
      });
    }
  }
}

void new App().start();
