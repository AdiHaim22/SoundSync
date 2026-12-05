// SoundSync for the Discord desktop app (BetterDiscord plugin).
//
// Every TICK_MS: read each remote user's audio level from the voice connection's
// getStats(), run the shared normalizer, and set that user's volume on the
// connection only (connection.setLocalVolume). Discord's saved per-user volume
// is never written, and it is put back on disable, exclude, leave and stop.
// Nothing is recorded or sent anywhere.

import {
  DesktopController,
  MAX_PROFILES,
  TRIM_RANGE_DB,
  deleteProfileNamed,
  modePatch,
  profilePatch,
  sanitizeDesktopSettings,
  saveProfileAs,
  type DesktopSettings,
  type UserView,
} from './core';
import { DiscordVoice } from './discord';
import { CSS, Dashboard, STYLE_ID, type DashboardHost } from './ui';
import { VoiceBar } from './voicebar';

const NAME = 'SoundSync';
const TICK_MS = 100;
/** Resend every controlled volume this often, in case Discord reapplied its own unnoticed. */
const FORCE_EVERY_MS = 2000;
/** After a Discord media change (slider, join, reconnect), resend at most this often. */
const FORCE_MIN_GAP_MS = 300;
/** Consecutive failed ticks before giving volumes back and telling the user. */
const FAILS_BEFORE_GIVING_UP = 30;
/** Bump when defaults change in a way saved settings must not override. */
const SETTINGS_VERSION = 2;

function fmtDb(db: number): string {
  if (!Number.isFinite(db) || db <= -100) return '–';
  return `${db > 0 ? '+' : ''}${db.toFixed(1)}`;
}

/** Discord's per-user volume slider item in the user context menu. */
const isUserVolume = (node: any) => node?.props?.id === 'user-volume';

interface Slot {
  list: any[];
  index: number;
}

/** Path of (array, index) steps from `node` down to the first matching menu item. */
function pathTo(node: any, match: (n: any) => boolean, depth = 0): Slot[] | null {
  if (!node || typeof node !== 'object' || depth > 10) return null;
  if (!Array.isArray(node) && match(node)) return [];
  const kids = Array.isArray(node) ? node : node.props?.children;
  if (Array.isArray(kids)) {
    for (let i = 0; i < kids.length; i++) {
      const rest = pathTo(kids[i], match, depth + 1);
      if (rest) return [{ list: kids, index: i }, ...rest];
    }
    return null;
  }
  return kids && typeof kids === 'object' ? pathTo(kids, match, depth + 1) : null;
}

/**
 * Where to insert a new group right after the group holding the matching item:
 * the last array step is the item inside its group, the one before it is the
 * group inside the menu's list of groups.
 */
function findContaining(root: any, match: (n: any) => boolean): Slot | null {
  const path = pathTo(root, match);
  if (!path?.length) return null;
  const last = path[path.length - 1];
  // Item listed in its group's children array: step back to the group. Item as the
  // group's only (non-array) child: the last step already points at the group.
  if (!match(last.list[last.index])) return last;
  return path.length >= 2 ? path[path.length - 2] : null;
}

type VoiceConnection = NonNullable<ReturnType<DiscordVoice['connection']>>;

export default class SoundSyncPlugin {
  private voice!: DiscordVoice;
  private ctl!: DesktopController;
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = false;
  private lastTick = 0;
  private lastForce = 0;
  private forceSoon = false;
  private conn: VoiceConnection | null = null;
  private views: UserView[] = [];
  private debugOn = false;
  private lastDebug = 0;
  private fails = 0;
  private gaveUp = false;
  private voiceBar: VoiceBar | null = null;
  private dashboards = new Set<Dashboard>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private unsubscribe: (() => void) | null = null;
  private unpatchMenu: (() => void) | null = null;

  start(): void {
    this.voice = new DiscordVoice();
    this.ctl = new DesktopController(this.loadSettings());
    BdApi.DOM.addStyle(STYLE_ID, CSS);
    if (!this.voice.available) {
      BdApi.UI.showToast('SoundSync: Discord internals not found. This Discord version may not be supported.', { type: 'error' });
      BdApi.Logger.error(NAME, 'MediaEngineStore or UserStore not found');
      return;
    }
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.unsubscribe = this.voice.onMediaChange(() => {
      this.forceSoon = true;
    });
    this.voiceBar = new VoiceBar(this.host);
    this.patchUserMenu();
    document.addEventListener('keydown', this.onHotkey, true);
    BdApi.Logger.info(NAME, `started (${this.ctl.current.enabled ? 'on' : 'off'}). Console: BdApi.Plugins.get('SoundSync').instance.help()`);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.unpatchMenu?.();
    this.unpatchMenu = null;
    document.removeEventListener('keydown', this.onHotkey, true);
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

  help(): void {
    console.log(
      [
        "SoundSync console commands (const ss = BdApi.Plugins.get('SoundSync').instance):",
        '  ss.status()      current settings and a table of everyone in the call',
        '  ss.debug()       print that table every second (ss.debug(false) to stop)',
        '  ss.open()        open or close the in-call panel (also Ctrl+Alt+S)',
      ].join('\n'),
    );
  }

  status(): void {
    const s = this.ctl.current;
    console.log(`[SoundSync] ${s.enabled ? 'ON' : 'OFF'}, target ${s.targetDb} dB, boost ≤ ${s.maxBoostDb} dB, cut ≤ ${s.maxCutDb} dB, ${s.smoothing}`);
    console.table(Object.fromEntries(this.views.map((v) => [this.voice.name(v.id), this.row(v)])));
  }

  debug(on = true): string {
    this.debugOn = on;
    return `debug ${on ? 'on' : 'off'}`;
  }

  open(): void {
    this.voiceBar?.toggle();
  }

  private onHotkey = (e: KeyboardEvent) => {
    if (e.ctrlKey && e.altKey && !e.shiftKey && !e.metaKey && e.code === 'KeyS') {
      e.preventDefault();
      e.stopPropagation();
      if (this.voice.inCall()) this.voiceBar?.toggle();
      else BdApi.UI.showToast('SoundSync: join a voice channel first.');
    }
  };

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
        this.conn = null;
        this.fails = 0;
        return;
      }
      // New connection (channel switch, reconnect): it starts at Discord's volumes, resend ours.
      const newConn = conn !== this.conn;
      this.conn = conn;

