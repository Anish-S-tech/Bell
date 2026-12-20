/**
 * Around the device: whose screen it is, the clock, and the world that moves an order along when
 * nobody is tapping (the kitchen cooks, the partner rides). "Play" presses the same buttons a person
 * would; there is nothing it can do that a hand cannot.
 */
import { $, api, arch, at, DEMO, hide, plus, reveal, screen, toast, wait } from './core';
import { active, connect, kitchen, late, showNight } from './crew';
import { rider } from './rider';
import { forget } from './ask';
import { disconnect } from './mcp';
import { afterRender, go, page, render } from './shell';
import { cart, cartCount, cartLines, clearCart, ENDED, extras, LANES, lanes, combos, lead, type Live, live, loadLane, phoneNow, S, save, seen, sidesOnly, startOver, WAY } from './store';
import { friendsLeft, joining, listen, quickOrder, refreshTrack, ride } from './student';
import { emptySwiggyCart } from './swiggy';
import type { Lane } from './understand';

const ROLES: [string, string][] = [['student', 'Student'], ['kitchen', 'Kitchen'], ['rider', 'Rider'], ['college', 'College'], ['ai', 'AI assistant']];
const OTHERS = ROLES.slice(1).map(([id]) => id);
let lastStudent = sessionStorage.getItem('huddle.student') ?? 'home', play = false, busy = false, last = 0;
const toRole = (id: string) => { hide($('#toast')); go(id === 'student' ? lastStudent : id); };
/** Another night: the college serves something else, so the run sells something else. */
async function night(n: number) { S.night = n; S.lane = 'L2'; save(); clearCart(); await loadLane('L2', null); go('lane/L2'); }

// ---------- the world: kitchen, Swiggy and the desk, through the real backend ----------
/** How long each person takes once the run has closed, when nobody plays them by hand. */
const PACE: Record<string, number> = { locked: 16_000, packed: 7_000, in_transit: 5_500, at_handover: 2_600 };
const SAY: Record<string, [string[], string, string]> = {
  open: [['api-k', 'api-d'], 'Orders close', 'One list to the kitchen; one trip booked with Swiggy dispatch (signed)'],
  locked: [['api-k'], 'Kitchen', 'Bags sealed, each with its own code'],
  packed: [['api-d'], 'Swiggy dispatch', 'Partner assigned and picked up (signed events)'],
  in_transit: [['api-d', 'd-desk'], 'Swiggy dispatch', "The partner's live position, then the drop with a photo"],
  at_handover: [['api-push', 'push-app'], 'Ready', 'One message to everyone in the batch, through Swiggy push'],
};
const due: Partial<Record<Lane, number>> = {}, moving = new Set<Lane>(), notes = new Map<string, string>();
const plan = (l: Lane) => {
  const s = live[l], ms = s && PACE[s.status];
  if (ms && !(s.status === 'at_handover' && s.readySent)) due[l] = Date.now() + ms; else delete due[l];
  if (l === 'L2') ride.nextAt = due.L2 ?? 0;
};
/** Whoever has the kitchen's or the partner's screen open does that job by hand. */
const byHand = (l: Lane) => { const st = live[l]?.status; return st === 'locked' ? page === 'kitchen' : ['packed', 'in_transit'].includes(st ?? '') && page === 'rider'; };
async function advance(l: Lane) {
  const id = S.orders[l], s = live[l];
  if (!id || !s || moving.has(l)) return;
  moving.add(l); delete due[l];
  try { await api(`${DEMO}/orders/${id}/advance`, 'POST'); const say = SAY[s.status]; if (say) arch.flow(...say); } catch (e) { toast((e as Error).message); }
  moving.delete(l);
  await sync(); plan(l);
}
async function sync() {
  const on = LANES.filter((l) => S.orders[l] && !ENDED.includes(live[l]?.status ?? ''));
  await Promise.all(on.map(async (l) => {
    const id = S.orders[l]!, was = live[l]?.status;
    try {
      const s = await api<Live>(`${DEMO}/orders/${id}`);
      if (S.orders[l] !== id) return;
      // A small group joined the hostel's bike: its times are that bike's now.
      const joined = live[l] && live[l]!.runId !== s.runId && s.status === 'open';
      live[l] = s;
      if (joined) { await loadLane(l, s.runId); if (lanes[l].tt) S.times[l] = lanes[l].tt!; S.own = null; save(); }
      if (s.status !== was) moved(l, was, s.status);
    } catch { /* keep the last known state */ }
  }));
  if (on.length) {
    const list = await api<{ id: string; body: string; orderId: string | null }[]>('/me/notifications').catch(() => []);
    for (const l of on) {
      const id = S.orders[l]!, latest = list.find((n) => n.orderId === id), before = notes.get(id);
      if (latest && before !== undefined && latest.id !== before && !OTHERS.includes(page)) push(latest.body, id);
      notes.set(id, latest?.id ?? '');
    }
  }
  if (page === 'kitchen') void kitchen(); else if (page === 'rider') void rider();
  draw();
}
function moved(l: Lane, from: string | undefined, to: string) {
  plan(l);
  // That run has closed, so the menus move on to the next one.
  if (from === 'open' && !ENDED.includes(to)) void loadLane(l, null);
  if (ENDED.includes(to)) hide($('#push'));
  if (['home', 'food'].includes(page)) render(); else void refreshTrack?.();
}
let pushT = 0;
function push(t: string, id: string) {
  const p = $('#push'); $('#pushText').textContent = t; reveal(p);
  p.onclick = () => { hide(p); go(`track/${id}`); };
  clearTimeout(pushT); pushT = window.setTimeout(() => hide(p), 4500);
}

