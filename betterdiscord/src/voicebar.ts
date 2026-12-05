// SoundSync button in Discord's "Voice Connected" panel, opening the compact
// dashboard as a floating panel. Discord's class names are hashed, so the panel
// is found by the stable prefix "rtcConnectionStatus"; if that ever fails, a
// small floating button is shown at the bottom left instead.

import { Dashboard, type DashboardHost } from './ui';

const CHECK_MS = 1000;
const BUTTON_ID = 'soundsync-voicebar-button';
const PIN_SVG =
  '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M16 3a1 1 0 0 1 .7 1.7L15.4 6l2.6 4.4 1.3-.3a1 1 0 0 1 .9 1.7L16.4 15l4.3 4.3a1 1 0 0 1-1.4 1.4L15 16.4l-3.8 3.8a1 1 0 0 1-1.7-.9l.3-1.3L5.4 15.4 4.7 16.7A1 1 0 0 1 3 16l5-8.6L7.7 6A1 1 0 0 1 8 4.3 1 1 0 0 1 8.3 4h7.4z"/></svg>';

interface PanelUi {
  pinned?: boolean;
  /** Where the user dragged the panel, as window coordinates; absent = above the button. */
  pos?: { left: number; top: number };
}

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
  private pinned = false;
  private pos: { left: number; top: number } | null = null;

  constructor(private host: DashboardHost) {
    const ui = (host.loadUi().panel ?? {}) as PanelUi;
    this.pinned = ui.pinned === true;
    const p = ui.pos;
    if (p && Number.isFinite(p.left) && Number.isFinite(p.top)) this.pos = { left: p.left, top: p.top };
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
    this.addHeaderControls(this.dash);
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
    this.endDrag();
  }

  private saveUi(): void {
    const ui = this.host.loadUi();
    const panel: PanelUi = { pinned: this.pinned };
    if (this.pos) panel.pos = this.pos;
    this.host.saveUi({ ...ui, panel });
  }

  /** Pin button, and dragging by the header (double-click it to snap back to the button). */
  private addHeaderControls(dash: Dashboard): void {
    const pin = document.createElement('button');
    pin.type = 'button';
    pin.className = 'ss-headbtn';
    pin.innerHTML = PIN_SVG;
    const syncPin = () => {
      pin.setAttribute('aria-pressed', String(this.pinned));
      pin.title = this.pinned ? 'Pinned: stays open when you click elsewhere' : 'Pin: keep open when you click elsewhere';
      pin.setAttribute('aria-label', pin.title);
    };
    syncPin();
    pin.onclick = () => {
      this.pinned = !this.pinned;
      syncPin();
      this.saveUi();
    };
    dash.head.append(pin);

    dash.head.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || (e.target as HTMLElement).closest('button,input,select,a,label')) return;
      if (!this.pop) return;
      e.preventDefault();
      const r = this.pop.getBoundingClientRect();
      this.drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
      this.pop.classList.add('ss-dragging');
      document.addEventListener('mousemove', this.onDragMove, true);
      document.addEventListener('mouseup', this.onDragEnd, true);
    });
    dash.head.addEventListener('dblclick', (e) => {
      if ((e.target as HTMLElement).closest('button,input,select,a,label')) return;
      this.pos = null;
      this.saveUi();
      this.place();
    });
    dash.head.title = 'Drag to move. Double-click to put it back above the button.';
  }

  private drag: { dx: number; dy: number } | null = null;

  private onDragMove = (e: MouseEvent) => {
    if (!this.drag || !this.pop) return;
    this.pos = { left: e.clientX - this.drag.dx, top: e.clientY - this.drag.dy };
    this.place();
  };

  private onDragEnd = () => {
    if (this.drag) this.saveUi();
    this.endDrag();
  };

  private endDrag(): void {
    this.drag = null;
    this.pop?.classList.remove('ss-dragging');
    document.removeEventListener('mousemove', this.onDragMove, true);
    document.removeEventListener('mouseup', this.onDragEnd, true);
  }

  private onOutside = (e: MouseEvent) => {
    const t = e.target as Node;
    if (this.pinned || this.pop?.contains(t) || this.button?.contains(t)) return;
    this.close();
  };

  private onKey = (e: KeyboardEvent) => {
    // Escape inside a text field (e.g. naming a profile) belongs to that field.
    const t = e.target as HTMLElement | null;
    if (e.key === 'Escape' && !(t instanceof HTMLInputElement && t.type === 'text' && this.pop?.contains(t))) {
      e.stopPropagation();
      this.close();
    }
  };

  /** Where the user dragged it, or above the button; always kept inside the window. */
  private place(): void {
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
}