      const readings = this.voice.readings(await this.voice.stats(conn));
      const force =
        newConn ||
        now - this.lastForce >= FORCE_EVERY_MS ||
        (this.forceSoon && now - this.lastForce >= FORCE_MIN_GAP_MS);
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
        BdApi.UI.showToast('SoundSync is working again.', { type: 'success' });
      }
      this.fails = 0;
      if (this.debugOn && now - this.lastDebug >= 1000) {
        this.lastDebug = now;
        this.status();
      }
    } catch (e) {
      this.fails++;
      if (this.fails === 1) BdApi.Logger.warn(NAME, 'tick failed', e);
      if (this.fails === FAILS_BEFORE_GIVING_UP && !this.gaveUp) {
        this.gaveUp = true;
        this.restore(this.ctl.releaseAll());
        this.views = [];
        BdApi.UI.showToast("SoundSync can't read the call right now. Everyone is back to their Discord volume.", { type: 'warning' });
      }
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
      status: v.status,
      'in dB': fmtDb(v.inDb),
      'gain dB': fmtDb(v.gainDb),
      'trim dB': v.trimDb,
      volume: v.volume === null ? 'Discord' : v.volume.toFixed(1),
      speaking: v.speaking,
    };
  }

  // ---- user context menu ----

  private patchUserMenu(): void {
    const CM = BdApi.ContextMenu;
    if (!CM?.patch || !CM.buildItem) return;
    try {
      this.unpatchMenu = CM.patch('user-context', (tree, props) => {
        // Never let an error here break Discord's own menu.
        try {
          const id: string | undefined = props?.user?.id;
          if (this.debugOn) BdApi.Logger.info(NAME, 'user-context menu', { id, keys: Object.keys(props ?? {}) });
          if (!id) return;
          const v = this.views.find((x) => x.id === id);
          if (!v) return; // only people in the current call
          const auto = !this.ctl.current.excluded.includes(id);
          const detail = v.volume === null ? v.status : `${fmtDb(v.gainDb)} dB`;
          const group = CM.buildItem({
            type: 'group',
            items: [
              {
                type: 'toggle',
                id: 'soundsync-auto',
                label: `SoundSync auto-balance (${detail})`,
                checked: auto,
                // Flip the current state (the menu may have been open for a while).
                action: () => this.setAuto(id, this.ctl.current.excluded.includes(id)),
              },
            ],
          });
          // Right after the group with Discord's own "User Volume" slider; at the end if not found.
          const spot = findContaining(tree, isUserVolume);
          if (spot) spot.list.splice(spot.index + 1, 0, group);
          else {
            const children = tree?.props?.children;
            if (Array.isArray(children)) children.push(group);
            else if (tree?.props) tree.props.children = [children, group];
          }
        } catch (e) {
          BdApi.Logger.warn(NAME, 'context menu item failed', e);
        }
      });
    } catch (e) {
      BdApi.Logger.warn(NAME, 'context menu patch failed', e);
    }
  }

  private setAuto(id: string, on: boolean): void {
    const set = new Set(this.ctl.current.excluded);
    if (on) set.delete(id);
    else set.add(id);
    this.update({ excluded: [...set] });
  }

  // ---- settings ----

  private loadSettings(): DesktopSettings {
    const saved = (BdApi.Data.load(NAME, 'settings') ?? {}) as Record<string, unknown>;
    // v1 had a wrong level model and too low a target: keep only the user's on/off and exclusions.
    const kept = saved.version === SETTINGS_VERSION ? saved : { enabled: saved.enabled, excluded: saved.excluded };
    return sanitizeDesktopSettings(kept);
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
    if (wasEnabled && !this.ctl.current.enabled) {
      this.restore(this.ctl.releaseAll());
      BdApi.UI.showToast('SoundSync off: everyone is back to their Discord volume.');
    } else if (!wasEnabled && this.ctl.current.enabled) {
      BdApi.UI.showToast('SoundSync on.');
    }
  }

  getSettingsPanel(): HTMLElement {
    BdApi.DOM.addStyle(STYLE_ID, CSS);
    return new Dashboard(this.host, 'page').element;
  }

  private host: DashboardHost = {
    settings: () => this.ctl.current,
    update: (patch) => this.update(patch),
    views: () => this.views,
    name: (id) => this.voice.name(id),
    inCall: () => this.voice?.inCall() ?? false,
    resetLearning: () => {
      this.ctl.resetLearning();
      BdApi.UI.showToast('Learned levels reset. SoundSync relearns everyone as they talk.');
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
        BdApi.UI.showToast(`You can keep up to ${MAX_PROFILES} profiles. Delete one first.`, { type: 'warning' });
        return false;
      }
      this.update({ profiles });
      return true;
    },
    deleteProfile: (name) => this.update({ profiles: deleteProfileNamed(this.ctl.current, name) }),
    loadUi: () => (BdApi.Data.load(NAME, 'ui') ?? {}) as Record<string, unknown>,
    saveUi: (data) => BdApi.Data.save(NAME, 'ui', data),
    track: (d) => {
      this.dashboards.add(d);
      return () => this.dashboards.delete(d);
    },
  };
}