// ---------- play: the next thing a person would tap ----------
/** A selector to press, a screen to open, or null when there is nothing to do but wait. */
function next(): string | (() => unknown) | null {
  const q = (s: string) => (screen.querySelector(s) ? s : null);
  if (screen.querySelector('.scanner, .pay-state')) return null;
  if (q('.pay-go')) return '.pay-go';
  if (q('.sheet .go.yes')) return '.sheet .go.yes';
  const l = S.lane, st = live[l]?.status, mine = active(l), [name, arg] = page.split('/');
  switch (name) {
    case 'lock': return '.lk-n';
    case 'home': return q('.live') ?? '.tile.hd';
    case 'lane': {
      if (cartCount() && cart.lane === arg) return '.cartbar';
      const k = leadKitchen(arg as Lane); return k ? `.rs[data-go="menu/${arg}/${k}"]` : null;
    }
    case 'menu': {
      const x = arg as Lane, star = extras(x).find((m) => /energy/i.test(m.name)), d = lead(x) ?? star;
      if (!cartCount() && q('[data-act="combo"]')) return '[data-act="combo"]';
      if (!(cartCount() && cart.lane === x)) return d ? `[data-act="inc"][data-id="${d.id}"]` : null;
      if (x === 'L2' && star && !cartLines().some((y) => y.m.kitchenType === 'instamart')) return `.plus[data-id="${star.id}"]`;
      return '.cartbar';
    }
    case 'cart': return cart.lane === 'L2' && !cart.now && (!cart.code || friendsLeft()) && q('.grp') || '[data-act="pay"],[data-act="pay-now"]';
    case 'group': return joining ? null : q('[data-act="invite"][data-own="0"]') ?? friendsLeft() ? '[data-act="share"]' : '[data-go="cart"]';
    case 'track': {
      if (st === 'open' && S.own) return q('[data-act="send-own"]') ?? q('[data-act="merge"]');
      if (st === 'open') return l === 'L3' ? '[data-act="leave"]' : '[data-act="ff"]';
      if (st === 'locked') return () => go('kitchen');
      if (st === 'packed' || st === 'in_transit') return () => go('rider');
      if (st === 'at_handover') return q('[data-act="scan"]');
      if (st === 'pending_payment') return '[data-act="pay-held"]';
      const after = LANES[LANES.indexOf(l) + 1];
      return !play ? null : after ? () => startLane(after) : () => { play = false; go('end'); };
    }
    case 'kitchen':
      if (!mine || st === 'open') return q('[data-act="k-ff"]') ?? (play ? () => toRole('student') : null);
      if (st !== 'locked') return play ? () => (l === 'L2' && ['packed', 'in_transit'].includes(st!) ? go('rider') : go(`track/${S.orders[l]}`)) : null;
      if (l === 'L3') return `[data-act="guest"][data-code="${live[l]!.bagCode}"]`;
      return q('[data-act="cook-all"]') ?? q('[data-act="seal-all"]') ?? q('[data-act="hand"]:not(:disabled)');
    case 'rider':
      if (l === 'L2' && st === 'at_handover' || !active('L2')) return play ? () => go(S.orders[l] ? `track/${S.orders[l]}` : 'home') : null;
      return q('[data-act="rd-yes"]') ?? q('[data-act="rd-there"]:not([data-wait])') ?? q('[data-act="rd-all"]:not(:disabled)') ?? q('[data-act="rd-pick"]') ?? q('[data-act="rd-photo"]') ?? q('[data-act="rd-ff"]');
    case 'ask': case 'ai': case 'college': return play ? () => toRole('student') : null;
    default: return play ? () => go('home') : null;
  }
}
const find = (sel: string) => [...screen.querySelectorAll<HTMLButtonElement>(sel)].find((x) => !x.disabled);
/** Presses the real control, visibly. */
async function tap(sel: string) {
  const el = find(sel); if (!el) return;
  el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  el.classList.add('tapped'); await wait(280); el.classList.remove('tapped');
  el.click();
}
const startLane = (l: Lane) => { S.lane = l; save(); go(active(l) ? `track/${S.orders[l]}` : `lock/${l}`); };

