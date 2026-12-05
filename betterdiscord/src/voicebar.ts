// SoundSync button in Discord's "Voice Connected" panel, opening the compact
// dashboard as a floating panel. Discord's class names are hashed, so the panel
// is found by the stable prefix "rtcConnectionStatus"; if that ever fails, a
// small floating button is shown at the bottom left instead.

import { Dashboard, type DashboardHost } from './ui';

const CHECK_MS = 1000;
const BUTTON_ID = 'soundsync-voicebar-button';

function logo(): HTMLElement {
  const l = document.createElement('div');
  l.className = 'ss-logo';
  for (const h of [5, 8, 8, 6]) {
    const i = document.createElement('i');
    i.style.height = `${h}px`;
    l.append(i);
  }
  return l;
}

export class VoiceBar {
  private button: HTMLButtonElement | null = null;
  private pop: HTMLElement | null = null;
  private dash: Dashboard | null = null;
  private timer: ReturnType<typeof setInterval>;

  constructor(private host: DashboardHost) {
    this.timer = setInterval(() => this.sync(), CHECK_MS);
    this.sync();
  }

  destroy(): void {
    clearInterval(this.timer);
    this.close();
    this.button?.remove();
    this.button = null;
  }

  /** Open or close the panel (also used from the console: __soundsync.open()). */
  toggle(): void {
    if (this.pop) this.close();
    else this.open();
  }

  private sync(): void {
    const inCall = this.host.inCall();
    if (!inCall) {
      this.close();
      this.button?.remove();
      this.button = null;
      return;
    }
    const anchor = document.querySelector<HTMLElement>('[class*="rtcConnectionStatus"]');
    const row = anchor?.parentElement ?? null;
    const b = this.button ?? this.makeButton();
    this.button = b;
    const enabled = this.host.settings().enabled;
    const views = this.host.views();
    const balancing = views.filter((v) => v.status === 'balancing' || v.status === 'limit').length;
    b.classList.toggle('ss-disabled', !enabled);
    b.classList.toggle('ss-active', enabled && balancing > 0);
    b.title = !enabled ? 'SoundSync: off (Ctrl+Alt+S)' : `SoundSync: balancing ${balancing} of ${views.length} (Ctrl+Alt+S)`;
    if (row) {
      b.classList.remove('ss-floating');
      // Right after the status block, before Discord's own voice buttons.
      if (b.parentElement !== row) row.insertBefore(b, anchor!.nextSibling);
    } else {
      b.classList.add('ss-floating');
      if (b.parentElement !== document.body) document.body.append(b);
    }
    if (this.pop) this.place();
  }

  private makeButton(): HTMLButtonElement {
    document.getElementById(BUTTON_ID)?.remove();
    const b = document.createElement('button');
    b.id = BUTTON_ID;
    b.className = 'ss-vbtn';
    b.type = 'button';
    b.title = 'SoundSync';
    b.setAttribute('aria-label', 'SoundSync');
    b.append(logo());
    b.onclick = (e) => {
      e.stopPropagation();
      this.toggle();
    };
    return b;
  }

  private open(): void {
    if (this.pop) return;
    this.dash = new Dashboard(this.host, 'compact');
    const pop = document.createElement('div');
    pop.className = 'ss-pop';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'SoundSync');
    this.dash.element.tabIndex = -1;
    pop.append(this.dash.element);
    pop.addEventListener('mousedown', (e) => e.stopPropagation());
    document.body.append(pop);
    this.pop = pop;
    this.place();
    this.dash.element.focus();
    this.button?.setAttribute('aria-expanded', 'true');
    document.addEventListener('mousedown', this.onOutside, true);
    document.addEventListener('keydown', this.onKey, true);
  }

  private close(): void {
    this.dash?.destroy();
    this.dash = null;
    const hadFocus = !!this.pop?.contains(document.activeElement);
    this.pop?.remove();
    this.pop = null;
    this.button?.setAttribute('aria-expanded', 'false');
    if (hadFocus && this.button?.isConnected) this.button.focus();
    document.removeEventListener('mousedown', this.onOutside, true);
    document.removeEventListener('keydown', this.onKey, true);
  }

  private onOutside = (e: MouseEvent) => {
    const t = e.target as Node;
    if (this.pop?.contains(t) || this.button?.contains(t)) return;
    this.close();
  };

  private onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      this.close();
    }
  };

  /** Above the button, kept inside the window. */
  private place(): void {
    if (!this.pop) return;
    const r = this.button?.isConnected ? this.button.getBoundingClientRect() : new DOMRect(12, window.innerHeight - 120, 36, 36);
    const w = this.pop.offsetWidth || 340;
    const h = this.pop.offsetHeight || 400;
    const left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left));
    const top = Math.max(8, r.top - h - 8);
    this.pop.style.left = `${left}px`;
    this.pop.style.top = `${top}px`;
  }
}
