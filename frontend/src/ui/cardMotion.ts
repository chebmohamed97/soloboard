// A dialog grows out of the card that was clicked, and shrinks back into it when it closes.
// Cards are marked with data-card. Text is never stretched: a surface changes its size, and the dialog is uncovered with it.
const openTime = 300, closeTime = 230;

let clicked: HTMLElement | null = null;
if (typeof document !== 'undefined') document.addEventListener('click', event => {
  clicked = (event.target as Element).closest?.<HTMLElement>('[data-card]') ?? null;
  // The dialog is there by then, if the click opens one.
  setTimeout(() => { clicked = null; });
}, true);

const isReduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function morph(card: HTMLElement, panel: HTMLElement, closing: boolean) {
  const from = card.getBoundingClientRect(), to = panel.getBoundingClientRect();
  const small = getComputedStyle(card).borderRadius, large = getComputedStyle(panel).borderRadius;
  const timing: KeyframeAnimationOptions = { duration: closing ? closeTime : openTime, fill: 'both', direction: closing ? 'reverse' : 'normal' };
  // Fast first and then slow, in both directions.
  const moving = { ...timing, easing: closing ? 'cubic-bezier(.8, 0, .8, .2)' : 'cubic-bezier(.2, .8, .2, 1)' };

  const surface = document.createElement('div');
  surface.className = 'card-motion';
  surface.setAttribute('aria-hidden', 'true');
  surface.inert = true;
  const copy = card.cloneNode(true) as HTMLElement;
  copy.removeAttribute('data-card');
  Object.assign(copy.style, { width: `${from.width}px`, height: `${from.height}px`, padding: getComputedStyle(card).padding });
  surface.append(copy);
  panel.before(surface);

  const box = (rect: DOMRect, borderRadius: string) => ({ left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`, borderRadius });
  const animations = [
    surface.animate([box(from, small), box(to, large)], moving),
    // One text is gone before the other appears.
    copy.animate([{ opacity: 1 }, { opacity: 0, offset: .25 }, { opacity: 0 }], timing),
    panel.animate([
      { transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)`, clipPath: `inset(0 ${Math.max(0, to.width - from.width)}px ${Math.max(0, to.height - from.height)}px 0 round ${small})` },
      { transform: 'none', clipPath: `inset(0 round ${large})` },
    ], moving),
    panel.animate([{ opacity: 0 }, { opacity: 0, offset: .2 }, { opacity: 1, offset: .65 }, { opacity: 1 }], timing),
  ];
  // The surface has them meanwhile.
  Object.assign(panel.style, { borderColor: 'transparent', boxShadow: 'none' });
  const stop = () => {
    surface.remove();
    animations.forEach(animation => animation.cancel());
    Object.assign(panel.style, { borderColor: '', boxShadow: '' });
  };
  return { finished: animations[0].finished, stop };
}

// Returns how to stop it. Without a click on that card, the dialog appears in the usual way.
export function growFromCard(id: string, panel: HTMLElement) {
  if (!clicked?.isConnected || clicked.dataset.card !== id || isReduced()) return;
  const { finished, stop } = morph(clicked, panel, false);
  finished.then(stop, () => { /* it was closed meanwhile */ });
  return stop;
}

// Call it while the panel is being removed. A copy of it is animated, so that closing takes no longer than before.
export function shrinkToCard(id: string, panel: HTMLElement) {
  if (isReduced()) return;
  const { left, top, width, height } = panel.getBoundingClientRect();
  const copy = panel.cloneNode(true) as HTMLElement;
  Object.assign(copy.style, { position: 'fixed', left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`, maxHeight: 'none', animation: 'none' });
  // What cloning leaves out.
  const selects = copy.querySelectorAll('select');
  panel.querySelectorAll('select').forEach((select, i) => { selects[i].selectedIndex = select.selectedIndex; });
  const scrolled = [...panel.children].map(child => child.scrollTop);
  // Or they would untick those of a dialog that opens meanwhile.
  copy.querySelectorAll('input[type=radio]').forEach(radio => radio.removeAttribute('name'));

  // By then the page shows the card where it is now.
  queueMicrotask(() => {
    // Still there: React only ran its effects again.
    if (panel.isConnected) return;
    const card = [...document.querySelectorAll<HTMLElement>('[data-card]')].find(element => element.dataset.card === id);
    const place = card?.getBoundingClientRect();
    // The page of the card is hidden, because an expanded note took its place.
    if (card && !place!.width) return;
    const layer = document.createElement('div');
    layer.className = 'modal-leaving';
    layer.setAttribute('aria-hidden', 'true');
    layer.inert = true;
    layer.append(copy);
    document.body.append(layer);
    scrolled.forEach((position, i) => { copy.children[i].scrollTop = position; });
    const remove = () => layer.remove();
    const visible = place && place.bottom > 0 && place.top < window.innerHeight && place.right > 0 && place.left < window.innerWidth;
    if (!visible) { layer.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 150, fill: 'both' }).finished.then(remove, remove); return; }
    layer.animate([{ background: getComputedStyle(layer).backgroundColor }, { background: 'transparent' }], { duration: closeTime, fill: 'both' });
    morph(card!, copy, true).finished.then(remove, remove);
  });
}