// ---------- everything the plan promised, each one tap away ----------
/** The restaurant a story starts at: the one with the pair, or the dish the message named. */
const leadKitchen = (l: Lane) => combos(l)[0]?.items[0].kitchenId ?? lead(l)?.kitchenId;
const menuOf = (l: Lane) => { const k = leadKitchen(l); go(k ? `menu/${l}/${k}` : `lane/${l}`); };
const dinner = async () => { if (sidesOnly('L2')) { S.night = 0; save(); clearCart(); await loadLane('L2', null); } };
/** A group with its own bike, up to the point where the host pays. */
async function ownBike() {
  await withCart('L2'); await wait(900);
  if (cart.code) { cart.code = null; await loadLane('L2', null); }
  go('group'); await wait(500); await tap('[data-act="invite"][data-own="1"]');
}
const orderNow = async (l: Lane, until: string[] = ['open']) => {
  S.lane = l;
  if (!active(l) || ![...until, 'open'].includes(live[l]!.status)) { toast('Placing a real order to show this…'); await quickOrder(l); }
  await sync();
  if (!until.includes('open') && live[l]?.status === 'open') await advance(l);
};
async function withCart(l: Lane) {
  if (l === 'L2') { await dinner(); if (cartLines().some((x) => x.m.kitchenType === 'instamart')) clearCart(); }
  if (cart.lane !== l) clearCart();
  S.lane = l; save(); { const k = lead(l)?.kitchenId; go(k ? `menu/${l}/${k}` : `lane/${l}`); }
  if (!(cartCount() && cart.lane === l)) { const d = lead(l); if (d) { await wait(350); await tap(`.add[data-id="${d.id}"]`); } }
  await wait(250); go('cart');
}
const track = (l: Lane) => go(`track/${S.orders[l]}`);
type Part = [string, string, string, () => unknown];
const GROUPS: [string, Part[]][] = [
  ['Order', [
    ['trigger', 'The message', 'One push, when dinner is on their mind', () => startFresh('L2')],
    ['L2', 'Biryani + energy drink', 'Restaurant and Instamart, one order', async () => { await dinner(); S.lane = 'L2'; menuOf('L2'); }],
    ['taste', 'Your favourites first', 'Counted from real orders', async () => { await dinner(); S.lane = 'L2'; go('lane/L2'); }],
    ['now', 'Order now, unchanged', 'Both prices, side by side', () => withCart('L2')],
  ]],
  ['Three ways', [
    ['L1', 'Inside college, no queue', 'Five-minute slots at the canteen', () => withCart('L1')],
    ['L3', 'Walk in to a restaurant', 'No rider, no fee', () => { S.lane = 'L3'; go('lane/L3'); }],
    ['leave', '"I\'m leaving"', 'Food finishes as you arrive', async () => { await orderNow('L3'); track('L3'); }],
  ]],
  ['Together', [
    ['group', 'Share the hostel bike', 'Five friends in, host fee ₹0', async () => { await withCart('L2'); await wait(700); go('group'); }],
    ['own', 'A bike of our own', '₹1,200 of food between friends earns it', ownBike],
  ]],
  ['The college menu decides', [
    ['plate', 'Follows the college menu', 'Biryani night: only what goes with it', () => night(7)],
    ['batches', 'Upma Thursday: one more bike', 'The college menu decides how many', async () => { await night(4); }],
    ['extra', 'A busy night', 'A bike fills up, another one opens', async () => { await dinner(); go('college'); showNight(); }],
  ]],
  ['Cook once, ride once', [
    ['sheet', 'One list for the kitchen', 'Cook, seal, hand over', async () => { await orderNow('L2', ['locked']); go('kitchen'); }],
    ['bike', 'One bike, many orders', 'Accept, scan, ride, photo', async () => { await orderNow('L2', ['locked']); go('rider'); }],
    ['late', 'A kitchen runs late', 'Everyone told, ₹20 each', async () => { await orderNow('L2', ['locked']); go('kitchen'); await wait(700); await late(); }],
  ]],
  ['When plans change', [
    ['friend', 'Send a friend', 'A code that works once', async () => { await orderNow('L2', ['open', 'locked', 'packed', 'in_transit']); track('L2'); await wait(900); await tap('[data-act="friend"]'); }],
    ['cancel', 'Cancel for free', 'Until orders close', async () => { await orderNow('L2'); track('L2'); await wait(900); await tap('[data-act="cancel"]'); }],
    ['bite', 'Last-Bite', 'Unclaimed bags at half price', () => go('lane/L2')],
  ]],
  ['College and AI', [
    ['switch', 'The college decides', 'Turn any of it off in one tap', () => go('college')],
    ['ledger', 'The monthly record', 'On time, food age, payouts', () => go('college')],
    ['ask', 'Ask, over MCP', 'Say it, confirm it, pay', () => go('ask')],
    ['connect', 'Connect an AI assistant', 'OAuth sign-in, asks before ordering', () => go('ai')],
  ]],
];
const PLAN = GROUPS.flatMap(([, parts]) => parts);
function startFresh(l: Lane) { S.lane = l; save(); go(`lock/${l}`); }

