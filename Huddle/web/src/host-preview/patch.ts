/**
 * Changes what is on screen into what should be there, touching only what differs. Photos do not
 * reload, a bar fills instead of jumping, and a finger never lands on a button that was just replaced.
 */
export const calm = matchMedia('(prefers-reduced-motion: reduce)');
/** Put on by the story and by the shell, not by a screen's own markup: they survive a repaint. */
const OURS = ['in-fwd', 'in-back', 'in-fade', 'nudge', 'tapped'];
/** Numbers and headings that move a little when they change. */
const TICKS = '.add b, .cartbar span, .cartbar small, .tot span, .sheet-b h2, .when em, .kds-big > b, .g-hero b, .paybar .go';

const key = (n: Node) => (n instanceof HTMLElement ? n.dataset.k ?? (n.id || n.dataset.act) ?? '' : '');
const same = (a: Node, b: Node) => a.nodeType === b.nodeType && a.nodeName === b.nodeName && key(a) === key(b);

export function nudgeIn(el: Element, from: Keyframe, ms = 180) {
  if (!calm.matches) el.animate([from, {}], { duration: ms, easing: 'cubic-bezier(.2,.8,.2,1)' });
}
function attrs(a: Element, b: Element) {
  const keep = OURS.filter((c) => a.classList.contains(c));
  for (const { name, value } of [...b.attributes]) if (name !== 'class' && a.getAttribute(name) !== value) a.setAttribute(name, value);
  for (const { name } of [...a.attributes]) if (name !== 'class' && !b.hasAttribute(name) && !(name === 'open' && a.nodeName === 'DETAILS')) a.removeAttribute(name);
  const want = [b.getAttribute('class') ?? '', ...keep].join(' ').trim();
  if ((a.getAttribute('class') ?? '') !== want) a.setAttribute('class', want);
}
/** Makes `a` the same as `b`. Nodes new to the screen are moved over from `b`. */
export function patch(a: Element, b: Element) {
  attrs(a, b);
  // The menu sliding away is not part of the screen any more.
  const skip = (n: ChildNode | null): ChildNode | null => (n instanceof HTMLElement && n.classList.contains('leaving') ? skip(n.nextSibling) : n);
  let x: ChildNode | null = skip(a.firstChild);
  const want = [...b.childNodes];
  want.forEach((y, i) => {
    if (x && !same(x, y)) {
      // Something before it went away?
      let later = skip(x.nextSibling);
      while (later && !same(later, y)) later = skip(later.nextSibling);
      if (later) while (x !== later) { const gone: ChildNode = x!; x = skip(gone.nextSibling); gone.remove(); }
    }
    if (!x) { a.append(y); return; }
    if (!same(x, y)) {
      const stays = want.slice(i + 1).some((z) => same(x!, z)), old: ChildNode = x;
      a.insertBefore(y, old);
      if (!stays) { x = old.nextSibling; old.remove(); }
      return;
    }
    if (y.nodeType === Node.TEXT_NODE) {
      if (x.nodeValue !== y.nodeValue) { x.nodeValue = y.nodeValue; if (a.matches(TICKS)) nudgeIn(a, { opacity: 0.35, translate: '0 4px' }); }
    } else if (x instanceof Element) patch(x, y as Element);
    x = skip(x.nextSibling);
  });
  while (x) { const gone: ChildNode = x; x = skip(gone.nextSibling); gone.remove(); }
  if (a instanceof HTMLSelectElement) { const on = a.querySelector<HTMLOptionElement>('option[selected]'); if (on) a.value = on.value; }
}
export function patchInner(el: Element, html: string) {
  const b = el.cloneNode(false) as Element;
  b.innerHTML = html;
  patch(el, b);
}
