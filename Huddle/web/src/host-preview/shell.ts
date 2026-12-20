/** The phone: which screen is showing, going back, and every tap. Screens register themselves here. */
import { $, screen } from './core';

export let page = sessionStorage.getItem('huddle.page') ?? '';
export const ui = { vegOnly: false };
const routes: Record<string, (id: string) => unknown> = {};
const acts: Record<string, (el: HTMLElement) => unknown> = {};
const trail: string[] = [];
let stopFn: (() => void) | null = null;
let entering = false;
let after: () => void = () => undefined;

export const route = (name: string, f: (id: string) => unknown) => { routes[name] = f; };
export const act = (name: string, f: (el: HTMLElement) => unknown) => { acts[name] = f; };
export const onLeave = (f: () => void) => { stopFn = f; };
export const afterRender = (f: () => void) => { after = f; };

export function go(p: string, replace = false) {
  if (p !== page) { if (!replace && page) trail.push(page); entering = true; }
  page = p;
  sessionStorage.setItem('huddle.page', p);
  render();
}
/** Back goes to where you came from, never back into a finished checkout. */
export function back() {
  let p = trail.pop();
  while (p && /^(cart|scart|imcart|group|lock)/.test(p)) p = trail.pop();
  go(p ?? (page.startsWith('lane/') ? 'hub' : 'home'), true);
}
/** A new screen slides in; a repaint of the same screen does not, and keeps its scroll. */
export function paint(html: string) {
  const y = entering ? 0 : screen.querySelector('.body')?.scrollTop ?? 0;
  screen.innerHTML = html;
  const b = screen.querySelector<HTMLElement>('.body');
  if (b && y) { b.style.scrollBehavior = 'auto'; b.scrollTop = y; b.style.scrollBehavior = ''; }
  if (entering) { screen.firstElementChild?.classList.add('enter'); entering = false; }
  after();
}
export function render() {
  stopFn?.(); stopFn = null;
  const [name, ...rest] = page.split('/');
  $('#statusbar').classList.toggle('light', ['lock', 'kitchen', 'college'].includes(name));
  (routes[name] ?? routes.home)(rest.join('/'));
}
export const spinner = '<div class="scr"><div class="body empty"><span class="spin"></span></div></div>';

screen.addEventListener('click', (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>('[data-act],[data-go],[data-back]');
  if (!el || (el as HTMLButtonElement).disabled) return;
  if (el.dataset.act) void acts[el.dataset.act]?.(el);
  else if (el.dataset.go === page) screen.querySelector('.body')?.scrollTo({ top: 0, behavior: 'smooth' });
  else if (el.dataset.go) go(el.dataset.go);
  else back();
});