// ---------- drawing ----------
const set = (id: string, html: string) => { const el = $(id); if (el.dataset.was !== html) { el.innerHTML = html; el.dataset.was = html; } };
/** The time on the phone: where the order in view is in its run, on that run's own timetable. */
function clock() {
  const [name, arg] = page.split('/'), shopping = ['lock', 'lane', 'menu', 'cart', 'group'].includes(name), l = (shopping && arg ? arg : name === 'rider' ? 'L2' : S.lane) as Lane;
  const tt = (shopping ? null : S.orders[l] && S.times[l]) || lanes[l].tt, st = shopping ? undefined : live[l]?.status;
  if (!tt) return '9:41';
  const start = phoneNow(l, tt)!;
  const t = { open: plus(start, l === 'L1' ? 1 : 12), locked: l === 'L3' ? plus(tt.ready, -10) : tt.lock, packed: tt.sealed, in_transit: plus(tt.sealed, 3), at_handover: live[l]?.readySent ? tt.ready : l === 'L2' ? tt.desk : plus(tt.ready, -2), collected: plus(tt.ready, 3) }[st ?? ''] ?? start;
  return at(t).replace(/ [AP]M/, '');
}
function draw() {
  $('#clock').textContent = clock();
  const who = OTHERS.includes(page) ? page : 'student', work = { kitchen: LANES.some((l) => live[l]?.status === 'locked' && active(l)), rider: active('L2') && ['locked', 'packed', 'in_transit'].includes(live.L2!.status) } as Record<string, boolean>;
  set('#who', ROLES.map(([id, n]) => `<button data-who="${id}" class="${who === id ? 'on' : ''}" aria-pressed="${who === id}">${n}${work[id] ? '<i class="dot" aria-label="has work"></i>' : ''}</button>`).join(''));
  $('#play').textContent = play ? 'Pause' : 'Play';
  set('#planList', GROUPS.map(([g, parts]) => `<li class="pl-h">${g}</li>${parts.map((x) => { const [id, t, d] = x, i = PLAN.indexOf(x); return `<li class="${S.seen.includes(id) ? 'ok' : ''}"><i>${S.seen.includes(id) ? '✓' : ''}</i><span><b>${t}</b><small>${d}</small></span><button data-plan="${i}">Show me</button></li>`; }).join('')}`).join(''));
  $('#planCount').textContent = `${PLAN.filter(([id]) => S.seen.includes(id)).length} of ${PLAN.length} seen`;
  // A soft ring on the next thing to tap.
  const n = next(), el = typeof n === 'string' ? find(n) : undefined;
  screen.querySelectorAll('.nudge').forEach((x) => { if (x !== el) x.classList.remove('nudge'); });
  el?.classList.add('nudge');
}
async function again() {
  // An order still open is cancelled for real, so its place and money go back.
  for (const l of LANES) if (live[l]?.status === 'open') await api(`/me/orders/${S.orders[l]}/cancel`, 'POST').catch(() => undefined);
  startOver(); forget(); disconnect(); emptySwiggyCart(); notes.clear(); for (const l of LANES) delete due[l];
  lastStudent = 'home';
  await Promise.allSettled(LANES.map((l) => loadLane(l, null, true)));
  go('lock/L2');
}
const panel = (id: string, show: boolean) => { $(id).hidden = !show; $(id === '#plan' ? '#planBtn' : '#engineBtn').setAttribute('aria-expanded', String(show)); };

