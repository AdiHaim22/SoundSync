// One shared, accessible tooltip for every element with a data-tip attribute.
// Shown on hover and on keyboard focus; linked with aria-describedby; Esc hides it.

export function installTooltips(root: HTMLElement): void {
  const tip = document.createElement('div');
  tip.id = 'tooltip';
  tip.setAttribute('role', 'tooltip');
  tip.hidden = true;
  document.body.appendChild(tip);
  let owner: HTMLElement | null = null;
  let timer: number | undefined;

  const show = (el: HTMLElement, delay: number) => {
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      const text = el.dataset.tip;
      if (!text || !el.isConnected) return;
      owner = el;
      tip.textContent = text;
      tip.hidden = false;
      el.setAttribute('aria-describedby', 'tooltip');
      const r = el.getBoundingClientRect();
      const t = tip.getBoundingClientRect();
      let top = r.top - t.height - 6;
      if (top < 4) top = r.bottom + 6;
      const left = Math.min(window.innerWidth - t.width - 4, Math.max(4, r.left + r.width / 2 - t.width / 2));
      tip.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
    }, delay);
  };
  const hide = () => {
    clearTimeout(timer);
    owner?.removeAttribute('aria-describedby');
    owner = null;
    tip.hidden = true;
  };
  const target = (ev: Event) => (ev.target as Element | null)?.closest?.<HTMLElement>('[data-tip]') ?? null;

  root.addEventListener('mouseover', (ev) => {
    const el = target(ev);
    if (el && el !== owner) show(el, 350);
    else if (!el) hide();
  });
  root.addEventListener('mouseleave', hide);
  root.addEventListener('focusin', (ev) => {
    const el = target(ev);
    if (el && (el as HTMLElement).matches(':focus-visible')) show(el, 0);
  });
  root.addEventListener('focusout', hide);
  root.addEventListener('scroll', hide, true);
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && owner) hide();
  });
}
