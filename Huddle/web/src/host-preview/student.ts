/**
 * The student's phone. Swiggy's home stays Swiggy ("Order now"); Huddle adds one thing, ordering
 * ahead, and asks one question: where will you be? Everything here comes from the API.
 */
import { kitchenImage } from '../lib/images';
import { $, api, arch, at, clean, DEMO, esc, everyFrame, I, MARK, NAME, plus, rupees, screen, SPARK, toast, wait } from './core';
import { how } from './art';
import { buildMap, type Pt } from './map';
import { pic } from './pack';
import { checkout, type Payment } from './pay';
import { patchInner } from './patch';
import { act, back, boneBill, boneRows, dismiss, go, onLeave, page, paint, render, route, spinner, ui } from './shell';
import {
  ADDRESS, add, cart, cartCount, cartLines, clash, clearCart, type Combo, combos, compared, current, day, desk, dishes, ENDED, byOrders, extras, myTimes, orderedBy, loadTaste, LANES, lanes, inMin, lead, live, loadLane, lockTime, me,
  type Batch, type MenuItem, nonVeg, onRun, onSwiggy, orderBody, pointFor, phoneNow, placeOf, readyTime, restoreCart, loadMe, S, save, saveCart, seen, sidesOnly, statusLine, WAY, when,
} from './store';
import { fillSwiggyCart, instamartNow, payRegular, searchProducts, swiggyList } from './swiggy';
import type { Lane } from './understand';

// ---------- pieces ----------
const TABS: [string, string, string][] = [
  ['home', 'Swiggy', 'M3 11 12 3l9 8v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z'],
  ['food', 'Food', 'M7 2v9a2 2 0 0 0 2 2v9h2v-9a2 2 0 0 0 2-2V2h-2v6h-1V2H9v6H8V2zm10 0c-2 0-3 2-3 5v6h2v9h2V2z'],
  ['hub', NAME, ''],
  ['im', 'Instamart', 'M5 8h14l-1.2 13H6.2zM9 8a3 3 0 0 1 6 0h2A5 5 0 0 0 7 8z'],
  ['orders', 'Orders', 'M6 2h12v20l-3-2-3 2-3-2-3 2zm3 5v2h6V7zm0 4v2h6v-2z'],
];
const tabbar = (on: string) => `<nav class="tabbar">${TABS.map(([id, l, d]) => (id === 'hub'
  ? `<button class="orb-wrap ${on === id ? 'on' : ''}" data-go="hub" aria-label="${NAME}"><span class="orb">${MARK}${current() ? '<i class="orb-dot"></i>' : ''}</span>${NAME}</button>`
  : `<button class="${on === id ? 'on' : ''}" data-go="${id}"><svg viewBox="0 0 24 24"><path d="${d}"/></svg>${l}</button>`)).join('')}</nav>`;
const top = (t: string, sub: string, lane?: Lane) => `<div class="topbar"><button data-back aria-label="Back">${I.back}</button><span class="tb-t"><b>${esc(t)}</b><small>${esc(sub)}</small></span>${lane ? `<i class="lane-tag">${WAY[lane].tag}</i>` : '<span></span>'}</div>`;
const step = (id: string, q: number, small = false, l?: Lane) => { const d = `data-id="${id}"${l ? ` data-lane="${l}"` : ''}`; return q
  ? `<span class="add q ${small ? 'sm' : ''}"><button class="minus" data-act="dec" ${d} aria-label="Remove one">−</button><b>${q}</b><button data-act="inc" ${d} aria-label="Add one">+</button></span>`
  : `<button class="add" data-act="inc" ${d}>ADD</button>`; };
const veg = (m: MenuItem) => `<span class="${nonVeg(m.name) ? 'nv' : 'vg'}"></span>`;
/** The one live order, always one tap away. */
function liveStrip() {
  const l = current(); if (!l) return '';
  return `<button class="live" data-k="live" data-go="track/${S.orders[l]}"><span class="live-dot"></span><span><b>${esc(statusLine(live[l]!.status, l, live[l]!.readySent))}</b><small>${esc(WAY[l].verb)} · bag ${esc(live[l]!.bagCode)}</small></span><i>›</i></button>`;
}

// ---------- the message that starts it all ----------
route('lock', (id) => {
  const l = (id || 'L2') as Lane, t = lanes[l].tt;
  if (!t) { go('home', true); return; }
  // The real message, or (when this student has had today's one message already) the same kind of text.
  const two = (c: string) => dishes(l).filter((m) => m.category === c).slice(0, 2).map((m) => `${m.name} ${rupees(m.pricePaise)}`).join(', ');
  const text = lanes[l].trigger ?? (l === 'L3' ? `Going out? Pre-order ${lead(l)?.name ?? 'your meal'} ${rupees(lead(l)?.pricePaise ?? 0)}, walk in, eat.`
    : l === 'L1' ? `${two('snack')} inside college, ready in ${when(l)}. Skip the queue.`
      : `${two(sidesOnly(l) ? 'drink' : 'meal')} at your hostel, ${readyTime(l)}. Order by ${lockTime(l)}.`);
  paint(`<div class="scr lockscr"><div class="lk-t"><small>${esc(day(l))}</small><b>${at(phoneNow(l)!).replace(/ [AP]M/, '')}</b></div>
    <button class="lk-n" data-act="open-run" data-lane="${l}"><span class="push-ic"><i></i><i></i><i></i></span><span><small>SWIGGY · ${NAME.toUpperCase()}</small><b>${esc(text)}</b></span></button>
    <p>Tap the message</p></div>`);
});
act('open-run', (el) => { seen('trigger'); go(`lane/${el.dataset.lane}`); });

// ---------- Swiggy home: its own tiles, and one more ----------
let fast = false, rated = false;
const rcard = (r: (typeof swiggyList)[number]) => `<button class="rc" data-go="sr/${r.id}"><span class="rc-img"><img src="${kitchenImage(clean(r.name), 'restaurant')}" alt="" loading="lazy"/>${r.offer ? `<i class="off">${esc(r.offer.toUpperCase())}</i>` : ''}</span>
  <span class="rc-t"><b>${esc(clean(r.name))}</b><span class="rc-m"><i class="star">★</i>${r.rating} • ${esc(r.etaRange)}</span><span class="rc-s">${esc(r.cuisines.join(', '))}${r.distanceKm ? ` · ${r.distanceKm} km` : ''}</span></span></button>`;