export async function startStory(fit: () => void) {
  connect({ advance, sync, night });
  listen({ repainted: draw, changed: () => void sync(), skip: (l) => void advance(l) });
  afterRender(() => {
    if (!OTHERS.includes(page)) {
      lastStudent = page; sessionStorage.setItem('huddle.student', page);
      // What the student is looking at decides whose kitchen and whose trip come up next.
      const [name, arg] = page.split('/'), l = name === 'lane' || name === 'lock' ? arg as Lane : name === 'cart' && cartCount() ? cart.lane : name === 'track' ? LANES.find((x) => S.orders[x] === arg) : undefined;
      if (l && WAY[l] && l !== S.lane) { S.lane = l; save(); }
    }
    fit(); draw();
  });
  $('#play').onclick = () => { play = !play; last = Date.now(); draw(); };
  $('#again').onclick = () => { play = false; void again(); };
  $('#who').onclick = (e) => { const b = (e.target as HTMLElement).closest<HTMLElement>('[data-who]'); if (b) { play = false; toRole(b.dataset.who!); } };
  $('#planBtn').onclick = () => { panel('#plan', $('#plan').hidden); panel('#engine', false); };
  $('#engineBtn').onclick = () => { panel('#engine', $('#engine').hidden); panel('#plan', false); };
  document.querySelectorAll<HTMLElement>('[data-close]').forEach((b) => { b.onclick = () => { panel('#plan', false); panel('#engine', false); }; });
  $('#planList').onclick = async (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-plan]'); if (!b || busy) return;
    busy = true; play = false; $('#planList').classList.add('wait'); screen.querySelectorAll('.sheet').forEach((x) => x.remove());
    try { await PLAN[Number(b.dataset.plan)][3](); seen(PLAN[Number(b.dataset.plan)][0]); } catch (err) { toast((err as Error).message); }
    busy = false; $('#planList').classList.remove('wait'); draw();
  };
  await Promise.allSettled(LANES.filter((l) => S.orders[l]).map(async (l) => { live[l] = await api<Live>(`${DEMO}/orders/${S.orders[l]}`); plan(l); }));
  setInterval(() => { if (LANES.some(active)) void sync(); }, 2500);
  last = 0;
  setInterval(() => {
    // Somebody has to cook and ride. An open sheet (cancel, send a friend) holds the clock.
    if (!busy && !screen.querySelector('.sheet')) for (const l of LANES) if (due[l] && Date.now() >= due[l]! && !moving.has(l) && !byHand(l)) void advance(l);
    if (!play || busy || moving.size || Date.now() - last < 1900) return;
    const n = next(); if (!n) return;
    last = Date.now();
    if (typeof n === 'string') void tap(n); else void n();
  }, 300);
  draw();
}
