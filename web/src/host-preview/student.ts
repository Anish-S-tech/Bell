/**
 * The student's phone. Swiggy's home stays Swiggy ("Order now"); Huddle adds one thing, ordering
 * ahead, and asks one question: where will you be? Everything here comes from the API.
 */
import { kitchenImage } from '../lib/images';
import { $, api, arch, at, clean, DEMO, esc, I, MARK, NAME, rupees, screen, SPARK, toast, wait } from './core';
import { ART, how } from './art';
import { buildMap, type Pt } from './map';
import { pic } from './pack';
import { checkout, type Payment } from './pay';
import { act, back, go, onLeave, page, paint, render, route, spinner, ui } from './shell';
import {
  ADDRESS, add, cart, cartCount, cartLines, clearCart, current, day, desk, dishes, ENDED, extras, LANES, lanes, lead, live, loadLane, lockTime, me,
  type MenuItem, nonVeg, onSwiggy, orderBody, pointFor, readyTime, S, save, saveCart, seen, sidesOnly, statusLine, WAY,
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
const step = (id: string, q: number, small = false) => (q
  ? `<span class="add q ${small ? 'sm' : ''}"><button class="minus" data-act="dec" data-id="${id}" aria-label="Remove one">−</button><b>${q}</b><button data-act="inc" data-id="${id}" aria-label="Add one">+</button></span>`
  : `<button class="add" data-act="inc" data-id="${id}">ADD</button>`);
const veg = (m: MenuItem) => `<span class="${nonVeg(m.name) ? 'nv' : 'vg'}"></span>`;
/** The one live order, always one tap away. */
function liveStrip() {
  const l = current(); if (!l) return '';
  return `<button class="live" data-go="track/${S.orders[l]}"><span class="live-dot"></span><span><b>${esc(statusLine(live[l]!.status, l, live[l]!.readySent))}</b><small>${esc(WAY[l].verb)} · bag ${esc(live[l]!.bagCode)}</small></span><i>›</i></button>`;
}

// ---------- the message that starts it all ----------
route('lock', (id) => {
  const l = (id || 'L2') as Lane, t = lanes[l].tt;
  if (!t) { go('home', true); return; }
  // The real message, or (when this student has had today's one message already) the same kind of text.
  const two = (c: string) => dishes(l).filter((m) => m.category === c).slice(0, 2).map((m) => `${m.name} ${rupees(m.pricePaise)}`).join(', ');
  const text = lanes[l].trigger ?? (l === 'L3' ? `Going out? Pre-order ${lead(l)?.name ?? 'your meal'} ${rupees(lead(l)?.pricePaise ?? 0)}, walk in, eat.`
    : l === 'L1' ? `${two('snack')} at your ${readyTime(l)} break. Order by ${lockTime(l)}, skip the queue.`
      : `${two(sidesOnly(l) ? 'drink' : 'meal')} at your hostel, ${readyTime(l)}. Order by ${lockTime(l)}.`);
  paint(`<div class="scr lockscr"><div class="lk-t"><small>${esc(day(l))}</small><b>${at(t.opens).replace(/ [AP]M/, '')}</b></div>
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
  const star = extras('L2').find((m) => /energy/i.test(m.name)) ?? lead('L2');
  paint(`
    <div class="scr home"><div class="body">
      <div class="h-top">${address()}
        <button class="sbox" data-go="search"><span>Search for restaurant, item or more</span>${I.search}</button>
        <div class="tiles">
          <button class="tile" data-go="food"><b>FOOD DELIVERY</b><small>FROM RESTAURANTS</small><i>30–40 MINS</i><img src="${pic('Masala dosa')}" alt=""/></button>
          <button class="tile" data-go="im"><b>INSTAMART</b><small>THE EVERYTHING STORE</small><i>RIGHT NOW</i><img class="pk" src="${pic('Toned milk')}" alt=""/></button>
          <button class="tile hd" data-go="hub"><b>${MARK}HUDDLE</b><small>ORDER EARLY, SHARE THE DELIVERY</small>${star ? `<i>${esc(star.name.toUpperCase())} ${rupees(star.pricePaise)} · ${readyTime('L2')}</i><img class="pk" src="${pic(star.name, star.category)}" alt=""/>` : ''}</button>
        </div></div>
      <h3 class="sec">Restaurants near your hostel</h3>
      <div class="rlist">${swiggyList.slice(0, 4).map(rcard).join('') || '<p class="muted small">Loading Swiggy restaurants…</p>'}</div>
      <button class="alt wide" data-go="food">See all restaurants</button>
    </div>${liveStrip()}${tabbar('home')}</div>`);
});
route('food', () => {
  const list = swiggyList.filter((r) => (!ui.vegOnly || r.veg) && (!fast || r.etaMinutes <= 30) && (!rated || r.rating >= 4.2));
  paint(`<div class="scr home"><div class="body">${address()}
      <div class="srch"><button class="sbox" data-go="search"><span>Search for 'Biryani'</span>${I.search}</button><button class="veg ${ui.vegOnly ? 'on' : ''}" data-act="veg" aria-pressed="${ui.vegOnly}"><b>VEG</b><i></i></button></div>
      <div class="chips"><button class="chip ${fast ? 'on' : ''}" data-act="fast">Under 30 min</button><button class="chip ${rated ? 'on' : ''}" data-act="rated">Rated 4.2+</button></div>
      <h3 class="sec">${list.length} restaurants delivering now</h3>
      <div class="rlist">${list.map(rcard).join('') || `<p class="muted small">${swiggyList.length ? 'Nothing matches. Tap a filter again to clear it.' : 'Loading Swiggy restaurants…'}</p>`}</div>
    </div>${liveStrip()}${tabbar('food')}</div>`);
});
act('fast', () => { fast = !fast; render(); });
act('rated', () => { rated = !rated; render(); });
act('veg', () => { ui.vegOnly = !ui.vegOnly; toast(ui.vegOnly ? 'Showing veg only' : 'Showing everything'); render(); });

// ---------- Huddle: one page, laid out like any Swiggy restaurant, with three places to be ----------
let bites: { id: string; pricePaise: number; items: string[] }[] = [];
const PLACE: Record<Lane, string> = { L2: 'Hostel', L1: 'Canteen', L3: 'Eat out' };
const CARD: Record<Lane, [string, string]> = { L2: ['To my hostel', 'One bike brings everyone\'s food'], L1: ['At the canteen', 'Packed before your break. No queue'], L3: ['At a restaurant', 'Say when you leave. Hot when you arrive'] };
const whenShort = (l: Lane) => `${day(l) === 'Tomorrow night' ? 'Tomorrow' : day(l)} ${readyTime(l)}`;
route('hub', () => paint(`<div class="scr hub"><div class="body">
    <div class="hub-h"><b>${MARK}${NAME}</b><h1>Order early.<br/>Pay less for delivery.</h1></div>
    ${LANES.map((l) => { const on = lanes[l].enabled && lanes[l].run; return `<button class="way ${on ? '' : 'off'}" data-go="lane/${l}" aria-label="${CARD[l][0]}"><span class="way-art">${ART[l]}</span><span class="way-t"><b>${CARD[l][0]}</b><small>${on ? CARD[l][1] : 'Switched off by your college'}</small><span class="way-m">${on ? `<i>${esc(whenShort(l))}</i><em>${WAY[l].fee === '₹0' ? 'No fee' : `${WAY[l].fee} fee`}</em>` : ''}</span></span></button>`; }).join('')}
    <button class="ask-row" data-go="ask">${SPARK}<span>Not sure? Just ask</span><i>›</i></button>
  </div>${liveStrip()}${tabbar('hub')}</div>`));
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

route('lane', (id) => {
  const l = id as Lane, i = lanes[l];
  if (sidesOnly(l)) seen('plate');
  const tabs = `<div class="seg" role="tablist">${LANES.map((x) => {
    const on = lanes[x].enabled && lanes[x].run, d = ['Tonight', 'Today'].includes(day(x)) ? '' : `${esc(day(x) === 'Tomorrow night' ? 'Tmrw' : day(x) === 'Tomorrow' ? 'Tmrw' : day(x).slice(0, 3))} `;
    return `<button role="tab" aria-selected="${x === l}" class="${x === l ? 'on' : ''}" data-go="lane/${x}">${WAY[x].icon}<b>${PLACE[x]}</b><small>${on ? `${d}${readyTime(x)}` : 'Off'}</small></button>`;
  }).join('')}</div>`;
  const head = `<div class="topbar"><button data-back aria-label="Back">${I.back}</button><span class="tb-t hdt"><b>${MARK}${NAME}</b><small>${esc(desk())}, Kaveri Institute</small></span><button data-go="search" aria-label="Search">${I.search}</button></div>${tabs}`;
  if (!i?.run || !i.tt) { paint(`<div class="scr lane">${head}<div class="body"><div class="empty"><b>Switched off by your college</b><small>The other ways still work.</small></div></div>${tabbar('hub')}</div>`); return; }
  const okVeg = (m: MenuItem) => !ui.vegOnly || !nonVeg(m.name), side = sidesOnly(l);
  const list = dishes(l).filter(okVeg), packs = extras(l).filter(okVeg), ks = [...new Set(list.map((m) => m.kitchenId))];
  const q = (m: MenuItem) => (cart.lane === l ? cart.lines[m.id] ?? 0 : 0);
  const now = (m: MenuItem) => (l === 'L2' ? onSwiggy(m.id)?.pricePaise ?? 0 : 0);
  const row = (m: MenuItem) => `<div class="dish"><div class="d-l">${veg(m)}${m.featured ? `<span class="best">★ ${l === 'L2' ? "Tonight's pick" : 'Top pick'}</span>` : ''}<b>${esc(m.name)}</b><span class="d-p">${rupees(m.pricePaise)}</span>${now(m) > m.pricePaise ? `<small>${rupees(now(m))} if ordered now</small>` : ''}</div><div class="d-r"><img src="${pic(m.name, m.category)}" alt=""/>${step(m.id, q(m))}</div></div>`;
  // Biggest saving on the printed price first.
  const saves = (m: MenuItem) => (m.mrpPaise ?? m.pricePaise) - m.pricePaise;
  const shelf = packs.length ? `<h3 class="sec">Instamart <small>hostel batch price</small></h3><div class="shelf">${[...packs].sort((a, b) => saves(b) - saves(a)).map((m) => `<div class="pc"><span class="pc-i"><img src="${pic(m.name, m.category)}" alt=""/>${q(m) ? step(m.id, q(m), true) : `<button class="plus" data-act="inc" data-id="${m.id}" aria-label="Add ${esc(m.name)}">+</button>`}</span><b>${rupees(m.pricePaise)}${saves(m) ? ` <s>${rupees(m.mrpPaise!)}</s>` : ''}</b><span>${esc(m.name)}</span></div>`).join('')}</div>` : '';
  const kitchens = ks.map((k) => { const ms = list.filter((m) => m.kitchenId === k); return `<h3 class="sec">${esc(ms[0].kitchenName)}</h3>${ms.map(row).join('')}`; });
  const n = cart.lane === l ? cartCount() : 0;
  paint(`
    <div class="scr lane">${head}<div class="body">
      ${how(l, lockTime(l), readyTime(l), l === 'L2' ? desk() : '')}
      <div class="srch"><button class="sbox" data-go="ask"><span>Ask ${NAME} for anything</span>${SPARK}</button><button class="veg ${ui.vegOnly ? 'on' : ''}" data-act="veg" aria-pressed="${ui.vegOnly}"><b>VEG</b><i></i></button></div>
      ${l === 'L2' ? `<div id="bites">${biteCard()}</div>` : ''}
      ${side ? `<h2 class="pick-h">Goes well with dinner</h2>${shelf}${kitchens.join('')}` : `${kitchens[0] ?? ''}${shelf}${kitchens.slice(1).join('')}`}
      ${list.length || packs.length ? '' : `<div class="empty"><b>${ui.vegOnly ? 'Nothing veg on this run' : 'Sold out'}</b>${ui.vegOnly ? '<button class="alt sm" data-act="veg">Show everything</button>' : '<small>Try another place above.</small>'}</div>`}
    </div>${n ? `<button class="cartbar" data-go="cart"><span>${n} item${n > 1 ? 's' : ''}<small>${rupees(cartLines().reduce((a, x) => a + x.q * x.m.pricePaise, 0))}</small></span><b>View cart ›</b></button>` : liveStrip()}${tabbar('hub')}</div>`);
  if (l === 'L2') void loadBites().then(() => { const b = $('#bites'); if (b && page === 'lane/L2') b.innerHTML = biteCard(); });
});
const bump = (d: number) => (el: HTMLElement) => { add(el.dataset.id!, d); if (page === 'cart' && !cartCount()) back(); else render(); };
act('inc', bump(1)); act('dec', bump(-1));

// ---------- cart ----------
interface Quote { foodPaise: number; feePaise: number; creditUsedPaise: number; totalPaise: number; onDemandFeePaise: number }
interface Savings { comparable: boolean; swiggy: { itemTotalPaise: number; deliveryPaise: number; taxesAndChargesPaise: number; toPayPaise: number } }
export interface Group { code: string; members: { name: string | null; paid: boolean }[]; hostFreeAt: number }
let quote: Quote | null = null, reg: Savings['swiggy'] | null = null, regular: number | null = null, cartSeq = 0;
export let group: Group | null = null;
const loadGroup = async () => { group = cart.code ? await api<Group>(`/share-links/${cart.code}`).catch(() => null) : null; };
route('cart', async () => {
  const ls = cartLines(), l = cart.lane, i = lanes[l];
  if (!ls.length || !i.run) { paint(`<div class="scr">${top('Cart', '')}<div class="body empty"><b>Nothing here yet</b><small>Hostel, canteen, or eating out?</small><button class="go" data-go="hub">Order ahead</button></div></div>`); return; }
  if (!screen.querySelector('.cart')) paint(spinner.replace('"scr"', '"scr cart"'));
  const mine = ++cartSeq;
  if (l === 'L1' && !i.run.slots?.some((s) => s.at === cart.slot && s.left > 0)) { cart.slot = i.run.slots?.find((s) => s.left > 0)?.at ?? null; saveCart(); }
  // The same things right now on Swiggy: dishes from Food, packets from Instamart. Two orders, two riders.
  const food = ls.filter((x) => x.m.kitchenType !== 'instamart'), packs = ls.filter((x) => x.m.kitchenType === 'instamart'), skip = () => Promise.reject(new Error(''));
  const [q, s, im] = await Promise.allSettled([
    api<Quote>('/orders/quote', 'POST', orderBody()),
    l === 'L2' && food.length ? api<Savings>('/me/swiggy/savings', 'POST', { runId: cart.runId, addressId: ADDRESS, items: food.map((x) => ({ menuItemId: x.m.id, quantity: x.q })) }) : skip(),
    l === 'L2' && packs.length ? instamartNow(packs.map((x) => ({ name: x.m.name, quantity: x.q }))) : skip(),
    loadGroup(),
  ]);
  if (page !== 'cart' || mine !== cartSeq) return;
  quote = q.status === 'fulfilled' ? q.value : null;
  const foodNow = s.status === 'fulfilled' && s.value.comparable && food.every((x) => onSwiggy(x.m.id)) ? s.value.swiggy : null, packsNow = im.status === 'fulfilled' ? im.value : null;
  regular = l !== 'L2' || (food.length && !foodNow) || (packs.length && !packsNow) ? null : (foodNow?.toPayPaise ?? 0) + (packsNow ?? 0);
  reg = packs.length ? null : foodNow; // one tap can switch to a single Swiggy order, not to two
  if (!reg && cart.now) { cart.now = false; saveCart(); }
  arch.flow(['app-api', ...(regular ? ['api-sw'] : [])], 'Cart', regular ? `${NAME} prices the run; Swiggy MCP prices the same cart right now` : `${NAME} prices the order`);
  const now = !!(cart.now && reg), pay = now ? reg!.toPayPaise : quote?.totalPaise ?? 0, others = group ? group.members.filter((m) => m.paid).length : 0;
  const b = (t: string, v: string, sub = '', c = '') => `<div class="bl ${c}"><span>${t}${sub ? `<small>${sub}</small>` : ''}</span><span>${v}</span></div>`;
  const grp = l !== 'L2' || now ? '' : group
    ? `<button class="grp on" data-go="group"><span class="faces">${group.members.slice(0, 4).map((m) => `<i>${esc((m.name ?? '?')[0])}</i>`).join('') || '<i>+</i>'}</span><span class="grow"><b>${others} friend${others === 1 ? '' : 's'} in</b><small>${others >= group.hostFreeAt - 1 ? 'Your fee is ₹0' : `${group.hostFreeAt - 1 - others} more and your fee is ₹0`}</small></span><i>›</i></button>`
    : '<button class="grp" data-act="invite"><span class="faces"><i>+</i></span><span class="grow"><b>Order with your floor</b><small>Everyone pays their own. 5 in, and your fee is ₹0.</small></span><i>›</i></button>';
  paint(`
    <div class="scr cart">${top((food[0] ?? ls[0]).m.kitchenName, now ? 'Delivered now' : WAY[l].verb, l)}
      <div class="body">
        ${l === 'L2' && reg && quote ? `<div class="when" role="radiogroup" aria-label="When"><button role="radio" aria-checked="${!now}" class="${now ? '' : 'on'}" data-act="when" data-now="0"><small>Order ahead</small><b>${readyTime(l)}</b><span>with your hostel</span><em>${rupees(quote.foodPaise + quote.feePaise)}</em></button>
          <button role="radio" aria-checked="${now}" class="now ${now ? 'on' : ''}" data-act="when" data-now="1"><small>Order now</small><b>30–40 min</b><span>rider just for you</span><em>${rupees(reg.toPayPaise)}</em></button></div>` : ''}
        ${l === 'L1' && i.run.slots ? `<h4 class="bh">Your five minutes</h4><div class="slots">${i.run.slots.map((x) => `<button class="${cart.slot === x.at ? 'on' : ''}" data-act="slot" data-at="${x.at}" ${x.left ? '' : 'disabled'}><b>${at(x.at)}</b><small>${x.left ? `${x.left} left` : 'Full'}</small></button>`).join('')}</div>` : ''}
        ${l === 'L3' ? `${how('L3', '', '', '')}` : ''}
        <div class="box">${ls.map((x) => `<div class="cl">${x.m.kitchenType === 'instamart' ? `<img class="cl-i" src="${pic(x.m.name)}" alt=""/>` : veg(x.m)}<span class="grow">${esc(x.m.name)}</span>${step(x.m.id, x.q, true)}<span class="amt">${rupees(x.q * (now ? onSwiggy(x.m.id)!.pricePaise : x.m.pricePaise))}</span></div>`).join('')}<button class="more" data-go="lane/${l}">+ Add more</button></div>
        ${packs.length && regular && quote ? `<div class="nowcmp">${I.bike}<span class="grow"><b>Ordered now: ${rupees(regular)}</b><small>${food.length ? 'Two Swiggy orders, two riders' : 'On Instamart, with its own rider'}</small></span></div>` : ''}
        ${grp}
        <h4 class="bh">Bill</h4>
        <div class="box">${now ? b('Food', rupees(reg!.itemTotalPaise)) + b('Delivery', rupees(reg!.deliveryPaise), 'a rider just for this order') + b('GST and charges', rupees(reg!.taxesAndChargesPaise)) + b('To pay', rupees(reg!.toPayPaise), '', 'tot')
    : quote ? b('Food', rupees(quote.foodPaise)) + b(`${NAME} fee`, rupees(quote.feePaise), l === 'L2' ? (quote.feePaise ? 'one bike, shared by your hostel' : 'five friends in: you ride free') : l === 'L1' ? 'no rider, no queue' : 'you walk in, so nobody rides', 'hdl') + (quote.creditUsedPaise ? b('Your credit', `−${rupees(quote.creditUsedPaise)}`, '', 'ok') : '') + b('To pay', rupees(quote.totalPaise), '', 'tot')
      : `<p class="note err">${esc(q.status === 'rejected' ? (q.reason as Error).message : 'Could not price this cart.')}</p>`}</div>
      </div>
      <div class="paybar"><span class="pu"><small>PAY USING</small><b>UPI · student@okbank</b></span><button class="go" data-act="${now ? 'pay-now' : 'pay'}" ${now || quote ? '' : 'disabled'}>Pay ${rupees(pay)}</button></div>
    </div>`);
});
act('when', (el) => { cart.now = el.dataset.now === '1'; saveCart(); if (cart.now) seen('now'); render(); });
act('slot', (el) => { cart.slot = el.dataset.at!; saveCart(); seen('slots'); render(); });
act('pay', () => { if (quote) payCart(); });
act('pay-now', () => {
  const ls = cartLines(), first = onSwiggy(ls[0].m.id)!;
  void payRegular(() => fillSwiggyCart(first.restaurantId, first.restaurantName, ls.map((x) => ({ menuItemId: onSwiggy(x.m.id)!.itemId, quantity: x.q }))), clearCart);
});
/** Others in the hostel order too. Eight bags fill one bike, so the demo's crowd stops there. */
const FILL: Record<Lane, number> = { L2: 8, L1: 4, L3: 3 };
const fillRun = (l: Lane, runId: string, kitchenId: string) => api(`${DEMO}/join`, 'POST', { runId, kitchenId, fillTo: FILL[l] }).catch(() => undefined);
const joinRun = (runId: string, kitchenId: string, count: number, code?: string) => api<{ joined: { name: string; dish: string }[] }>(`${DEMO}/join`, 'POST', { runId, kitchenId, count, ...(code ? { code } : {}) });
export function follow(l: Lane, id: string) { S.orders[l] = id; S.lane = l; if (lanes[l].tt) S.times[l] = lanes[l].tt!; delete live[l]; save(); }
function payCart() {
  const l = cart.lane, runId = cart.runId!, kitchenId = cart.kitchenId!, q = quote!, was = regular;
  void checkout(WAY[l].verb, q.totalPaise, async () => {
    const { order, payment } = await api<{ order: { id: string }; payment: Payment }>('/orders', 'POST', orderBody());
    arch.flow(['app-api'], 'Order', `${NAME} holds a place on the run and hands Swiggy a checkout id`);
    return { payment, after: () => {
      S.paid[l] = { totalPaise: q.totalPaise, feePaise: q.feePaise, onDemandFeePaise: q.onDemandFeePaise, regularPaise: was };
      follow(l, order.id); seen(l); clearCart(); group = null;
      void fillRun(l, runId, kitchenId);
      changed(); go(`track/${order.id}`, true);
    } };
  }, l === 'L2' ? `Your bag is on the ${readyTime(l)} bike.` : l === 'L1' ? 'Your bag will be on the shelf.' : 'Tell us when you leave.');
}
/** Places a real order in one go, so any part of the plan can be shown without walking to it first. */
export async function quickOrder(l: Lane) {
  await loadLane(l, null);
  if (sidesOnly(l)) { S.night = 4; await loadLane(l, null); } // a dinner night
  const first = lead(l), m = first && (l !== 'L2' || first.pricePaise >= 4000) ? first : [...dishes(l), ...extras(l)].find((x) => x.pricePaise >= 4000); if (!m) throw new Error('This way to order is switched off right now.');
  clearCart(); add(m.id, 1); cart.credit = false;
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
act('invite', async () => {
  try {
    const r = await api<{ code: string }>('/share-links', 'POST', { runId: cart.runId, kitchenId: cart.kitchenId, handoverPointId: pointFor('L2')!.id });
    cart.code = r.code; saveCart(); await loadGroup(); go('group');
  } catch (e) { toast((e as Error).message); }
});
export const friendsLeft = () => (group ? Math.max(0, group.hostFreeAt - 1 - group.members.filter((m) => m.paid).length) : 4);
route('group', async () => {
  if (!cart.code) { go('cart', true); return; }
  if (!group) { paint(spinner); await loadGroup(); }
  if (!group || page !== 'group') return;
  const paid = group.members.filter((m) => m.paid).length, left = friendsLeft();
  paint(`
    <div class="scr grpscr">${top('Order with your floor', `${readyTime('L2')} · ${desk()}`, 'L2')}
      <div class="body">
        <div class="g-hero"><b>${left ? `${left} to go` : 'Your fee is ₹0'}</b><small>${left ? `At ${group.hostFreeAt} people, the host's fee is ₹0` : 'Five on one link. You ride free.'}</small><div class="g-dots">${Array.from({ length: group.hostFreeAt }, (_, i) => `<i class="${i <= paid ? 'on' : ''}"></i>`).join('')}</div></div>
        <div class="box"><div class="cl"><span class="pav">${esc((me?.name ?? 'Y')[0])}</span><span class="grow">You</span><small>host</small></div>${group.members.map((m) => `<div class="cl"><span class="pav alt">${esc((m.name ?? '?')[0])}</span><span class="grow">${esc(m.name ?? 'A friend')}</span><small class="okc">${m.paid ? 'Paid ✓' : 'Choosing…'}</small></div>`).join('')}</div>
        <p class="note c">Nobody sees what anyone else paid, and nobody owes anybody.</p>
      </div>
      <div class="paybar">${left ? `<span class="pu"><small>GROUP LINK</small><b>${esc(group.code)}</b></span><button class="go" data-act="share" ${joining ? 'disabled' : ''}>${joining ? 'Friends joining…' : 'Send to the floor'}</button>` : '<button class="go wide" data-go="cart">Back to my cart</button>'}</div>
    </div>`);
});
act('share', async () => {
  if (joining || !cart.code || !group) return;
  joining = true; render();
  try {
    while (cart.code && friendsLeft()) {
      await wait(650);
      const r = await joinRun(cart.runId!, cart.kitchenId!, 1, cart.code);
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
  let alive = true, last = '', hero = '', geo: ReturnType<typeof buildMap> | null = null, phase = '', f = 0, cur = 0, t0 = performance.now();
  paint(`<div class="scr trk"><div class="map-wrap"><div id="mapc" class="mapc"></div><button class="fab" data-go="home" aria-label="Home">${I.back}</button></div><div class="body sheet-b" id="sheetb"><div class="center"><span class="spin"></span></div></div></div>`);
  const frame = () => {
    const n = performance.now(), dt = Math.min(64, n - t0); t0 = n;
    if (!geo) return;
    let to = phase === 'delivered' ? 1 : phase === 'riding' ? f : 0;
    if (phase === 'riding' && cur >= f - 0.002 && ride.nextAt > Date.now()) { const next = f < 0.39 ? 0.4 : f < 0.77 ? 0.78 : 1; cur += (next - cur) * Math.min(1, dt / Math.max(250, ride.nextAt - Date.now())); to = cur; }
    cur += (to - cur) * Math.min(1, dt / 420);
    geo.place(cur, phase !== 'preparing');
  };
  const tick = setInterval(frame, 16); // a timer, not requestAnimationFrame: it keeps going when the window is not repainting
  const load = async () => {
    let o: Order;
    try { o = await api<Order>(`/me/orders/${id}`); } catch { if (alive) go('home', true); return; }
    if (!alive) return;
    const l = o.lane, t = o.tracking;
    // Any live order opened from the list is the one being followed from here on.
    if (S.orders[l] !== id && !ENDED.includes(o.status)) { follow(l, id); delete S.paid[l]; changed(); }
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
    const w = done ? null : waiting(l, o, ready), r = steps.indexOf(o.status), credit = o.receipt.creditsEarned.find((c) => c.reason === 'late_kitchen'), p = mine ? S.paid[l] : undefined;
    const html = `<span class="grab"></span><h2>${esc(head[o.status] ?? statusLine(o.status, l, ready))}</h2><p class="muted">${esc(sub)}</p>
      ${r >= 0 ? `<div class="prog" style="grid-template-columns:repeat(${steps.length},1fr)">${names.map((x, i) => `<span class="${i < r ? 'done' : i === r ? 'done now' : ''}"><i></i>${x}</span>`).join('')}</div>` : ''}
      ${w ? `<div class="wait-row"><span>${esc(w[0])}</span><button data-act="ff" data-lane="${l}">${w[1]} ▸▸</button></div>` : ''}
      ${credit ? `<p class="good-note">The kitchen ran late. ${rupees(credit.amountPaise)} credit is yours for next time.</p>` : ''}
      ${o.status === 'pending_payment' ? `<button class="go wide" data-act="pay-held" data-id="${o.id}">Pay ${rupees(o.receipt.totalPaise)}</button>` : ''}
      ${l === 'L3' && ['open', 'locked'].includes(o.status) && !o.leavingAt ? `<button class="go wide" data-act="leave" data-mode="walk" data-id="${o.id}">I'm leaving, on foot</button><button class="go wide second" data-act="leave" data-mode="bike" data-id="${o.id}">I'm leaving, by bike</button>` : ''}
      ${there && ready ? `<button class="go wide scan" data-act="scan" data-lane="${l}" data-id="${o.id}" data-code="${esc(o.bagCode)}">Scan my bag <small>${esc(o.bagCode)}</small></button>` : ''}
      ${o.status === 'collected' && p ? `<div class="receipt"><span><small>You paid</small><b>${rupees(p.totalPaise)}</b></span><span><small>${NAME} fee</small><b>${rupees(p.feePaise)}</b></span>${p.regularPaise ? `<span><small>If ordered now</small><b class="was">${rupees(p.regularPaise)}</b></span>` : `<span><small>Delivery saved</small><b class="okc">${rupees(Math.max(0, p.onDemandFeePaise - p.feePaise))}</b></span>`}</div>` : ''}
      ${o.status === 'collected' && mine && l === 'L2' && S.bite ? biteCard() : ''}
      ${t?.partner?.name && moving && !done ? `<div class="partner"><span class="pav">${esc(t.partner.name[0])}</span><span class="grow"><b>${esc(t.partner.name)}</b><small>Swiggy partner, with ${t.partner.bags} bags for your hostel</small></span>${t.partner.photoUrl ? `<a href="${esc(t.partner.photoUrl)}" target="_blank" rel="noreferrer">Drop photo</a>` : ''}</div>` : ''}
      <div class="box sum"><b>${o.items.map((x) => `${esc(x.name)}${x.quantity > 1 ? ` × ${x.quantity}` : ''}`).join(', ')}</b><span>${esc(o.kitchen.name)} · ${rupees(o.receipt.totalPaise)} · bag ${esc(o.bagCode)}</span></div>
      ${!done && o.status !== 'pending_payment' ? `<button class="alt wide" data-act="friend" data-id="${o.id}">Can't come? Send a friend</button>` : ''}
      ${o.canCancel ? `<button class="stop wide" data-act="cancel" data-id="${o.id}">Cancel order</button><p class="note c">Free until ${at(o.run.orderBy)}. Full refund.</p>` : ''}
      ${done ? '<button class="alt wide" data-go="home">Back to Swiggy</button>' : ''}`;
    if (html !== last) { const sb = $('#sheetb'); if (sb) { sb.innerHTML = html; last = html; repainted(); } }
  };
  refreshTrack = load; void load();
  const timer = setInterval(load, 2000);
  onLeave(() => { alive = false; clearInterval(timer); clearInterval(tick); refreshTrack = null; });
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
function confirmStop(title: string, text: string, yes: string) {
  return new Promise<boolean>((res) => {
    const s = document.createElement('div'); s.className = 'sheet';
    s.innerHTML = `<div class="sheet-c"><h3>${esc(title)}</h3><p class="muted">${esc(text)}</p><button class="stop solid wide">${esc(yes)}</button><button class="alt wide">Keep it</button></div>`;
    screen.appendChild(s);
    const end = (v: boolean) => { s.remove(); res(v); };
    s.querySelector<HTMLElement>('.stop')!.onclick = () => end(true);
    s.querySelector<HTMLElement>('.alt')!.onclick = () => end(false);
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
    s.querySelector<HTMLElement>('.alt')!.onclick = () => s.remove();
    s.querySelector<HTMLElement>('.go')?.addEventListener('click', async () => {
      try { const r = await api<{ name: string }>(`${DEMO}/orders/${id}/friend-collects`, 'POST', { code: delegateCode }); toast(`${r.name} collected your bag`); } catch (e) { toast((e as Error).message); }
      s.remove(); changed(); await refreshTrack?.();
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
  await wait(1200);
  try {
    await api('/collect', 'POST', { bagCode: code });
    arch.flow(['desk-api', 'app-api'], 'Collected', `Bag ${code} scanned and handed over: the record closes`);
    ov.querySelector('p')!.textContent = "It's yours ✓"; ov.classList.add('ok');
    // Half an hour later: the rest of the hostel has collected, and one bag has not been.
    if (lane === 'L2') { const r = await api<{ lastBite: number }>(`${DEMO}/orders/${id}/close-run`, 'POST').catch(() => null); if (r?.lastBite) { await loadBites(); S.bite = bites[0]?.id ?? null; save(); } }
    await wait(700);
  } catch (e) { toast((e as Error).message); }
  ov.remove();
  changed(); await refreshTrack?.();
});

// ---------- search, orders, account ----------
let searchQ = '';
route('search', () => {
  const hints = `<h3 class="sec">Popular near the hostel</h3><div class="hints">${['Iced coffee', 'Roll', 'Biryani', 'Samosa'].map((h) => `<button data-act="hint" data-q="${h}">${h}</button>`).join('')}</div>`;
  paint(`<div class="scr search"><div class="topbar srch-top"><button data-back aria-label="Back">${I.back}</button><form class="sform" id="sform"><input id="sq" aria-label="Search" placeholder="Search for dishes and restaurants" value="${esc(searchQ)}" autocomplete="off"/></form></div><div class="body" id="sres">${hints}</div></div>`);
  const inp = $<HTMLInputElement>('#sq'); let t = 0; inp.focus();
  const run = async (q: string) => {
    searchQ = q; const box = $('#sres'); if (!box) return;
    if (q.length < 2) { box.innerHTML = hints; return; }
    const ql = q.toLowerCase();
    const mine = LANES.flatMap((l) => [...dishes(l), ...extras(l)].filter((m) => `${m.name} ${m.kitchenName}`.toLowerCase().includes(ql)).map((m) => ({ m, l })));
    const draw = (sw: string) => { box.innerHTML = `${mine.length ? `<h3 class="sec hd-sec">${MARK}Order ahead</h3>${mine.map(({ m, l }) => `<button class="sr-row hd" data-go="lane/${l}"><img src="${pic(m.name, m.category)}" alt=""/><span><b>${esc(m.name)}</b><small>${WAY[l].verb} · ${esc(day(l))} ${readyTime(l)}</small></span><em>${rupees(m.pricePaise)}</em></button>`).join('')}` : ''}<h3 class="sec">Order now</h3>${sw}`; };
    draw('<div class="center"><span class="spin"></span></div>');
    try {
      const [{ dishes: sw }, im] = await Promise.all([api<{ dishes: { name: string; pricePaise: number; restaurant: { id: string; name: string; etaMinutes: number } }[] }>(`/me/swiggy/dishes?addressId=${ADDRESS}&q=${encodeURIComponent(q)}`), searchProducts(q)]);
      if (searchQ !== q || page !== 'search') return;
      arch.flow(['app-api', 'api-sw'], 'Swiggy MCP · search', `Swiggy's dish search for "${q}"`);
      draw(im.map((p) => `<button class="sr-row" data-go="im"><img src="${pic(p.name)}" alt=""/><span><b>${esc(p.name)}</b><small>Instamart${p.pack ? ` · ${esc(p.pack)}` : ''}</small></span><em>${rupees(p.pricePaise)}</em></button>`).join('') + sw.slice(0, 8).map((d) => `<button class="sr-row" data-go="sr/${d.restaurant.id}"><img src="${pic(d.name)}" alt=""/><span><b>${esc(d.name)}</b><small>${esc(clean(d.restaurant.name))} · ${d.restaurant.etaMinutes} min</small></span><em>${rupees(d.pricePaise)}</em></button>`).join('') || (im.length ? '' : '<p class="muted small">Nothing for that right now.</p>'));
    } catch (e) { if (page === 'search') draw(`<p class="note err">${esc((e as Error).message)}</p>`); }
  };
  inp.oninput = () => { clearTimeout(t); t = window.setTimeout(() => void run(inp.value.trim()), 350); };
  $<HTMLFormElement>('#sform').onsubmit = (e) => { e.preventDefault(); clearTimeout(t); void run(inp.value.trim()); };
  act('hint', (el) => { inp.value = el.dataset.q!; void run(inp.value); });
  if (searchQ) void run(searchQ);
});
route('orders', async () => {
  if (!screen.querySelector('.ords')) paint(`<div class="scr ords"><div class="body"><div class="center"><span class="spin"></span></div></div>${tabbar('orders')}</div>`);
  const [h, s, im] = await Promise.allSettled([
    api<{ id: string; status: string; lane: Lane; kitchen: string; totalPaise: number; readyAt: string }[]>('/me/orders'),
    api<{ orders: { orderId: string; restaurantName: string; items: { name: string }[]; toPayPaise: number; statusMessage: string }[] }>('/me/swiggy/orders'),
    api<{ orders: { orderId: string; items: { name: string }[]; toPayPaise: number; statusMessage: string }[] }>('/me/swiggy/instamart/orders'),
  ]);
  if (page !== 'orders') return;
  const ho = h.status === 'fulfilled' ? h.value.slice(0, 8) : [], so = [...(im.status === 'fulfilled' ? im.value.orders.slice(0, 3).map((o) => ({ ...o, orderId: `im:${o.orderId}`, restaurantName: 'Instamart' })) : []), ...(s.status === 'fulfilled' ? s.value.orders.slice(0, 4) : [])];
  paint(`<div class="scr ords"><div class="body"><h1 class="pg-h">Orders</h1><h3 class="sec hd-sec">${MARK}Ordered ahead</h3>
    ${ho.map((o) => `<button class="ord hd" data-go="track/${o.id}"><span class="way-ic">${WAY[o.lane].icon}</span><span class="grow"><b>${esc(o.kitchen)}</b><small>${WAY[o.lane].verb} · ${at(o.readyAt)}</small></span><span class="r"><b>${rupees(o.totalPaise)}</b><small class="st-${o.status}">${esc(statusLine(o.status, o.lane, false))}</small></span></button>`).join('') || '<p class="muted small">Nothing yet.</p>'}
    <h3 class="sec">Ordered now</h3>${so.map((o) => `<button class="ord" data-go="strack/${o.orderId}"><span class="way-ic">${I.bike}</span><span class="grow"><b>${esc(clean(o.restaurantName))}</b><small>${esc(o.items.map((x) => x.name).join(', '))}</small></span><span class="r"><b>${rupees(o.toPayPaise)}</b><small>${esc(o.statusMessage)}</small></span></button>`).join('') || '<p class="muted small">No Swiggy orders on the way.</p>'}
  </div>${tabbar('orders')}</div>`);
});
route('account', async () => {
  paint(`<div class="scr acct">${top(me?.name ?? 'Account', desk())}<div class="body"><div class="center"><span class="spin"></span></div></div></div>`);
  const [s, c, n] = await Promise.allSettled([api<{ thisMonth: { orders: number; savedPaise: number; feesPaidPaise: number; onDemandFeesPaise: number } }>('/me/savings'), api<{ balancePaise: number }>('/me/credits'), api<{ id: string; body: string }[]>('/me/notifications')]);
  if (page !== 'account') return;
  const sv = s.status === 'fulfilled' ? s.value.thisMonth : null;
  seen('savings');
  paint(`<div class="scr acct">${top(me?.name ?? 'Account', desk())}<div class="body">
    ${sv ? `<div class="sav"><small>SAVED ON DELIVERY THIS MONTH</small><b>${rupees(sv.savedPaise)}</b><span>${sv.orders} orders. ${rupees(sv.feesPaidPaise)} in fees, not ${rupees(sv.onDemandFeesPaise)}.</span></div>` : ''}
    <div class="box acct-list"><div class="bl"><span>Credit to spend</span><span><b>${c.status === 'fulfilled' ? rupees(c.value.balancePaise) : '—'}</b></span></div><div class="bl"><span>Student Rewards</span><span class="okc">Verified by Swiggy ✓</span></div><div class="bl"><span>Your desk</span><span>${esc(desk())}</span></div></div>
    <h3 class="sec">Messages</h3>${n.status === 'fulfilled' ? n.value.slice(0, 5).map((x) => `<p class="msg-l">${esc(x.body)}</p>`).join('') || '<p class="muted small">None yet.</p>' : ''}
    <button class="alt wide" data-go="ask">Ask ${NAME}</button></div></div>`);
});