const address = () => `<header class="h-home"><span class="addr">${I.pin}<span><b>Hostel</b><small>${esc(desk())}, Kaveri Institute</small></span></span><button class="avatar" data-go="account" aria-label="Account">${esc((me?.name ?? 'S')[0])}</button></header>`;
route('home', () => {
  const pair = combos('L2')[0], short = (m: MenuItem) => m.name.replace(/^(chicken|veg) (?=biryani)/i, '').replace(/ \(.*/, '').toUpperCase();
  paint(`
    <div class="scr home"><div class="body">
      <div class="h-top">${address()}
        <button class="sbox" data-go="search"><span>Search for restaurant, item or more</span>${I.search}</button>
        <div class="tiles">
          <button class="tile" data-go="food"><b>FOOD DELIVERY</b><small>FROM RESTAURANTS</small><i>30–40 MINS</i><img src="${pic('Masala dosa')}" alt=""/></button>
          <button class="tile" data-go="im"><b>INSTAMART</b><small>THE EVERYTHING STORE</small><i>RIGHT NOW</i><img class="pk" src="${pic('Toned milk')}" alt=""/></button>
          <button class="tile hd" data-go="hub"><b>${MARK}HUDDLE</b><small>FOOD + DRINKS, ONE ORDER</small>${pair ? `<i>${esc(pair.items.map(short).join(' + '))} ${rupees(pair.pricePaise)}</i>${pair.items.map((m) => `<img class="pk" src="${pic(m.name, m.category)}" alt=""/>`).join('')}` : ''}</button>
        </div></div>
      <h3 class="sec">Restaurants near your hostel</h3>
      <div class="rlist">${swiggyList.slice(0, 4).map(rcard).join('') || boneRows(3)}</div>
      <button class="alt wide" data-go="food">See all restaurants</button>
    </div>${liveStrip()}${tabbar('home')}</div>`);
});
route('food', () => {
  const list = swiggyList.filter((r) => (!ui.vegOnly || r.veg) && (!fast || r.etaMinutes <= 30) && (!rated || r.rating >= 4.2));
  paint(`<div class="scr home"><div class="body">${address()}
      <div class="srch"><button class="sbox" data-go="search"><span>Search for 'Biryani'</span>${I.search}</button><button class="veg ${ui.vegOnly ? 'on' : ''}" data-act="veg" aria-pressed="${ui.vegOnly}"><b>VEG</b><i></i></button></div>
      <div class="chips"><button class="chip ${fast ? 'on' : ''}" data-act="fast">Under 30 min</button><button class="chip ${rated ? 'on' : ''}" data-act="rated">Rated 4.2+</button></div>
      <h3 class="sec">${swiggyList.length ? `${list.length} restaurants delivering now` : 'Restaurants delivering now'}</h3>
      <div class="rlist">${!swiggyList.length ? boneRows(5) : list.map(rcard).join('') || `<p class="muted small">Nothing matches. Tap a filter again to clear it.</p>`}</div>
    </div>${liveStrip()}${tabbar('food')}</div>`);
});
act('fast', () => { fast = !fast; render(); });
act('rated', () => { rated = !rated; render(); });
act('veg', () => { ui.vegOnly = !ui.vegOnly; toast(ui.vegOnly ? 'Showing veg only' : 'Showing everything'); render(); });

// ---------- Huddle: one page, laid out like any Swiggy restaurant. The hostel first; two more places beside it ----------
let bites: { id: string; pricePaise: number; items: string[] }[] = [];
/** The one kitchen being looked at on each way, when the student picked one. */
/** Which side a screen belongs to: lane/L2, or menu/L2/<restaurant>. */
const laneIn = () => (/^(lane|menu)\//.test(page) ? page.split('/')[1] as Lane : null);
/** Inside the college or outside it, said the same way everywhere: blue is inside, orange is outside. */
const badge = (kitchenId: string) => { const p = placeOf(kitchenId); return !p || p.type === 'instamart' ? '' : `<span class="io-b ${p.inside ? 'in' : ''}">${p.inside ? 'INSIDE' : 'OUTSIDE'}</span>`; };
const whereIs = (kitchenId: string) => { const p = placeOf(kitchenId); return !p ? '' : p.inside ? p.block ?? 'On campus' : p.km ? `${p.km} km away` : 'Near the gate'; };
const WHY: Record<Batch['kind'], string> = { fixed: 'Every night', menu: 'Added tonight', extra: 'Extra bike', group: 'Only your group' };
/** The day's departures. Tap one to ride on it. */
function times(l: Lane) {
  const bs = lanes[l].batches, on = lanes[l].run?.id; if (l === 'L3' || bs.length < 2 && l !== 'L2') return '';
  return `<div class="times" role="radiogroup" aria-label="${l === 'L2' ? 'Which bike' : 'Which break'}">${bs.map((b, i) => `<button role="radio" aria-checked="${b.id === on}" data-k="${b.id}" class="${b.id === on ? 'on' : ''}" data-act="batch" data-lane="${l}" data-id="${b.id}" ${b.full && b.id !== on ? 'disabled' : ''}><b>${l === 'L1' && i === 0 && b.id === on ? `In ${inMin(l, b.readyAt)} min` : at(b.readyAt)}</b><small>${b.full ? 'Full' : l === 'L1' ? esc(b.name.replace(/ run$/i, '').replace('-', ' ')) : b.kind === 'fixed' && b.ordered ? `${b.ordered} going` : /exam/i.test(b.name) ? 'Exam week' : WHY[b.kind]}</small></button>`).join('')}${l === 'L2' ? `<button class="now" data-go="food"><b>Now</b><small>30–40 min</small></button>` : ''}</div>`;
}
act('batch', async (el) => {
  const { lane: l, id } = el.dataset as { lane: Lane; id: string }; if (lanes[l].run?.id === id || el.classList.contains('busy')) return;
  el.classList.add('busy');
  try { await loadLane(l, id); seen('batches'); } catch (e) { toast((e as Error).message); }
  render();
});
const prices = new Map<string, Quote>(); // what each pair costs, delivered
const comboBody = (c: Combo) => ({ runId: lanes[c.lane].run!.id, handoverPointId: pointFor(c.lane, c.items[0].kitchenId)?.id, items: c.items.map((m) => ({ menuItemId: m.id, quantity: 1 })), useCredits: true });
const priceOf = async (c: Combo) => { const q = await onRun(c.lane, () => api<Quote>('/orders/quote', 'POST', comboBody(c))); prices.set(c.key, q); return q; };
/** Priced as the page opens, so one tap is enough to reach the payment. */
/** Photos, prices and Last-Bite for both sides, ready before the student switches. */
const photos = new Map<string, HTMLImageElement>();
function warm() {
  for (const l of LANES) {
    for (const m of [...dishes(l), ...extras(l)]) { const src = pic(m.name, m.category); if (!photos.has(src)) { const i = new Image(); i.src = src; photos.set(src, i); void i.decode().catch(() => undefined); } }
    void priceCombos(l);
  }
}
async function priceCombos(l: Lane) {
  const todo = combos(l).filter((c) => !prices.has(c.key)); if (!todo.length) return;
  await Promise.allSettled(todo.map(priceOf));
  if (page.startsWith(`menu/${l}/`)) render();
}
/** What goes together from this restaurant, in one tap. */
function together(l: Lane, k: string) {
  const list = combos(l).filter((c) => c.items[0].kitchenId === k).filter((c) => !ui.vegOnly || !c.items.some((m) => nonVeg(m.name))).slice(0, 1); if (!list.length) return '';
  const name = (c: Combo) => c.items.map((m) => esc(m.name)).join(' + ');
  return `<div class="combos">${list.map((c) => {
    const q = prices.get(c.key);
    return `<div class="combo" data-k="${c.items.map((m) => m.id).join()}"><span class="cb-i">${c.items.map((m) => `<img src="${pic(m.name, m.category)}" alt=""/>`).join('<i>+</i>')}</span><span class="cb-t"><b>${name(c)}</b><small>${rupees(c.pricePaise)}${q?.feePaise ? ` + ${rupees(q.feePaise)} ${l === 'L2' ? 'delivery' : 'fee'}` : ''}</small></span><button class="go sm" data-act="combo" data-key="${c.key}" aria-label="Order ${name(c)}">Order</button></div>`;
  }).join('')}</div>`;
}
/** One tap: the pair, its price and the payment. The cart is left as it was. */
act('combo', async (el) => {
  const l = laneIn()!, c = combos(l).find((x) => x.key === el.dataset.key); if (!c || el.classList.contains('busy')) return;
  let q = prices.get(c.key);
  if (!q) { el.classList.add('busy'); try { q = await priceOf(c); } catch (e) { toast((e as Error).message); return; } finally { el.classList.remove('busy'); } }
  if (laneIn() !== l) return;
  payFor(l, q, () => comboBody(c), c.items[0].kitchenId, null, () => undefined, `<div class="pay-bag">${c.items.map((m) => `<span><img src="${pic(m.name, m.category)}" alt=""/><b>${esc(m.name)}</b><em>${rupees(m.pricePaise)}</em></span>`).join('')}${q.feePaise ? `<span><i>${l === 'L2' ? I.bike : WAY[l].icon}</i><b>${l === 'L2' ? 'One bike, shared' : 'No queue'}</b><em>${rupees(q.feePaise)}</em></span>` : ''}${q.creditUsedPaise ? `<span class="okc"><i></i><b>Your credit</b><em>−${rupees(q.creditUsedPaise)}</em></span>` : ''}</div>`);
});
async function loadBites() {
  const p = me?.pickupPoint?.id; if (!p) return;
  bites = await fetch(`/pickup-points/${p}/last-bite`).then((r) => r.json()).catch(() => []);
}
const biteCard = () => bites.slice(0, 1).map((b) => `<div class="bite"><span><small>LAST-BITE · HALF PRICE</small><b>${esc(b.items.map((x) => x.replace(/^1 × /, '')).join(', '))}</b><small>Nobody collected it. At ${esc(desk())} now.</small></span><button class="go sm" data-act="bite" data-id="${b.id}">${rupees(b.pricePaise)}</button></div>`).join('');
act('bite', (el) => {
  const b = bites.find((x) => x.id === el.dataset.id); if (!b) return;
  void checkout('Last-Bite', b.pricePaise, async () => ({
    payment: (await api<{ payment: Payment }>(`/last-bite/${b.id}/buy`, 'POST')).payment,
    after: () => { seen('bite'); S.bite = null; save(); bites = []; toast('Yours. Take it from the desk.'); render(); },
  }), 'The bag is yours. Nothing wasted.');
});

const okVeg = (m: MenuItem) => !ui.vegOnly || !nonVeg(m.name);
const inCart = (m: MenuItem, l: Lane) => (cart.lane === l ? cart.lines[m.id] ?? 0 : 0);
const vegSw = () => `<button class="veg ${ui.vegOnly ? 'on' : ''}" data-act="veg" aria-pressed="${ui.vegOnly}"><b>VEG</b><i></i></button>`;
/** The student's own usuals from any restaurant on this run; the college's, until there are enough. */
function forYou(l: Lane) {
  const all = [...dishes(l), ...extras(l)].filter(okVeg), mine = all.filter((m) => myTimes(m.id)).sort((a, b) => myTimes(b.id) - myTimes(a.id) || byOrders(a, b)).slice(0, 6);
  const list = [...mine, ...all.filter((m) => !mine.includes(m) && orderedBy(m.id)).sort(byOrders)].slice(0, Math.max(4, mine.length)); if (!list.length) return '';
  return `<h2 class="pick-h">${mine.length ? 'Your favourites' : 'Most ordered in your college'}</h2><div class="fav">${list.map((m) => { const n = myTimes(m.id); return `<div class="fv" data-k="f${m.id}"><img src="${pic(m.name, m.category)}" alt=""/><span><b>${esc(m.name)}</b><em class="${n ? 'me' : ''}">${n ? `♥ ${n} time${n > 1 ? 's' : ''}` : `${orderedBy(m.id)} orders`}</em>${step(m.id, inCart(m, l), true, l)}</span></div>`; }).join('')}</div>`;
}
/** One restaurant: what most people order from it, then everything else. */
route('menu', (id) => {
  const [l, k] = id.split('/') as [Lane, string], i = lanes[l], all = [...dishes(l), ...extras(l)].filter((m) => m.kitchenId === k);
  // It may not be cooking for another night's run.
  if (!i?.run || !i.tt || !all.length) { go(`lane/${l}`, true, 'back'); return; }
  if (sidesOnly(l)) seen('plate');
  const store = all[0].kitchenType === 'instamart', inside = !!placeOf(k)?.inside, list = all.filter(okVeg).sort(byOrders), top = store ? [] : list.filter((m) => orderedBy(m.id)).slice(0, 3), rest = list.filter((m) => !top.includes(m));
  const now = (m: MenuItem) => (l === 'L2' ? onSwiggy(m.id)?.pricePaise ?? 0 : 0);
  const row = (m: MenuItem, rank = 0) => `<div class="dish" data-k="${m.id}" data-act="dish" data-id="${m.id}"><div class="d-l">${veg(m)}${myTimes(m.id) ? `<span class="best me">♥ You, ${myTimes(m.id)} time${myTimes(m.id) > 1 ? 's' : ''}</span>` : rank ? `<span class="best">#${rank} · ${orderedBy(m.id)} orders</span>` : ''}<b>${esc(m.name)}</b><span class="d-p">${rupees(m.pricePaise)}</span>${now(m) > m.pricePaise ? `<small>${rupees(now(m))} if ordered now</small>` : ''}</div><div class="d-r"><img src="${pic(m.name, m.category)}" alt=""/>${step(m.id, inCart(m, l))}</div></div>`;
  // Biggest saving on the printed price first.
  const saves = (m: MenuItem) => (m.mrpPaise ?? m.pricePaise) - m.pricePaise;
  const packs = [...extras(l)].filter(okVeg).sort((a, b) => saves(b) - saves(a)).map((m) => `<div class="pc" data-k="${m.id}"><span class="pc-i"><img src="${pic(m.name, m.category)}" alt=""/>${inCart(m, l) ? step(m.id, inCart(m, l), true) : `<button class="plus" data-act="inc" data-id="${m.id}" aria-label="Add ${esc(m.name)}">+</button>`}</span><b>${rupees(m.pricePaise)}${saves(m) ? ` <s>${rupees(m.mrpPaise!)}</s>` : ''}</b><span>${esc(m.name)}</span></div>`).join('');
  const shelf = packs && `<h3 class="sec">${store ? 'Drinks and snacks' : 'Add from Instamart'} <small>${store ? 'batch price' : 'same bag'}</small></h3><div class="shelf ${store ? 'grid' : ''}">${packs}</div>`;
  const hand = l === 'L2' ? `At your hostel ${readyTime(l)}` : l === 'L1' ? `Ready ${readyTime(l)}` : `Eat there from ${readyTime(l)}`;
  paint(`
    <div class="scr lane menu"><div class="topbar"><button data-back aria-label="Back">${I.back}</button><span class="tb-t"><b>${store ? 'Instamart' : esc(all[0].kitchenName)}</b><small>${store ? '' : `${badge(k)} ${esc(whereIs(k))} · `}${esc(hand)}</small></span>${vegSw()}</div><div class="body ${inside ? 'in' : ''}">
      ${store ? shelf : `${together(l, k)}${top.length ? `<h3 class="sec">Most ordered here</h3>${top.map((m, n) => row(m, n + 1)).join('')}` : ''}${shelf}${rest.length ? `<h3 class="sec">${top.length ? 'More from here' : 'Menu'}</h3>${rest.map((m) => row(m)).join('')}` : ''}`}
      ${list.length ? '' : '<div class="empty"><b>Nothing veg here tonight</b><button class="alt sm" data-act="veg">Show everything</button></div>'}
    </div>${cart.lane === l && cartBar() || liveStrip()}${tabbar('hub')}</div>`);
  warm();
});
route('lane', (id) => {
  const l = id as Lane, i = lanes[l];
  if (sidesOnly(l)) seen('plate');
  // One question, one row: pick it up inside the college, or from outside, by bike or at the table.
  const inside = l === 'L1', off = (x: Lane) => !(lanes[x].enabled && lanes[x].run);
  const tabs = `<div class="io at-${l}" role="tablist"><i class="in">INSIDE COLLEGE</i><i>OUTSIDE</i>${([['L1', 'Pick up', WAY.L1.icon], ['L2', 'To my hostel', I.bike], ['L3', 'Eat there', WAY.L3.icon]] as [Lane, string, string][]).map(([x, t, icon]) => `<button role="tab" aria-selected="${x === l}" class="${x === 'L1' ? 'in' : ''} ${x === l ? 'on' : ''}" data-go="lane/${x}">${icon}<b>${off(x) ? 'Off' : t}</b></button>`).join('')}</div>`;
  const head = `<div class="topbar"><button data-back aria-label="Back">${I.back}</button><span class="tb-t hdt"><b>${MARK}${NAME}</b><small>${esc(desk())}, Kaveri Institute</small></span><button data-go="search" aria-label="Search">${I.search}</button></div>${tabs}`;
  if (!i?.run || !i.tt) { paint(`<div class="scr lane">${head}<div class="body ${inside ? 'in' : ''}"><div class="empty"><b>Switched off by your college</b><small>The other ways still work.</small></div></div>${tabbar('hub')}</div>`); return; }
  // Restaurants first, the busiest on top. A menu is one tap in.
  const list = dishes(l).filter(okVeg), packs = extras(l).filter(okVeg), total = (ms: MenuItem[]) => ms.reduce((a, m) => a + orderedBy(m.id), 0);
  const ks = [...new Set(list.map((m) => m.kitchenId))].map((k) => list.filter((m) => m.kitchenId === k).sort(byOrders)).sort((a, b) => total(b) - total(a));
  const card = (ms: MenuItem[], store = false) => { const k = ms[0].kitchenId, n = total(ms); return `<button class="rs" data-k="r${k}" data-go="menu/${l}/${k}"><img src="${pic(ms[0].name, ms[0].category)}" alt=""/><span><b>${store ? 'Instamart' : esc(ms[0].kitchenName)}</b><small>${store ? 'Drinks and snacks, batch price' : esc(whereIs(k))}${n ? ` · ${n} orders` : ''}</small><em>${esc(ms.slice(0, 2).map((m) => m.name).join(', '))}</em></span><i>›</i></button>`; };
  seen('taste');
  paint(`
    <div class="scr lane">${head}<div class="body ${inside ? 'in' : ''}">
      ${times(l)}
      ${forYou(l)}
      <div class="rs-h"><h2>${sidesOnly(l) ? 'Goes well with dinner' : inside ? 'Places inside college' : 'Restaurants outside'}</h2>${vegSw()}</div>
      ${ks.map((ms) => card(ms)).join('')}${packs.length ? card([...packs].sort(byOrders), true) : ''}
      ${ks.length || packs.length ? '' : `<div class="empty"><b>${ui.vegOnly ? 'Nothing veg on this run' : 'Sold out'}</b>${ui.vegOnly ? '<button class="alt sm" data-act="veg">Show everything</button>' : '<small>Try another time above.</small>'}</div>`}
      ${l === 'L2' ? `<div id="bites">${biteCard()}</div>` : ''}
      <button class="sbox askb" data-go="ask"><span>Can't decide? Ask ${NAME}</span>${SPARK}</button>
    </div>${cart.lane === l && cartBar() || liveStrip()}${tabbar('hub')}</div>`);
  warm();
  void loadBites().then(() => { const b = $('#bites'); if (b && page === 'lane/L2') b.innerHTML = biteCard(); });
});
const bump = (d: number) => async (el: HTMLElement) => {
  const id = el.dataset.id!, l = (el.dataset.lane as Lane | undefined) ?? laneIn() ?? cart.lane, c = d > 0 ? clash(id, l) : null, was = JSON.stringify(cart);
  paying = false;
  add(id, d, l);
  // One tap always adds. If that meant leaving another restaurant's food behind, one tap brings it back.
  if (c) undo(c.why === 'kitchen' ? `Switched from ${c.from}` : 'Started a new order', was); else dropUndo();
  if (page === 'search') { redrawSearch(); return; }
  if (page === 'cart' && !cartCount()) back(); else render();
};
act('inc', bump(1)); act('dec', bump(-1));
/** Anywhere on the dish adds it, not only the small button. */
act('dish', (el) => { if (!(cart.lines[el.dataset.id!] && cart.lane === laneIn())) void bump(1)(el); });
let undoT = 0;
const dropUndo = () => { clearTimeout(undoT); screen.querySelector('.undo')?.remove(); };
function undo(text: string, was: string) {
  dropUndo();
  const u = document.createElement('div'); u.className = 'undo'; u.setAttribute('role', 'status');
  u.innerHTML = `<span>${esc(text)}</span><button>UNDO</button>`;
  u.querySelector('button')!.onclick = () => { restoreCart(was); dropUndo(); if (page === 'search') redrawSearch(); else render(); };
  screen.appendChild(u); undoT = window.setTimeout(dropUndo, 5000);
}
/** The cart, one tap away, wherever something was added. */
const cartBar = () => { const n = cartCount(); return n ? `<button class="cartbar" data-k="cartbar" data-go="cart"><span>${n} item${n > 1 ? 's' : ''}<small>${rupees(cartLines().reduce((a, x) => a + x.q * x.m.pricePaise, 0))}</small></span><b>${shortBy() ? `Add ${rupees(shortBy())} more` : 'View cart ›'}</b></button>` : ''; };

// ---------- cart ----------
interface Quote { foodPaise: number; feePaise: number; creditUsedPaise: number; totalPaise: number; onDemandFeePaise: number }
interface Savings { comparable: boolean; swiggy: { itemTotalPaise: number; deliveryPaise: number; taxesAndChargesPaise: number; toPayPaise: number } }
export interface Group { code: string; ownBike: { needsPaise: number; paidPaise: number; ready: boolean } | null; run: { id: string; readyAt: string; orderBy: string }; members: { name: string | null; paid: boolean }[]; hostFreeAt: number }
/** A run only carries a basket of ₹40 or more, unless friends share it (the backend's small-item rule). */
const MIN_BASKET = 4000;
const shortBy = () => (cart.lane === 'L2' && !cart.code && cartCount() ? Math.max(0, MIN_BASKET - cartLines().reduce((a, x) => a + x.q * x.m.pricePaise, 0)) : 0);
/** What would fill a basket that is too small: cheap things that can share the bag, best picks first. */
/** What would complete the cart: something to drink beside the food, or something to eat beside the drink. */
const goesWith = () => { const ls = cartLines(), has = (c: string[]) => ls.some((x) => c.includes(x.m.category)); return has(['meal', 'snack']) ? (has(['drink']) ? [] : extras('L2').filter((m) => m.category === 'drink' || m.category === 'dessert').slice(0, 3)) : [...new Map(dishes('L2').filter((m) => m.category === (sidesOnly('L2') ? 'snack' : 'meal')).map((m) => [m.kitchenId, m])).values()].slice(0, 3); };
const toppers = () => { const inCart = new Set(cartLines().map((x) => x.m.id)), need = shortBy(); return [...extras('L2'), ...dishes('L2').filter((m) => m.kitchenId === cart.kitchenId || !cartLines().some((x) => x.m.kitchenType !== 'instamart'))].filter((m) => !inCart.has(m.id) && m.pricePaise >= need).sort((a, b) => a.pricePaise - b.pricePaise).slice(0, 3); };
let quoted = ''; // the cart the last prices belong to
let quote: Quote | null = null, reg: Savings['swiggy'] | null = null, regular: number | null = null, cartSeq = 0;
export let group: Group | null = null;
const loadGroup = async () => { group = cart.code ? await api<Group>(`/share-links/${cart.code}`).catch(() => null) : null; };
route('cart', async () => {
  const ls = cartLines(), l = cart.lane, i = lanes[l];
  if (!ls.length || !i.run) { paint(`<div class="scr">${top('Cart', '')}<div class="body empty"><b>Nothing here yet</b><small>Inside college or outside, it starts in one place.</small><button class="go" data-go="hub">Order ahead</button></div></div>`); return; }
  const mine = ++cartSeq;
  if (l === 'L1' && !i.run.slots?.some((s) => s.at === cart.slot && s.left > 0)) { cart.slot = i.run.slots?.find((s) => s.left > 0)?.at ?? null; saveCart(); }
  // The same things right now on Swiggy: dishes from Food, packets from Instamart. Two orders, two riders.
  const food = ls.filter((x) => x.m.kitchenType !== 'instamart'), packs = ls.filter((x) => x.m.kitchenType === 'instamart'), skip = () => Promise.reject(new Error(''));
  const asked = JSON.stringify([cart.runId, cart.lines, cart.code, cart.slot]), short = shortBy();
  if (quoted.slice(0, 40) !== asked.slice(0, 40)) { quote = null; reg = null; regular = null; } // another run: its prices mean nothing here
  draw(quoted !== asked || !quote);
  const [q, s, im] = await Promise.allSettled([
    short ? Promise.reject(new Error('')) : onRun(l, () => api<Quote>('/orders/quote', 'POST', orderBody())),
    // Below the smallest order there is no Huddle price to compare with.
    l === 'L2' && food.reduce((a, x) => a + x.q * x.m.pricePaise, 0) >= MIN_BASKET ? api<Savings>('/me/swiggy/savings', 'POST', { runId: cart.runId, addressId: ADDRESS, items: food.map((x) => ({ menuItemId: x.m.id, quantity: x.q })) }) : skip(),
    l === 'L2' && packs.length ? instamartNow(packs.map((x) => ({ name: x.m.name, quantity: x.q }))) : skip(),
    loadGroup(),
    l === 'L2' ? compared : null,
  ]);
  if (page !== 'cart') { paying = false; return; }
  if (mine !== cartSeq) return;
  quote = q.status === 'fulfilled' ? q.value : null;
  const foodNow = s.status === 'fulfilled' && s.value.comparable && food.every((x) => onSwiggy(x.m.id)) ? s.value.swiggy : null, packsNow = im.status === 'fulfilled' ? im.value : null;
  regular = l !== 'L2' || (food.length && !foodNow) || (packs.length && !packsNow) ? null : (foodNow?.toPayPaise ?? 0) + (packsNow ?? 0);
  reg = packs.length ? null : foodNow; // one tap can switch to a single Swiggy order, not to two
  if (!reg && cart.now) { cart.now = false; saveCart(); }
  quoted = q.status === 'fulfilled' ? asked : '';
  arch.flow(['app-api', ...(regular ? ['api-sw'] : [])], 'Cart', regular ? `${NAME} prices the run; Swiggy MCP prices the same cart right now` : `${NAME} prices the order`);
  draw(false, q.status === 'rejected' ? (q.reason as Error).message : '');
  // Pay was tapped while the prices were on their way: carry on from there.
  if (paying) { paying = false; if (quote) payCart(); }
  /** `wait`: what was tapped shows at once; its prices follow, and paying waits for them. */
  function draw(wait: boolean, wrong = '') {
  const slots = i.run!.slots;
  const now = !!(cart.now && reg), pay = now ? reg!.toPayPaise : quote?.totalPaise ?? 0, others = group ? group.members.filter((m) => m.paid).length : 0, gap = now ? 0 : short;
  const b = (t: string, v: string, sub = '', c = '') => `<div class="bl ${c}"><span>${t}${sub ? `<small>${sub}</small>` : ''}</span><span>${v}</span></div>`;
  const grp = l !== 'L2' || now ? '' : group
    ? `<button class="grp on" data-go="group"><span class="faces">${group.members.slice(0, 4).map((m) => `<i>${esc((m.name ?? '?')[0])}</i>`).join('') || '<i>+</i>'}</span><span class="grow"><b>${others} friend${others === 1 ? '' : 's'} in</b><small>${group.ownBike ? `Your own bike, ${at(group.run.readyAt)}` : others >= group.hostFreeAt - 1 ? 'Your fee is ₹0' : `${group.hostFreeAt - 1 - others} more and your fee is ₹0`}</small></span><i>›</i></button>`
    : '<button class="grp" data-go="group"><span class="faces"><i>+</i></span><span class="grow"><b>Order with friends</b><small>Share the hostel bike, or take one of your own</small></span><i>›</i></button>';
  paint(`
    <div class="scr cart">${top((food[0] ?? ls[0]).m.kitchenName, now ? 'Delivered now' : WAY[l].verb, l)}
      <div class="body">
        ${l === 'L2' && reg && quote ? `<div class="when" role="radiogroup" aria-label="When"><button role="radio" aria-checked="${!now}" class="${now ? '' : 'on'}" data-act="when" data-now="0"><small>Order ahead</small><b>${readyTime(l)}</b><span>with your hostel</span><em>${rupees(quote.foodPaise + quote.feePaise)}</em></button>
          <button role="radio" aria-checked="${now}" class="now ${now ? 'on' : ''}" data-act="when" data-now="1"><small>Order now</small><b>30–40 min</b><span>rider just for you</span><em>${rupees(reg.toPayPaise)}</em></button></div>` : ''}
        ${l === 'L1' && slots ? `<h4 class="bh">Ready in</h4><div class="slots">${slots.map((x) => `<button class="${cart.slot === x.at ? 'on' : ''}" data-act="slot" data-at="${x.at}" ${x.left ? '' : 'disabled'}><b>${inMin(l, x.at)} min</b><small>${x.left ? at(x.at) : 'Full'}</small></button>`).join('')}</div>` : ''}
        ${l === 'L3' ? `${how('L3', '', '', '')}` : ''}
        <div class="box">${ls.map((x) => `<div class="cl" data-k="${x.m.id}">${x.m.kitchenType === 'instamart' ? `<img class="cl-i" src="${pic(x.m.name)}" alt=""/>` : veg(x.m)}<span class="grow">${esc(x.m.name)}</span>${step(x.m.id, x.q, true)}<span class="amt">${rupees(x.q * (now ? onSwiggy(x.m.id)!.pricePaise : x.m.pricePaise))}</span></div>`).join('')}<button class="more" data-go="${cart.kitchenId ? `menu/${l}/${cart.kitchenId}` : `lane/${l}`}">+ Add more</button></div>
        ${packs.length && regular && quote ? `<div class="nowcmp">${I.bike}<span class="grow"><b>Ordered now: ${rupees(regular)}</b><small>${food.length ? 'Two Swiggy orders, two riders' : 'On Instamart, with its own rider'}</small></span></div>` : ''}
        ${gap ? `<h4 class="bh">Add ${rupees(gap)} more to ride with your hostel</h4><div class="pgrid top">${toppers().map((m) => `<div class="pc" data-k="${m.id}"><span class="pc-i"><img src="${pic(m.name, m.category)}" alt=""/><button class="plus" data-act="inc" data-id="${m.id}" aria-label="Add ${esc(m.name)}">+</button></span><b>${rupees(m.pricePaise)}</b><span>${esc(m.name)}</span></div>`).join('')}</div>` : ''}
        ${l === 'L2' && !gap && !now && goesWith().length ? `<h4 class="bh">${food.length ? 'Add a drink. Same order' : 'Add food. Same order'}</h4><div class="pgrid top">${goesWith().map((m) => `<div class="pc" data-k="${m.id}"><span class="pc-i"><img src="${pic(m.name, m.category)}" alt=""/><button class="plus" data-act="inc" data-id="${m.id}" aria-label="Add ${esc(m.name)}">+</button></span><b>${rupees(m.pricePaise)}</b><span>${esc(m.name)}</span></div>`).join('')}</div>` : ''}
        ${grp}
        <h4 class="bh">Bill</h4>
        <div class="box bill ${wait ? 'wait' : ''}">${now ? b('Food', rupees(reg!.itemTotalPaise)) + b('Delivery', rupees(reg!.deliveryPaise), 'a rider just for this order') + b('GST and charges', rupees(reg!.taxesAndChargesPaise)) + b('To pay', rupees(reg!.toPayPaise), '', 'tot')
    : quote ? b('Food', rupees(quote.foodPaise)) + b(`${NAME} fee`, rupees(quote.feePaise), l === 'L2' ? (quote.feePaise ? 'one bike, shared by your hostel' : 'five friends in: you ride free') : l === 'L1' ? 'no rider, no queue' : 'you walk in, so nobody rides', 'hdl') + (quote.creditUsedPaise ? b('Your credit', `−${rupees(quote.creditUsedPaise)}`, '', 'ok') : '') + b('To pay', rupees(quote.totalPaise), '', 'tot')
      : gap ? b('Food', rupees(ls.reduce((a, x) => a + x.q * x.m.pricePaise, 0))) + b('Smallest order', rupees(MIN_BASKET)) : wait ? boneBill : `<p class="note err">${esc(wrong || 'Could not price this cart.')}</p>`}</div>
      </div>
      <div class="paybar"><span class="pu"><small>PAY USING</small><b>UPI · student@okbank</b></span>${gap ? `<button class="go second" data-go="lane/L2">Add ${rupees(gap)} more</button>` : `<button class="go ${paying ? 'busy' : ''}" data-act="${now ? 'pay-now' : 'pay'}" ${wait || now || quote ? '' : 'disabled'}>${pay ? `Pay ${rupees(pay)}` : quote ? 'Pay ₹0' : 'Pay'}</button>`}</div>
    </div>`);
  }
});
act('when', (el) => { cart.now = el.dataset.now === '1'; saveCart(); if (cart.now) seen('now'); render(); });
act('slot', (el) => { cart.slot = el.dataset.at!; saveCart(); seen('slots'); render(); });
/** Pay was tapped before the price was in. */
let paying = false;
act('pay', (el) => { if (quote && quoted === JSON.stringify([cart.runId, cart.lines, cart.code, cart.slot])) payCart(); else { paying = true; el.classList.add('busy'); } });
act('pay-now', () => {
  const ls = cartLines(), first = onSwiggy(ls[0].m.id)!;
  void payRegular(() => fillSwiggyCart(first.restaurantId, first.restaurantName, ls.map((x) => ({ menuItemId: onSwiggy(x.m.id)!.itemId, quantity: x.q }))), clearCart);
});
/** Others in the hostel order too. Eight bags fill one bike, so the demo's crowd stops there. */
const FILL: Record<Lane, number> = { L2: 8, L1: 4, L3: 3 };
const fillRun = (l: Lane, runId: string, kitchenId: string) => api(`${DEMO}/join`, 'POST', { runId, kitchenId, fillTo: FILL[l] }).catch(() => undefined);
const joinRun = (runId: string, kitchenId: string, count: number, code?: string, spendPaise?: number) => api<{ joined: { name: string; dish: string }[] }>(`${DEMO}/join`, 'POST', { runId, kitchenId, count, ...(code ? { code } : {}), ...(spendPaise ? { spendPaise: Math.max(4000, spendPaise) } : {}) });
export function follow(l: Lane, id: string) { S.orders[l] = id; S.lane = l; if (lanes[l].tt) S.times[l] = lanes[l].tt!; delete live[l]; save(); }
const payCart = () => payFor(cart.lane, quote!, orderBody, cart.kitchenId!, regular, () => { clearCart(); group = null; });
/** Payment, then the order is followed. `body` is read when Pay is pressed, so it is for the run that is open then. */
function payFor(l: Lane, q: Quote, body: () => object, kitchenId: string, was: number | null, done: () => void, bag = '') {
  void checkout(l === 'L2' ? `${desk()}, ${readyTime(l)}` : l === 'L1' ? `Inside college, ready in ${when(l)}` : WAY[l].verb, q.totalPaise, async () => {
    const { order, payment } = await onRun(l, () => api<{ order: { id: string }; payment: Payment }>('/orders', 'POST', body()));
    const runId = lanes[l].run!.id, own = lanes[l].run!.kind === 'group' && cart.code;
    arch.flow(['app-api'], 'Order', `${NAME} holds a place on the run and hands Swiggy a checkout id`);
    return { payment, after: () => {
      S.paid[l] = { totalPaise: q.totalPaise, feePaise: q.feePaise, onDemandFeePaise: q.onDemandFeePaise, regularPaise: was };
      follow(l, order.id); seen(l); done(); prices.clear();
      // Their own bike carries only them. The menu goes back to the hostel's batches for the next order.
      S.own = own ? { code: own, order: order.id } : null; save();
      if (own) void loadLane('L2', null); else void fillRun(l, runId, kitchenId);
      changed(); go(`track/${order.id}`, true);
    } };
  }, l === 'L2' ? `Your bag is on the ${readyTime(l)} bike.` : l === 'L1' ? 'Your bag will be on the shelf.' : 'Tell us when you leave.', bag);
}
/** Places a real order in one go, so any part of the plan can be shown without walking to it first. */
export async function quickOrder(l: Lane) {
  await loadLane(l, null);
  if (sidesOnly(l)) { S.night = 0; await loadLane(l, null); } // a dinner night
  const first = lead(l), m = first && (l !== 'L2' || first.pricePaise >= 4000) ? first : [...dishes(l), ...extras(l)].find((x) => x.pricePaise >= 4000); if (!m) throw new Error('This way to order is switched off right now.');
  clearCart(); add(m.id, 1, l); cart.credit = false;
  const body = orderBody();
  const q = await api<Quote>('/orders/quote', 'POST', body);
  const { order, payment } = await api<{ order: { id: string }; payment: Payment }>('/orders', 'POST', body);
  await api(`/payments/mock/${encodeURIComponent(payment.checkout.checkoutId ?? payment.providerOrderId)}/succeed`, 'POST', {});
  await fillRun(l, lanes[l].run!.id, m.kitchenId);
  S.paid[l] = { totalPaise: q.totalPaise, feePaise: q.feePaise, onDemandFeePaise: q.onDemandFeePaise, regularPaise: null };
  clearCart(); follow(l, order.id); seen(l);
  return order.id;
}

// ---------- order with friends ----------
export let joining = false;
act('invite', async (el) => {
  if (el.classList.contains('busy')) return; el.classList.add('busy');
  const ownBike = el.dataset.own === '1';
  try {
    const r = await onRun('L2', () => api<{ code: string; runId: string }>('/share-links', 'POST', { runId: cart.runId, kitchenId: cart.kitchenId, handoverPointId: pointFor('L2')!.id, ownBike }));
    if (ownBike) { await loadLane('L2', r.runId); seen('own'); }
    cart.code = r.code; saveCart(); await loadGroup(); render();
  } catch (e) { toast((e as Error).message); el.classList.remove('busy'); }
});
/** Back on the hostel's bike, with everyone who already paid. */
act('merge', async () => {
  const code = cart.code ?? S.own?.code; if (!code) return;
  try {
    const r = await api<{ runId: string; readyAt: string }>(`/share-links/${code}/merge`, 'POST');
    await loadLane('L2', r.runId); if (cartCount()) { cart.code = code; saveCart(); } await loadGroup();
    toast(`You are all on the ${at(r.readyAt)} bike now`);
  } catch (e) { toast((e as Error).message); }
  if (S.own) { S.own = null; save(); }
  if (page === 'group') render(); else { changed(); await refreshTrack?.(); }
});
act('send-own', async () => {
  if (!S.own) return;
  try { const r = await api<{ bags: number }>(`/share-links/${S.own.code}/send`, 'POST'); toast(`Sent. ${r.bags} bags, one bike, only yours`); S.own = null; save(); } catch (e) { toast((e as Error).message); }
  changed(); await refreshTrack?.();
});
/** Food in the host's own cart. It counts towards their bike as soon as it is paid for. */
const mineNow = () => cartLines().reduce((a, x) => a + x.q * x.m.pricePaise, 0);
const toGo = () => (group?.ownBike ? Math.max(0, group.ownBike.needsPaise - group.ownBike.paidPaise - mineNow()) : 0);
const meter = (paid: number, mine: number, needs: number) => `<div class="meter" role="img" aria-label="${rupees(paid + mine)} of ${rupees(needs)}"><i style="width:${Math.min(100, (paid / needs) * 100)}%"></i><i class="me" style="width:${Math.min(100 - Math.min(100, (paid / needs) * 100), (mine / needs) * 100)}%"></i></div>`;
const goal = () => group?.hostFreeAt ?? 5;
export const friendsLeft = () => (group?.ownBike ? Math.ceil(toGo() / 60_000) : group ? Math.max(0, goal() - 1 - group.members.filter((m) => m.paid).length) : 4);
route('group', async () => {
  if (!cartCount() || cart.lane !== 'L2') { go('cart', true); return; }
  if (!cart.code) {
    const soon = plus(lanes.L2.tt!.opens, 70);
    paint(`<div class="scr grpscr">${top('Order with friends', 'Everyone picks and pays their own', 'L2')}<div class="body gch">
      <button class="gc" data-act="invite" data-own="0"><span class="gc-i">${WAY.L2.icon}</span><span class="grow"><b>Share the hostel bike</b><small>${readyTime('L2')}, with everyone else</small><em>5 friends in, your fee is ₹0</em></span><i>›</i></button>
      <button class="gc" data-act="invite" data-own="1"><span class="gc-i own">${I.bike}</span><span class="grow"><b>A bike of our own</b><small>About ${at(soon)}, straight to you</small><em>${rupees(120_000)} of food between you</em></span><i>›</i></button>
      <p class="note c">Don't get there? You ride with the hostel. Nothing is lost.</p></div></div>`);
    return;
  }
  if (!group) { paint(spinner); await loadGroup(); }
  if (!group || page !== 'group') return;
  const paid = group.members.filter((m) => m.paid).length, left = friendsLeft(), own = group.ownBike, n = goal();
  paint(`
    <div class="scr grpscr">${top(own ? 'A bike of your own' : 'Sharing the hostel bike', `${at(group.run.readyAt)} · ${desk()}`, 'L2')}
      <div class="body">
        <div class="g-hero"><b>${left ? (own ? `${rupees(toGo())} to go` : `${left} to go`) : own ? 'The bike is yours' : 'Your fee is ₹0'}</b><small>${left ? (own ? `${rupees(own.needsPaise)} of food gets your own bike` : `At ${n} people, the host's fee is ₹0`) : own ? 'Pay for yours, then send it' : 'Five on one link. You ride free.'}</small>${own ? meter(own.paidPaise, mineNow(), own.needsPaise) : `<div class="g-dots">${Array.from({ length: n }, (_, i) => `<i class="${i <= paid ? 'on' : ''}"></i>`).join('')}</div>`}</div>
        <div class="box"><div class="cl"><span class="pav">${esc((me?.name ?? 'Y')[0])}</span><span class="grow">You</span><small>host</small></div>${group.members.map((m) => `<div class="cl"><span class="pav alt">${esc((m.name ?? '?')[0])}</span><span class="grow">${esc(m.name ?? 'A friend')}</span><small class="okc">${m.paid ? 'Paid ✓' : 'Choosing…'}</small></div>`).join('')}</div>
        ${own ? '<button class="alt wide" data-act="merge">Ride with the hostel instead</button>' : '<p class="note c">Nobody sees what anyone else paid, and nobody owes anybody.</p>'}
      </div>
      <div class="paybar">${left ? `<span class="pu"><small>GROUP LINK</small><b>${esc(group.code)}</b></span><button class="go" data-act="share" ${joining ? 'disabled' : ''}>${joining ? 'Friends joining…' : 'Send to friends'}</button>` : '<button class="go wide" data-go="cart">Back to my cart</button>'}</div>
    </div>`);
});
act('share', async () => {
  if (joining || !cart.code || !group) return;
  joining = true; render();
  try {
    while (cart.code && friendsLeft()) {
      await wait(650);
      const r = await joinRun(cart.runId!, cart.kitchenId!, 1, cart.code, group.ownBike ? Math.min(60_000, toGo()) : undefined);
      if (!r.joined.length) break;
      arch.flow(['app-api', 'pay-api'], 'Group link', `${r.joined[0].name} paid for their own ${r.joined[0].dish.toLowerCase()}`);
      await loadGroup();
      if (page === 'group') render();
    }
    seen('group'); quote = null;
  } catch (e) { toast((e as Error).message); }
  joining = false;
  if (page === 'group') render();
});

// ---------- following an order ----------
interface Tracking { phase: 'preparing' | 'assigned' | 'riding' | 'delivered'; kitchen: Pt; desk: Pt; rider: { lat: number; lng: number } | null; partner: { name: string | null; bags: number; photoUrl: string | null } | null }
export interface Order {
  id: string; bagCode: string; status: string; lane: Lane; canCancel: boolean; pickupPoint: { name: string }; kitchen: { name: string }; slot: { at: string; endsAt: string } | null;
  run: { orderBy: string; readyAt: string; windowEndAt: string }; batch: { ordersInBatch: number }; leavingAt: string | null;
  items: { name: string; quantity: number }[]; receipt: { totalPaise: number; feePaise: number; creditsEarned: { amountPaise: number; reason: string }[] }; tracking: Tracking | null; pendingPayment: Payment | null;
}
const bagsWith = (o: Order) => o.tracking?.partner?.bags ?? o.batch.ordersInBatch;
/** Where Play stops: what just happened, in the numbers of the order it placed. */
route('end', async () => {
  const id = S.orders.L2, o = id ? await api<Order>(`/me/orders/${id}`).catch(() => null) : null; if (page !== 'end') return;
  if (!o) { go('home', true); return; }
  const n = bagsWith(o), fee = o.receipt.feePaise, was = S.paid.L2?.onDemandFeePaise ?? 2600, row = (who: string, t: string) => `<li><small>${who}</small><b>${t}</b></li>`;
  paint(`<div class="scr endscr"><div class="end-n"><b>${n}</b><span>orders</span><i></i><b>1</b><span>ride</span></div>
    <ul>${row('Student', `${rupees(fee)} delivery, not ${rupees(was)}`)}${row('Kitchen', 'One list, cooked once')}${row('Rider', 'One pickup, one drop')}${row('College', 'One bike at the gate')}</ul>
    <button class="end-go" data-go="home">Try it yourself</button></div>`);
});
export let refreshTrack: (() => Promise<void>) | null = null;
/** When the world moves next, so the rider rides smoothly between Swiggy's location events. */
export const ride = { nextAt: 0 };
/** What the student is waiting for, and a way past the wait. A prototype has no kitchen to wait for. */
function waiting(l: Lane, o: Order, ready: boolean): [string, string] | null {
  const t = S.times[l]; if (!t || o.status === 'at_handover' && ready) return null;
  if (o.status === 'open') return l === 'L3' ? null : [`Kitchen starts at ${at(t.lock)}`, 'Skip the wait'];
  if (o.status === 'locked') return l === 'L3' ? ['Cooking while you travel', "I'm there"] : [l === 'L2' ? `Sealed by ${at(t.sealed)}` : `On the shelf by ${at(o.slot?.at ?? t.ready)}`, 'Skip the wait'];
  if (o.status === 'packed') return ['Waiting for the bike', 'Skip the wait'];
  if (o.status === 'in_transit') return [`At your desk by ${at(t.desk)}`, 'Skip the wait'];
  return null;
}
act('ff', (el) => { (el as HTMLButtonElement).disabled = true; skip(el.dataset.lane as Lane); });
const bags = (n: number) => `<div class="bags">${Array.from({ length: Math.min(8, Math.max(1, n)) }, (_, i) => `<i class="${i ? '' : 'me'}" style="animation-delay:${i * 70}ms"></i>`).join('')}</div>`;
function heroFor(o: Order, there: boolean) {
  const n = o.batch.ordersInBatch, l = o.lane;
  if (o.status === 'collected') return `<span class="tick">✓</span><b>Collected</b>`;
  if (ENDED.includes(o.status)) return `<span class="tick bad">✕</span><b>${esc(statusLine(o.status, l, false))}</b>`;
  if (l === 'L3' && o.leavingAt && !there) return `<div class="walk"><i>${WAY.L2.icon}</i><span></span><i>${WAY.L3.icon}</i></div><b>You travel. They cook.</b>`;
  if (l === 'L3') return `<span class="way-ic xl">${WAY.L3.icon}</span><b>${there ? 'On the counter' : 'Nothing is cooked until you leave'}</b>`;
  return `${bags(n)}<b>${l === 'L2' ? `${n > 1 ? `${n} bags` : 'Everyone\'s bags'}, one bike` : there ? 'On the express shelf' : `${n} bag${n > 1 ? 's' : ''} for the shelf`}</b>`;
}
route('track', (id) => {
  let alive = true, opened = false, last = '', hero = '', geo: ReturnType<typeof buildMap> | null = null, phase = '', f = 0, cur = 0, t0 = performance.now();
  paint(`<div class="scr trk"><div class="map-wrap"><div id="mapc" class="mapc"></div><button class="fab" data-go="home" aria-label="Home">${I.back}</button></div><div class="body sheet-b" id="sheetb"><span class="grab"></span><i class="sk h"></i><i class="sk w60"></i><i class="sk"></i></div></div>`);
  const frame = () => {
    const n = performance.now(), dt = Math.min(64, n - t0); t0 = n;
    if (!geo) return;
    let to = phase === 'delivered' ? 1 : phase === 'riding' ? f : 0;
    if (phase === 'riding' && cur >= f - 0.002 && ride.nextAt > Date.now()) { const next = f < 0.39 ? 0.4 : f < 0.77 ? 0.78 : 1; cur += (next - cur) * Math.min(1, dt / Math.max(250, ride.nextAt - Date.now())); to = cur; }
    cur += (to - cur) * Math.min(1, dt / 420);
    geo.place(cur, phase !== 'preparing');
  };
  const stop = everyFrame(frame);
  const load = async () => {
    let o: Order;
    try { o = await api<Order>(`/me/orders/${id}`); } catch { if (alive) go('home', true); return; }
    if (!alive) return;
    const l = o.lane, t = o.tracking;
    const own = o.status === 'open' && S.own?.order === id ? await api<Group>(`/share-links/${S.own.code}`).catch(() => null) : null, mates = own ? Math.max(1, own.members.filter((m) => m.paid).length) : 0;
    if (!alive) return;
    // A live order opened from the list is the one being followed from here on. Only on opening it: a newer order placed meanwhile stays the one followed.
    if (!opened && S.orders[l] !== id && !ENDED.includes(o.status)) { follow(l, id); delete S.paid[l]; changed(); }
    opened = true;
    const mine = S.orders[l] === id, ready = !!live[l]?.readySent && mine, there = o.status === 'at_handover', done = ENDED.includes(o.status);
    const moving = l === 'L2' && !!t && ['packed', 'in_transit', 'at_handover', 'collected'].includes(o.status);
    const key = moving ? 'map' : `${o.status}${o.batch.ordersInBatch}${ready}${o.leavingAt}`;
    if (key !== hero) {
      hero = key; const box = $('#mapc');
      if (moving) { geo = buildMap(t!); box.innerHTML = geo.svg; cur = t!.phase === 'delivered' ? 1 : t!.rider ? geo.frac(t!.rider) : 0; } else { geo = null; box.innerHTML = `<div class="hero ${there || o.status === 'collected' ? 'good' : ''}">${heroFor(o, there)}</div>`; }
    }
    if (t) { phase = t.phase; f = t.rider && geo ? geo.frac(t.rider) : phase === 'delivered' ? 1 : 0; }
    const who = t?.partner?.name ?? 'Your Swiggy partner', when = at(o.slot?.at ?? o.run.readyAt);
    const head: Record<string, string> = { pending_payment: 'Pay to keep your place', open: "You're in", locked: l === 'L3' ? (o.leavingAt ? 'They know you left' : 'Ready when you are') : 'Being cooked', packed: 'Packed and sealed', in_transit: `${who} is on the way`, at_handover: ready ? 'Ready. Come and get it.' : l === 'L2' ? `${who} dropped your bag` : 'Your bag is out', collected: 'Enjoy your meal', refunded: 'Cancelled', expired: 'Not paid in time', last_bite: 'Went to Last-Bite' };
    const sub = o.status === 'refunded' ? 'Your money is on its way back' : l === 'L3' ? `${o.kitchen.name}${done ? '' : o.leavingAt ? ' · hot within 5 minutes of you arriving' : ' · come whenever you like'}` : done ? `${o.kitchen.name} · ${o.pickupPoint.name}` : `${when} · ${o.pickupPoint.name}`;
    const steps = l === 'L2' ? ['open', 'locked', 'packed', 'in_transit', 'at_handover', 'collected'] : ['open', 'locked', 'at_handover', 'collected'];
    const names = l === 'L2' ? ['Placed', 'Cooking', 'Sealed', 'Riding', 'At desk', 'Yours'] : ['Placed', l === 'L3' ? 'You left' : 'Cooking', 'Ready', 'Yours'];
    const w = done || own?.ownBike ? null : waiting(l, o, ready), r = steps.indexOf(o.status), credit = o.receipt.creditsEarned.find((c) => c.reason === 'late_kitchen'), p = mine ? S.paid[l] : undefined;
    const html = `<span class="grab"></span><h2>${esc(head[o.status] ?? statusLine(o.status, l, ready))}</h2><p class="muted">${esc(sub)}</p>
      ${r >= 0 ? `<div class="prog" style="grid-template-columns:repeat(${steps.length},1fr)">${names.map((x, i) => `<span class="${i < r ? 'done' : i === r ? 'done now' : ''}"><i></i>${x}</span>`).join('')}</div>` : ''}
      ${w ? `<div class="wait-row"><span>${esc(w[0])}</span><button data-act="ff" data-lane="${l}">${w[1]} ▸▸</button></div>` : ''}
      ${own?.ownBike ? `<div class="ownb"><b>${own.ownBike.ready ? 'Your own bike is ready' : `${rupees(own.ownBike.needsPaise - own.ownBike.paidPaise)} to go`}</b><small>${mates} ${mates === 1 ? 'bag' : 'bags'}, ${rupees(own.ownBike.paidPaise)} of food</small>${meter(own.ownBike.paidPaise, 0, own.ownBike.needsPaise)}${own.ownBike.ready ? '<button class="go wide" data-act="send-own">Send our bike now</button>' : ''}<button class="alt wide" data-act="merge">Ride with the hostel instead</button></div>` : ''}
      ${credit ? `<p class="good-note">The kitchen ran late. ${rupees(credit.amountPaise)} credit is yours for next time.</p>` : ''}
      ${o.status === 'pending_payment' ? `<button class="go wide" data-act="pay-held" data-id="${o.id}">Pay ${rupees(o.receipt.totalPaise)}</button>` : ''}
      ${l === 'L3' && ['open', 'locked'].includes(o.status) && !o.leavingAt ? `<button class="go wide" data-act="leave" data-mode="walk" data-id="${o.id}">I'm leaving, on foot</button><button class="go wide second" data-act="leave" data-mode="bike" data-id="${o.id}">I'm leaving, by bike</button>` : ''}
      ${there && ready ? `<button class="go wide scan" data-act="scan" data-lane="${l}" data-id="${o.id}" data-code="${esc(o.bagCode)}">Scan my bag <small>${esc(o.bagCode)}</small></button>` : ''}
      ${o.status === 'collected' && l === 'L2' && bagsWith(o) > 1 ? `<div class="one"><b>${bagsWith(o)} orders, 1 ride</b><small>Ordered one by one, that is ${bagsWith(o)} rides</small></div>` : ''}
      ${o.status === 'collected' && p ? `<div class="receipt"><span><small>You paid</small><b>${rupees(p.totalPaise)}</b></span><span><small>${NAME} fee</small><b>${rupees(p.feePaise)}</b></span>${p.regularPaise ? `<span><small>If ordered now</small><b class="was">${rupees(p.regularPaise)}</b></span>` : `<span><small>Delivery saved</small><b class="okc">${rupees(Math.max(0, p.onDemandFeePaise - p.feePaise))}</b></span>`}</div>` : ''}
      ${o.status === 'collected' && mine && l === 'L2' && S.bite ? biteCard() : ''}
      ${t?.partner?.name && moving && !done ? `<div class="partner"><span class="pav">${esc(t.partner.name[0])}</span><span class="grow"><b>${esc(t.partner.name)}</b><small>Swiggy partner, with ${t.partner.bags} bags for your hostel</small></span>${t.partner.photoUrl ? `<a href="${esc(t.partner.photoUrl)}" target="_blank" rel="noreferrer">Drop photo</a>` : ''}</div>` : ''}
      <div class="box sum"><b>${o.items.map((x) => `${esc(x.name)}${x.quantity > 1 ? ` × ${x.quantity}` : ''}`).join(', ')}</b><span>${esc(o.kitchen.name)} · ${rupees(o.receipt.totalPaise)} · bag ${esc(o.bagCode)}</span></div>
      ${!done && o.status !== 'pending_payment' ? `<button class="alt wide" data-act="friend" data-id="${o.id}">Can't come? Send a friend</button>` : ''}
      ${o.canCancel ? `<button class="stop wide" data-act="cancel" data-id="${o.id}">Cancel order</button><p class="note c">Free until ${at(o.run.orderBy)}. Full refund.</p>` : ''}
      ${done ? '<button class="alt wide" data-go="home">Back to Swiggy</button>' : ''}`;
    if (html !== last) { const sb = $('#sheetb'); if (sb) { patchInner(sb, html); last = html; repainted(); } }
  };
  refreshTrack = load; void load();
  const timer = setInterval(load, 2000);
  onLeave(() => { alive = false; clearInterval(timer); stop(); refreshTrack = null; });
});
let repainted: () => void = () => undefined;
let changed: () => void = () => undefined;
/** Something outside these screens (the assistant) changed an order. */
export const orderChanged = () => changed();
/** The story listens: when the tracking sheet redraws, and when the student changed an order. */
let skip: (l: Lane) => void = () => undefined;
export const listen = (h: { repainted: () => void; changed: () => void; skip: (l: Lane) => void }) => { repainted = h.repainted; changed = h.changed; skip = h.skip; };

act('pay-held', async (el) => {
  const o = await api<Order>(`/me/orders/${el.dataset.id}`);
  if (o.pendingPayment) payHeld(o); else void refreshTrack?.();
});
/** Pays for an order that is already placed (by the assistant, over MCP) and waiting. */
export const payHeld = (o: Order) => void checkout(WAY[o.lane].verb, o.receipt.totalPaise, async () => ({ payment: o.pendingPayment, after: () => {
  const l = o.lane, item = dishes(l).find((m) => m.name === o.items[0].name);
  follow(l, o.id); seen(l);
  if (item) void fillRun(l, lanes[l].run!.id, item.kitchenId);
  changed(); go(`track/${o.id}`);
} }), 'You are on the run.');
act('leave', async (el) => {
  try {
    await api(`/me/orders/${el.dataset.id}/leaving-now`, 'POST', { travelMode: el.dataset.mode });
    seen('leave'); arch.flow(['app-api', 'api-k'], 'Leaving now', 'The restaurant is told when to finish the food');
    toast(`About ${el.dataset.mode === 'bike' ? 7 : 15} minutes. The kitchen knows.`);
  } catch (e) { toast((e as Error).message); }
  changed(); await refreshTrack?.();
});
/** Asks before anything that cannot be undone. */
function confirmStop(title: string, text: string, yes: string, no = 'Keep it', fine = false) {
  return new Promise<boolean>((res) => {
    const s = document.createElement('div'); s.className = 'sheet';
    s.innerHTML = `<div class="sheet-c"><h3>${esc(title)}</h3><p class="muted">${esc(text)}</p><button class="${fine ? 'go' : 'stop solid'} yes wide">${esc(yes)}</button><button class="alt no wide">${esc(no)}</button></div>`;
    screen.appendChild(s);
    const end = (v: boolean) => { dismiss(s); res(v); };
    s.querySelector<HTMLElement>('.yes')!.onclick = () => end(true);
    s.querySelector<HTMLElement>('.no')!.onclick = () => end(false);
    s.onclick = (e) => { if (e.target === s) end(false); };
  });
}
act('cancel', async (el) => {
  if (!(await confirmStop('Cancel this order?', 'You get a full refund, and your place goes to someone else.', 'Yes, cancel it'))) return;
  try { await api(`/me/orders/${el.dataset.id}/cancel`, 'POST'); seen('cancel'); arch.flow(['app-api', 'pay-api'], 'Cancel', 'Before the last-order time: full refund, place released'); toast('Cancelled. Refunded in full.'); } catch (e) { toast((e as Error).message); }
  changed(); await refreshTrack?.();
});
act('friend', async (el) => {
  const id = el.dataset.id!;
  try {
    const { delegateCode } = await api<{ delegateCode: string }>(`/me/orders/${id}/delegate`, 'POST');
    seen('friend');
    const ready = LANES.some((l) => S.orders[l] === id && live[l]?.readySent);
    const s = document.createElement('div'); s.className = 'sheet';
    s.innerHTML = `<div class="sheet-c"><h3>Give your friend this code</h3><p class="big-code">${delegateCode}</p><p class="muted">Works once, for this bag only.${ready ? '' : ' They can use it when the bag is ready.'}</p>${ready ? '<button class="go wide">My friend is there now</button>' : ''}<button class="alt wide">Close</button></div>`;
    screen.appendChild(s);
    s.querySelector<HTMLElement>('.alt')!.onclick = () => dismiss(s);
    s.querySelector<HTMLElement>('.go')?.addEventListener('click', async () => {
      try { const r = await api<{ name: string }>(`${DEMO}/orders/${id}/friend-collects`, 'POST', { code: delegateCode }); toast(`${r.name} collected your bag`); } catch (e) { toast((e as Error).message); }
      dismiss(s); changed(); await refreshTrack?.();
    });
  } catch (e) { toast((e as Error).message); }
});
/** Scanning the QR on the sealed bag: the only moment of handover. */
act('scan', async (el) => {
  const { code, lane, id } = el.dataset as { code: string; lane: Lane; id: string };
  if (screen.querySelector('.scanner')) return;
  const ov = document.createElement('div');
  ov.className = 'scanner';
  ov.innerHTML = `<div class="sc-frame"><div class="sc-bag"><span class="qr"></span><b>${esc(code)}</b><small>sealed</small></div><i class="sc-line"></i></div><p>Point at the QR on your bag</p>`;
  screen.appendChild(ov);
  await wait(900);
  try {
    await api('/collect', 'POST', { bagCode: code });
    arch.flow(['desk-api', 'app-api'], 'Collected', `Bag ${code} scanned and handed over: the record closes`);
    ov.querySelector('p')!.textContent = "It's yours ✓"; ov.classList.add('ok');
    // Half an hour later: the rest of the hostel has collected, and one bag has not been.
    if (lane === 'L2') { const r = await api<{ lastBite: number }>(`${DEMO}/orders/${id}/close-run`, 'POST').catch(() => null); if (r?.lastBite) { await loadBites(); S.bite = bites[0]?.id ?? null; save(); } }
    await wait(550);
  } catch (e) { toast((e as Error).message); }
  dismiss(ov);
  void loadTaste().catch(() => undefined);
  changed(); await refreshTrack?.();
});

// ---------- search, orders, account ----------
let searchQ = '', redrawSearch: () => void = () => undefined;
route('search', () => {
  const hints = `<h3 class="sec">Popular near the hostel</h3><div class="hints">${['Biryani', 'Noodles', 'Dosa', 'Parotta', 'Sandwich', 'Roll', 'Samosa', 'Iced coffee'].map((h) => `<button data-act="hint" data-q="${h}">${h}</button>`).join('')}</div>`;
  paint(`<div class="scr search"><div class="topbar srch-top"><button data-back aria-label="Back">${I.back}</button><form class="sform" id="sform"><input id="sq" aria-label="Search" placeholder="Search for dishes and restaurants" value="${esc(searchQ)}" autocomplete="off"/></form></div><div class="body" id="sres">${hints}</div><div id="sbar">${cartBar()}</div></div>`);
  const inp = $<HTMLInputElement>('#sq'); let t = 0; inp.focus();
  const run = async (q: string) => {
    searchQ = q; const box = $('#sres'); if (!box) return;
    if (q.length < 2) { box.innerHTML = hints; return; }
    const ql = q.toLowerCase();
    const all = LANES.flatMap((l) => [...dishes(l), ...extras(l)].filter((m) => `${m.name} ${m.kitchenName}`.toLowerCase().includes(ql)).map((m) => ({ m, l })));
    const mine = all.filter((x, i) => all.findIndex((y) => y.m.id === x.m.id) === i); // the same dish, brought to the hostel, is the one shown
    const spots = LANES.flatMap((l) => [...new Map(dishes(l).map((m) => [m.kitchenId, m])).values()].map((m) => ({ m, l }))).filter(({ m }) => m.kitchenName.toLowerCase().includes(ql)).filter((x, i, a) => a.findIndex((y) => y.m.kitchenId === x.m.kitchenId) === i);
    const draw = (sw: string) => { redrawSearch = () => { draw(sw); const s = $('#sbar'); if (s) s.innerHTML = cartBar(); }; box.innerHTML = `${spots.map(({ m, l }) => `<button class="sr-row" data-go="menu/${l}/${m.kitchenId}"><img src="${pic(m.name, m.category)}" alt=""/><span><b>${esc(m.kitchenName)}</b><small>${badge(m.kitchenId)} ${esc(whereIs(m.kitchenId))}</small></span><em>Menu ›</em></button>`).join('')}${mine.length ? `<h3 class="sec hd-sec">${MARK}Order ahead</h3>${mine.map(({ m, l }) => `<div class="sr-row hd"><img src="${pic(m.name, m.category)}" alt=""/><span><b>${esc(m.name)}</b><small>${esc(m.kitchenName)}</small><small>${badge(m.kitchenId)} ${l === 'L2' ? `Hostel ${readyTime(l)}` : l === 'L1' ? `Ready ${readyTime(l)}` : 'Eat there'}</small></span><span class="sr-a"><em>${rupees(m.pricePaise)}</em>${step(m.id, cart.lane === l ? cart.lines[m.id] ?? 0 : 0, true, l)}</span></div>`).join('')}` : ''}<h3 class="sec">Order now</h3>${sw}`; };
    draw('<div class="center"><span class="spin"></span></div>');
    try {
      const [{ dishes: sw }, im] = await Promise.all([api<{ dishes: { name: string; pricePaise: number; restaurant: { id: string; name: string } }[] }>(`/me/swiggy/dishes?addressId=${ADDRESS}&q=${encodeURIComponent(q)}`), searchProducts(q)]);
      if (searchQ !== q || page !== 'search') return;
      arch.flow(['app-api', 'api-sw'], 'Swiggy MCP · search', `Swiggy's dish search for "${q}"`);
      draw(im.map((p) => `<button class="sr-row" data-go="im"><img src="${pic(p.name)}" alt=""/><span><b>${esc(p.name)}</b><small>Instamart${p.pack ? ` · ${esc(p.pack)}` : ''}</small></span><em>${rupees(p.pricePaise)}</em></button>`).join('') + sw.slice(0, 8).map((d) => `<button class="sr-row" data-go="sr/${d.restaurant.id}"><img src="${pic(d.name)}" alt=""/><span><b>${esc(d.name)}</b><small>${esc(clean(d.restaurant.name))}</small></span><em>${rupees(d.pricePaise)}</em></button>`).join('') || (im.length ? '' : '<p class="muted small">Nothing for that right now.</p>'));
    } catch (e) { if (page === 'search') draw(`<p class="note err">${esc((e as Error).message)}</p>`); }
  };
  inp.oninput = () => { clearTimeout(t); t = window.setTimeout(() => void run(inp.value.trim()), 350); };
  $<HTMLFormElement>('#sform').onsubmit = (e) => { e.preventDefault(); clearTimeout(t); void run(inp.value.trim()); };
  act('hint', (el) => { inp.value = el.dataset.q!; void run(inp.value); });
  if (searchQ) void run(searchQ);
});
let lastOrders = ''; // shown while the newest list is on its way
route('orders', async () => {
  paint(`<div class="scr ords"><div class="body">${lastOrders || `<h1 class="pg-h">Orders</h1>${boneRows(5)}`}</div>${tabbar('orders')}</div>`);
  const [h, s, im] = await Promise.allSettled([
    api<{ id: string; status: string; lane: Lane; kitchen: string; totalPaise: number; readyAt: string }[]>('/me/orders'),
    api<{ orders: { orderId: string; restaurantName: string; items: { name: string }[]; toPayPaise: number; statusMessage: string }[] }>('/me/swiggy/orders'),
    api<{ orders: { orderId: string; items: { name: string }[]; toPayPaise: number; statusMessage: string }[] }>('/me/swiggy/instamart/orders'),
  ]);
  if (page !== 'orders') return;
  const ho = h.status === 'fulfilled' ? h.value.slice(0, 8) : [], so = [...(im.status === 'fulfilled' ? im.value.orders.slice(0, 3).map((o) => ({ ...o, orderId: `im:${o.orderId}`, restaurantName: 'Instamart' })) : []), ...(s.status === 'fulfilled' ? s.value.orders.slice(0, 4) : [])];
  lastOrders = `<h1 class="pg-h">Orders</h1><h3 class="sec hd-sec">${MARK}Ordered ahead</h3>
    ${ho.map((o) => `<button class="ord hd" data-go="track/${o.id}"><span class="way-ic">${WAY[o.lane].icon}</span><span class="grow"><b>${esc(o.kitchen)}</b><small>${WAY[o.lane].verb} · ${at(o.readyAt)}</small></span><span class="r"><b>${rupees(o.totalPaise)}</b><small class="st-${o.status}">${esc(statusLine(o.status, o.lane, false))}</small></span></button>`).join('') || '<p class="muted small">Nothing yet.</p>'}
    <h3 class="sec">Ordered now</h3>${so.map((o) => `<button class="ord" data-go="strack/${o.orderId}"><span class="way-ic">${I.bike}</span><span class="grow"><b>${esc(clean(o.restaurantName))}</b><small>${esc(o.items.map((x) => x.name).join(', '))}</small></span><span class="r"><b>${rupees(o.toPayPaise)}</b><small>${esc(o.statusMessage)}</small></span></button>`).join('') || '<p class="muted small">No Swiggy orders on the way.</p>'}`;
  paint(`<div class="scr ords"><div class="body">${lastOrders}</div>${tabbar('orders')}</div>`);
});
const whoAmI = () => `<button class="me-card" data-go="profile"><span class="pav big">${esc((me?.name ?? 'S')[0])}</span><span class="grow"><b>${esc(me?.name ?? 'Student')}</b><small>${esc(me?.phone ?? '')}</small><small>${esc(desk())}</small></span><em>Edit</em></button>`;
route('profile', () => {
  // Desks this student can be sent to: the ones their hostel batch stops at.
  const mine = me?.pickupPoint?.id, desks = (lanes.L2.run?.pickupPoints ?? []).filter((d) => !d.womenOnly || d.id === mine);
  paint(`<div class="scr acct">${top('Edit profile', '')}<form class="body" id="pform">
    <label class="fld"><span>Name</span><input id="pname" maxlength="60" autocomplete="off" value="${esc(me?.name ?? '')}"/></label>
    <fieldset class="fld"><legend>Bring my food to</legend>${desks.map((d) => `<label class="opt"><input type="radio" name="desk" value="${d.id}" ${d.id === mine ? 'checked' : ''}/><span>${esc(d.name)}</span></label>`).join('')}</fieldset>
    <label class="fld"><span>Phone</span><input value="${esc(me?.phone ?? '')}" readonly aria-readonly="true"/><small>From your Swiggy account</small></label>
    <button class="go wide" id="psave">Save</button></form></div>`);
  $<HTMLFormElement>('#pform').onsubmit = async (e) => {
    e.preventDefault();
    const name = $<HTMLInputElement>('#pname').value.trim(), to = document.querySelector<HTMLInputElement>('input[name="desk"]:checked')?.value, b = $<HTMLButtonElement>('#psave');
    if (!name) { toast('Type your name'); $('#pname').focus(); return; }
    b.disabled = true;
    try { await api('/me', 'PATCH', { name, ...(to ? { defaultHandoverPointId: to } : {}) }); await loadMe(); prices.clear(); seen('profile'); toast('Saved'); back(); } catch (err) { toast((err as Error).message); b.disabled = false; }
  };
});
route('account', async () => {
  paint(`<div class="scr acct">${top('Account', '')}<div class="body">${whoAmI()}<i class="sk card"></i>${boneBill}${boneRows(2)}</div></div>`);
  const [s, c, n] = await Promise.allSettled([api<{ thisMonth: { orders: number; savedPaise: number; feesPaidPaise: number; onDemandFeesPaise: number } }>('/me/savings'), api<{ balancePaise: number }>('/me/credits'), api<{ id: string; body: string }[]>('/me/notifications')]);
  if (page !== 'account') return;
  const sv = s.status === 'fulfilled' ? s.value.thisMonth : null;
  seen('savings');
  paint(`<div class="scr acct">${top('Account', '')}<div class="body">${whoAmI()}
    ${sv ? `<div class="sav"><small>SAVED ON DELIVERY THIS MONTH</small><b>${rupees(sv.savedPaise)}</b><span>${sv.orders} orders. ${rupees(sv.feesPaidPaise)} in fees, not ${rupees(sv.onDemandFeesPaise)}.</span></div>` : ''}
    <div class="box acct-list"><div class="bl"><span>Credit to spend</span><span><b>${c.status === 'fulfilled' ? rupees(c.value.balancePaise) : '—'}</b></span></div><div class="bl"><span>Student Rewards</span><span class="okc">Verified by Swiggy ✓</span></div></div>
    <h3 class="sec">Messages</h3>${n.status === 'fulfilled' ? n.value.slice(0, 5).map((x) => `<p class="msg-l">${esc(x.body)}</p>`).join('') || '<p class="muted small">None yet.</p>' : ''}
    <button class="alt wide" data-go="ask">Ask ${NAME}</button></div></div>`);
});
