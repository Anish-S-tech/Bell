/**
 * Prototype: Swiggy on an iPhone, with Huddle added to it, and everyone else who touches an order.
 *
 *   understand.ts  what a message means (pure, tested)      shell.ts    the phone: screens, taps, back
 *   store.ts       runs, cart and orders, from the API      student.ts  the student's Huddle screens
 *   swiggy.ts      ordinary Swiggy, through Swiggy's MCP    ask.ts      the assistant, a real MCP client
 *   pack.ts art.ts pictures                                 mcp.ts      the MCP client and its sign-in
 *   crew.ts        kitchen tablet, college console          rider.ts    the Swiggy partner's phone
 *   story.ts       whose screen, the clock, the world that cooks and rides, and Play
 *
 * Every figure comes from the API. The clock is skipped, and the kitchen, rider and Swiggy itself are
 * simulated; the calls between them are real. Development and demo use only: illustrative screens, no
 * Swiggy artwork, invented restaurants. (In the backend's code Huddle is still called Bell.)
 */
import './preview.css';
import './huddle.css';
import { $, esc, preload, toast } from './core';
import { pic } from './pack';
import { go, page, paint, render, spinner } from './shell';
import { dishes, LANES, loadLane, loadMe, loadTaste, loadWeek, whenCompared } from './store';
import { startStory } from './story';
import { loadProducts, loadSwiggy } from './swiggy';

/** The kitchen and the college work on a tablet when there is room for one; everyone else is on a phone. */
function fit() {
  const tablet = innerWidth >= 900 && ['kitchen', 'college'].includes(page), box = $('#fit'), [w, h] = tablet ? [1120, 740] : [406, 860];
  box.classList.toggle('tablet', tablet);
  const room = innerHeight - $('.stagebar').offsetHeight - 28;
  box.style.setProperty('--s', String(Math.max(0.5, Math.min(1.25, room / h, (innerWidth - 28) / w))));
}
addEventListener('resize', fit);

(async () => {
  const was = page;
  fit(); paint(spinner);
  try { await loadMe(); } catch (e) { paint(`<div class="scr"><div class="body empty"><b>The backend isn't running</b><small>${esc((e as Error).message)}</small></div></div>`); return; }
  const lanes = await Promise.allSettled([...LANES.map((l) => loadLane(l)), loadWeek(), loadTaste()]);
  lanes.forEach((r) => { if (r.status === 'rejected') toast((r.reason as Error).message); });
  await startStory(fit);
  whenCompared(() => { if (page.startsWith('menu/L2')) render(); });
  go(was || 'lock/L2', true);
  preload(LANES.flatMap((l) => dishes(l).map((m) => pic(m.name, m.category))));
  await loadSwiggy().catch(() => undefined);
  if (['home', 'food'].includes(page)) render();
  void loadProducts().catch(() => undefined);
})();
