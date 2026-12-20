/** The phone: which screen is showing, going back, and every tap. Screens register themselves here. */
import { $, screen } from './core';
import { calm, nudgeIn, patch } from './patch';

export let page = sessionStorage.getItem('huddle.page') ?? '';
export const ui = { vegOnly: false };
const routes: Record<string, (id: string) => unknown> = {};
const acts: Record<string, (el: HTMLElement) => unknown> = {};
const trail: string[] = [];
let stopFn: (() => void) | null = null;
/** How the next screen arrives. Deeper slides in from the right, Back slides it away, tabs swap in place. */
type Move = 'fwd' | 'back' | 'fade' | 'same-kind';
let entering: Move | null = null;
const TABS = ['home', 'food', 'orders'], ROLES = ['kitchen', 'rider', 'college', 'ai', 'lock'];
const kind = (p: string) => p.split('/')[0];
const moveTo = (p: string): Move => (kind(p) === 'lane' && kind(page) === 'lane' ? 'same-kind' : !page || TABS.includes(kind(p)) || ROLES.includes(kind(p)) || ROLES.includes(kind(page)) ? 'fade' : 'fwd');
/** Where each screen was scrolled to, for coming back to it. */
const places = new Map<string, number>();
let place = 0;
let after: () => void = () => undefined;

export const route = (name: string, f: (id: string) => unknown) => { routes[name] = f; };
export const act = (name: string, f: (el: HTMLElement) => unknown) => { acts[name] = f; };
export const onLeave = (f: () => void) => { stopFn = f; };
export const afterRender = (f: () => void) => { after = f; };

