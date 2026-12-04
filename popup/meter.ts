// Segmented level meter. One element, updated through CSS custom properties
// only (no layout work), with a decaying peak hold and a target marker.

const PEAK_HOLD_MS = 900;
const PEAK_FALL_PCT_PER_S = 40;

export class Meter {
  readonly el: HTMLDivElement;
  private level = -1;
  private peak = 0;
  private peakAt = 0;
  private lastPeakDraw = -1;

  constructor(kind: 'in' | 'out', vertical = false) {
    this.el = document.createElement('div');
    this.el.className = `meter meter-${kind}${vertical ? ' vertical' : ''}`;
    this.el.setAttribute('role', 'meter');
    this.el.setAttribute('aria-valuemin', '0');
    this.el.setAttribute('aria-valuemax', '100');
    this.el.setAttribute('aria-label', kind === 'in' ? 'Incoming level' : 'Output level');
    this.el.innerHTML = '<div class="meter-fill"></div><div class="meter-peak"></div><div class="meter-target"></div>';
  }

  /** Target marker and colour zones, in % of the meter. */
  setZones(targetPct: number, yellowFromPct: number): void {
    this.el.style.setProperty('--target', `${targetPct.toFixed(1)}%`);
    this.el.style.setProperty('--yellow', `${yellowFromPct.toFixed(1)}%`);
  }

  /** Level 0..100. */
  set(pct: number, now: number): void {
    const p = Math.round(pct * 2) / 2;
    if (p !== this.level) {
      this.level = p;
      this.el.style.setProperty('--lvl', `${p}%`);
      this.el.setAttribute('aria-valuenow', String(Math.round(p)));
    }
    if (p >= this.peak) {
      this.peak = p;
      this.peakAt = now;
    } else if (now - this.peakAt > PEAK_HOLD_MS) {
      const fall = ((now - this.peakAt - PEAK_HOLD_MS) / 1000) * PEAK_FALL_PCT_PER_S;
      this.peak = Math.max(p, this.peak - fall);
      if (this.peak === p) this.peakAt = now;
    }
    const pk = Math.round(this.peak);
    if (pk !== this.lastPeakDraw) {
      this.lastPeakDraw = pk;
      this.el.style.setProperty('--pk', `${pk}%`);
      this.el.classList.toggle('has-peak', pk > 1);
    }
  }
}