export function go(p: string, replace = false, move?: Move) {
  // Huddle's tab opens on the hostel: that is what it is for. The other two places are one tap away on it.
  if (p === 'hub') { p = 'lane/L2'; if (kind(page) !== 'lane') move ??= 'fade'; }
  if (p !== page) {
    // "Add more" from the cart returns to the menu it came from: that is going back, not deeper.
    // The three ways are sides of one screen, so switching is never "back" and never adds a step to it.
    const sides = kind(page) === 'lane' && kind(p) === 'lane', returns = !replace && !sides && trail[trail.length - 1] === p && !TABS.includes(kind(p));
    side = sides ? Math.sign(ACROSS.indexOf(p) - ACROSS.indexOf(page)) : 0;
    places.set(page, screen.querySelector('.body')?.scrollTop ?? 0);
    entering = move ?? (returns ? 'back' : moveTo(p));
    // The kitchen, the rider and the others are other people: the student's Back never leads to them.
    if (returns) trail.pop(); else if (!replace && !sides && page && ![page, p].some((x) => ROLES.includes(kind(x)))) trail.push(page);
    place = entering === 'back' ? places.get(p) ?? 0 : 0;
  }
  page = p;
  sessionStorage.setItem('huddle.page', p);
  render();
}
/** Back goes to where you came from, never back into a finished checkout. */
export function back() {
  if (ROLES.includes(kind(page))) { go(sessionStorage.getItem('huddle.student') ?? 'home', true, 'fade'); return; }
  let p = trail.pop();
  if (kind(page) === 'group' && p === 'cart') { go(p, true, 'back'); return; }
  // One restaurant's menu always goes back to the list of them, or to the search that found it.
  const menu = kind(page) === 'menu';
  while (p && (/^(cart|scart|imcart|group|lock|end)/.test(p) || menu && (kind(p) === 'menu' || p === page))) p = trail.pop();
  go(p && p !== page && (!menu || ['lane', 'search'].includes(kind(p))) ? p : menu ? `lane/${page.split('/')[1]}` : 'home', true, 'back');
}
/** Moves something that has left the screen onto its own layer, plays its exit, and drops it. */
function ghost(el: Element, c: string) {
  const g = document.createElement('div'), y = el.querySelector('.body')?.scrollTop ?? 0;
  g.className = `screen ghost ${c}`; g.inert = true;
  el.removeAttribute('id'); el.querySelectorAll('[id]').forEach((x) => x.removeAttribute('id'));
  el.querySelectorAll('iframe').forEach((x) => x.remove());
  g.append(el); screen.after(g);
  el.querySelector('.body')?.scrollTo({ top: y, behavior: 'instant' });
  setTimeout(() => g.remove(), calm.matches ? 0 : c === 'fade' ? 170 : 310);
}
/** Closes a sheet or a scanner the way it came. */
export function dismiss(el: Element) { if (el.parentElement === screen) ghost(el, 'over out'); else el.remove(); }
let movingT = 0;
/** Three ways side by side: pick up inside, a bike to the hostel, eat there. The list comes in from the side that was tapped. */
const ACROSS = ['lane/L1', 'lane/L2', 'lane/L3'];
let side = 0;
/** Both menus are on screen for the move, fully solid, so nothing fades or goes blank. */
function swipe(old: Element, next: Element, dir: number) {
  old.querySelector(':scope > .leaving')?.remove();
  const out = old.querySelector<HTMLElement>(':scope > .body')!, into = next.querySelector<HTMLElement>(':scope > .body')!, y = out.scrollTop;
  const a = document.createElement('i'), b = document.createElement('i');
  out.replaceWith(a); into.replaceWith(b);
  patch(old, next);
  a.replaceWith(into);
  if (calm.matches) return;
  out.querySelectorAll('[id]').forEach((x) => x.removeAttribute('id'));
  out.classList.add('leaving'); out.inert = true;
  Object.assign(out.style, { top: `${into.offsetTop}px`, height: `${into.offsetHeight}px` });
  into.after(out); out.scrollTop = y;
  const how = { duration: 300, easing: 'cubic-bezier(.3, .8, .3, 1)' };
  into.animate([{ transform: `translateX(${dir * 100}%)` }, {}], how);
  const gone = out.animate([{}, { transform: `translateX(${dir * -100}%)` }], { ...how, fill: 'forwards' });
  gone.onfinish = () => out.remove(); setTimeout(() => out.remove(), 400);
}
/** A new screen moves in; a repaint of the same one changes only what is different. */
export function paint(html: string) {
  const t = document.createElement('template'); t.innerHTML = html.trim();
  const next = t.content.firstElementChild!, old = screen.querySelector(':scope > .scr'), how = entering;
  if (old && (!how || how === 'same-kind')) {
    const flip = how && side && old.querySelector(':scope > .body') && next.querySelector(':scope > .body');
    if (flip) swipe(old, next, side); else patch(old, next);
    if (how && !flip) { const b = old.querySelector('.body'); b?.scrollTo({ top: 0, behavior: 'instant' }); if (b && kind(page) !== 'lane') nudgeIn(b, { opacity: 0 }, 200); }
    side = 0;
  } else {
    document.querySelectorAll('.ghost:not(.out)').forEach((g) => g.remove());
    if (old && how) {
      // The tablet and the phone are different sizes, so their screens never overlap.
      if (!$('#fit').classList.contains('tablet') && !['kitchen', 'college'].includes(kind(page))) ghost(old, how === 'back' ? 'back over' : how);
      next.classList.add(`in-${how}`);
      screen.classList.add('moving'); clearTimeout(movingT); movingT = window.setTimeout(() => { screen.classList.remove('moving'); screen.querySelector('.scr')?.classList.remove('in-fwd', 'in-back', 'in-fade'); }, 330);
    }
    screen.replaceChildren(next);
  }
  // A list that is still loading is scrolled back once it is long enough.
  const b = screen.querySelector<HTMLElement>('.body');
  if (b && place && b.scrollHeight > b.clientHeight) { b.scrollTo({ top: place, behavior: 'instant' }); place = 0; }
  entering = null;
  after();
}
export function render() {
  stopFn?.(); stopFn = null;
  const [name, ...rest] = page.split('/');
  $('#statusbar').classList.toggle('light', ['lock', 'kitchen', 'college', 'end'].includes(name));
  (routes[name] ?? routes.home)(rest.join('/'));
}
/** The shape of what is coming, as Swiggy shows it, instead of a wheel. */
const bone = (c = '') => `<i class="sk ${c}"></i>`;
export const boneRows = (n: number) => Array.from({ length: n }, () => `<div class="sk-row"><span>${bone('w60')}${bone('w40')}</span>${bone('sq')}</div>`).join('');
export const boneBill = `<div class="sk-bill">${bone('w60') + bone('w60') + bone()}</div>`;
export const spinner = `<div class="scr"><div class="body sk-body">${bone('h')}${boneRows(5)}</div></div>`;

screen.addEventListener('click', (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>('[data-act],[data-go],[data-back]');
  if (!el || (el as HTMLButtonElement).disabled) return;
  if (el.dataset.act) void acts[el.dataset.act]?.(el);
  else if (el.dataset.go === page) screen.querySelector('.body')?.scrollTo({ top: 0, behavior: 'smooth' });
  else if (el.dataset.go) go(el.dataset.go);
  else back();
});
