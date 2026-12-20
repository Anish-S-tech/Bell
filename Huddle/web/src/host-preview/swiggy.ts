/**
 * Swiggy as it is today: restaurants, menus, cart, checkout and tracking, all read through Swiggy's
 * MCP by the backend (a local stand-in in development). This is "Order now": one order, one rider.
 */
import { $, api, arch, clean, esc, I, MARK, rupees, screen, toast, wait } from './core';
import { pic } from './pack';
import { paySheet } from './pay';
import { act, boneBill, boneRows, dismiss, go, onLeave, page, paint, route, spinner, ui } from './shell';
import { ADDRESS } from './store';

export interface SwR { id: string; name: string; cuisines: string[]; rating: number; etaMinutes: number; etaRange: string; costForTwo: string; offer: string | null; veg: boolean; distanceKm?: number }
export let swiggyList: SwR[] = JSON.parse(sessionStorage.getItem('huddle.sw') ?? '[]');
export async function loadSwiggy() {
  if (swiggyList.length) return;
  const res = await Promise.allSettled(['biryani', 'dosa', 'roll'].map((q) => api<{ restaurants: SwR[] }>(`/me/swiggy/restaurants?addressId=${ADDRESS}&q=${q}`)));
  const seen = new Set<string>();
  for (const r of res) if (r.status === 'fulfilled') for (const x of r.value.restaurants) if (!seen.has(x.id)) { seen.add(x.id); swiggyList.push(x); }
  sessionStorage.setItem('huddle.sw', JSON.stringify(swiggyList));
  if (swiggyList.length) arch.flow(['app-api', 'api-sw'], 'Swiggy MCP', 'Restaurants near the hostel, as Swiggy lists them today');
}

interface SLine { name: string; pricePaise: number; veg: boolean; q: number }
let scart: { restaurantId: string; name: string; lines: Record<string, SLine> } | null = JSON.parse(sessionStorage.getItem('huddle.scart') ?? 'null');
const saveScart = () => { if (scart && !Object.keys(scart.lines).length) scart = null; sessionStorage.setItem('huddle.scart', JSON.stringify(scart)); };

export const emptySwiggyCart = () => { scart = null; saveScart(); imc = {}; saveIm(); };

// ---------- screen: a regular Swiggy restaurant (menu through Swiggy's MCP) ----------
interface SwMenu { restaurant: { id: string; name: string; area: string; eta: string; rating: string; costForTwo: string }; categories: { title: string; items: { id: string; name: string; pricePaise: number; veg: boolean; inStock: boolean; bestseller: boolean; customisable: boolean }[] }[] }
const swMenus = new Map<string, SwMenu>();
async function renderSwiggyRestaurant(rid: string) {
  let m = swMenus.get(rid);
  if (!m) {
    paint(spinner);
    try { m = await api<SwMenu>(`/me/swiggy/restaurants/${rid}/menu?addressId=${ADDRESS}`); swMenus.set(rid, m); arch.flow(['app-api', 'api-sw'], 'Swiggy MCP · menu', `${clean(m.restaurant.name)}'s menu, as on Swiggy today`); }
    catch (e) { toast((e as Error).message); go('home'); return; }
    if (page !== `sr/${rid}`) return;
  }
  const r = m.restaurant;
  // Dishes that ask for a size are ordered in Swiggy itself, so they are left out instead of shown with a button that fails.
  const cats = m.categories.map((c) => ({ ...c, items: c.items.filter((i) => !i.customisable && (!ui.vegOnly || i.veg)) })).filter((c) => c.items.length);
  const q = (id: string) => (scart?.restaurantId === rid ? scart.lines[id]?.q ?? 0 : 0);
  const n = scart?.restaurantId === rid ? Object.values(scart.lines).reduce((a, l) => a + l.q, 0) : 0;
  const tot = scart?.restaurantId === rid ? Object.values(scart.lines).reduce((a, l) => a + l.q * l.pricePaise, 0) : 0;
  paint(`
    <div class="scr rest">
      <div class="topbar"><button data-back aria-label="Back">${I.back}</button><span></span><button data-go="search" aria-label="Search">${I.search}</button></div>
      <div class="body">
        <h1 class="r-name">${esc(clean(r.name))}</h1>
        <div class="r-card"><b><i class="star">★</i>${esc(r.rating)} • ${esc(r.costForTwo)}</b><span class="tl2"><i></i><b>Outlet</b> ${esc(r.area)}</span><span class="tl2"><i></i><b>${esc(r.eta)}</b> · its own delivery partner</span></div>
        <button class="not-on hd" data-go="hub">${MARK}<span>This is <b class="ink">Order now</b>: one order, one rider. <b>Can it wait? Order ahead ›</b></span></button>
        ${cats.map((c) => `<h3 class="sec">${esc(c.title)} (${c.items.length})</h3>${c.items.map((i) => `
          <div class="dish" data-k="${i.id}"><div class="d-l"><span class="${i.veg ? 'vg' : 'nv'}"></span>${i.bestseller ? '<span class="best">★ Bestseller</span>' : ''}<b>${esc(i.name)}</b><span class="d-p">${rupees(i.pricePaise)}</span></div>
            <div class="d-r"><img src="${pic(i.name)}" alt=""/>${!i.inStock ? '<span class="add off">Sold out</span>' : q(i.id) ? `<span class="add q"><button class="minus" data-act="sdec" data-id="${i.id}">−</button><b>${q(i.id)}</b><button data-act="sinc" data-id="${i.id}">+</button></span>` : `<button class="add" data-act="sinc" data-id="${i.id}">ADD</button>`}</div></div>`).join('')}`).join('')}
      </div>
      ${n ? `<button class="cartbar" data-k="cartbar" data-go="scart"><span>${n} item${n > 1 ? 's' : ''} added<small>${rupees(tot)}</small></span><b>View Cart ›</b></button>` : ''}
    </div>`);
}
function sadd(rid: string, itemId: string, d: number) {
  const m = swMenus.get(rid); const it = m?.categories.flatMap((c) => c.items).find((i) => i.id === itemId);
  if (!m || !it) return;
  if (scart && scart.restaurantId !== rid) { if (d < 0) return; scart = null; toast(`Cart now has ${clean(m.restaurant.name)}`); }
  scart ??= { restaurantId: rid, name: clean(m.restaurant.name), lines: {} };
  const q = Math.max(0, (scart.lines[itemId]?.q ?? 0) + d);
  if (q) scart.lines[itemId] = { name: it.name, pricePaise: it.pricePaise, veg: it.veg, q }; else delete scart.lines[itemId];
  saveScart();
}

/** Swiggy's regular cart for a Swiggy-only restaurant: priced by Swiggy through its MCP. */
export interface SwCart { items: { menuItemId: string; name: string; quantity: number; totalPaise: number; veg: boolean }[]; pricing: { itemTotalPaise: number; deliveryPaise: number; taxesAndChargesPaise: number; couponDiscountPaise: number; toPayPaise: number } }
let swCart: SwCart | null = null;
export async function fillSwiggyCart(restaurantId: string, name: string, items: { menuItemId: string; quantity: number }[]) {
  swCart = await api<SwCart>('/me/swiggy/cart', 'POST', { addressId: ADDRESS, restaurantId, restaurantName: name, items, replace: true });
  arch.flow(['app-api', 'api-sw'], 'Swiggy MCP · cart', `Regular Swiggy cart: ${rupees(swCart.pricing.toPayPaise)}`);
  return swCart;
}
async function renderSwiggyCart() {
  if (!scart) { go('home'); return; }
  if (!screen.querySelector('.cart')) paint(`<div class="scr cart"><div class="topbar"><button data-back aria-label="Back">${I.back}</button></div><div class="body">${boneRows(2)}${boneBill}</div></div>`);
  let c: SwCart;
  try { c = await fillSwiggyCart(scart.restaurantId, scart.name, Object.entries(scart.lines).map(([id, l]) => ({ menuItemId: id, quantity: l.q }))); }
  catch (e) { toast((e as Error).message); go(`sr/${scart.restaurantId}`); return; }
  if (page !== 'scart' || !scart) return;
  const p = c.pricing;
  paint(`
    <div class="scr cart">
      <div class="topbar"><button data-back aria-label="Back">${I.back}</button><span class="tb-t"><b>${esc(scart.name)}</b><small>Delivery to Hostel</small></span><span></span></div>
      <div class="body">
        <div class="box">${Object.entries(scart.lines).map(([id, l]) => `<div class="cl" data-k="${id}"><span class="${l.veg ? 'vg' : 'nv'}"></span><span class="grow">${esc(l.name)}</span>
          <span class="add q sm"><button class="minus" data-act="sdec" data-id="${id}">−</button><b>${l.q}</b><button data-act="sinc" data-id="${id}">+</button></span><span class="amt">${rupees(l.q * l.pricePaise)}</span></div>`).join('')}
          <button class="more" data-go="sr/${scart.restaurantId}">+ Add more items</button></div>
        <button class="not-on hd" data-go="hub">${MARK}<span>Not in a hurry? <b>Order ahead and share one bike ›</b></span></button>
        <p class="mcp-note"><i>Swiggy MCP</i> Priced by Swiggy's own cart</p>
        <h4 class="bh">Bill Details</h4>
        <div class="box">
          <div class="bl"><span>Item Total</span><span>${rupees(p.itemTotalPaise)}</span></div>
          <div class="bl"><span>Delivery Fee <small>a bike just for this order</small></span><span>${rupees(p.deliveryPaise)}</span></div>
          <div class="bl"><span>GST &amp; Restaurant Charges</span><span>${rupees(p.taxesAndChargesPaise)}</span></div>
          <div class="bl tot"><span>To Pay</span><span>${rupees(p.toPayPaise)}</span></div>
        </div>
      </div>
      <div class="paybar"><span class="pu"><small>PAY USING</small><b>UPI · student@okbank</b></span>
        <button class="go" data-act="pay-swiggy">Pay ${rupees(p.toPayPaise)}</button></div>
    </div>`);
}

/** Regular Swiggy checkout, unchanged: Swiggy's cart and order through its MCP. */
interface Method { id: string; name: string; kind: string }
/** UPI: the stand-in's test page is paid here and now; a real Swiggy page opens for the person. Then Swiggy is asked until it knows. */
async function payByUpi(o: { orderId: string; paymentUrl: string; paymentRef: string; pollMs: number | null }) {
  if (new URL(o.paymentUrl).hostname === 'localhost') await fetch(o.paymentUrl, { method: 'POST', mode: 'no-cors' }).catch(() => undefined);
  else window.open(o.paymentUrl, '_blank', 'noopener');
  for (const until = Date.now() + 5 * 60_000; Date.now() < until; await wait(Math.max(o.pollMs ?? 0, 4000))) {
    const { state } = await api<{ state: string }>(`/me/swiggy/orders/${o.orderId}/payment`, 'POST', { paymentRef: o.paymentRef });
    if (state === 'placed') return;
    if (state !== 'awaiting_payment') throw new Error('Swiggy did not place this order. Check your orders in the Swiggy app.');
  }
  throw new Error('Swiggy is still waiting for the payment. Check your orders in the Swiggy app.');
}
export async function payRegular(fill: () => Promise<{ pricing: { toPayPaise: number } }>, after: () => void, store: 'food' | 'im' = 'food') {
  let c: { pricing: { toPayPaise: number } }, methods: Method[];
  try { c = await fill(); methods = (await api<{ methods: Method[] }>(`/me/swiggy/payment-options?addressId=${ADDRESS}&store=${store}`)).methods; }
  catch (e) { toast((e as Error).message); return; }
  const upi = methods.find((m) => m.kind === 'upi_app') ?? methods.find((m) => m.kind === 'upi_qr');
  const upiFirst = [...(upi ? [{ ...upi, sub: 'Paid on Swiggy\'s page' }] : []), ...methods.filter((m) => !m.kind.startsWith('upi'))];
  const s = paySheet(store === 'im' ? 'Instamart, now' : 'Order now, on Swiggy', c.pricing.toPayPaise, upiFirst);
  const method = await s.chosen;
  if (!method) return;
  s.state(`<span class="spin"></span><b>Placing your Swiggy order</b><small>${rupees(c.pricing.toPayPaise)}</small>`);
  try {
    const o = await api<{ orderId: string; state: string; paymentUrl: string | null; paymentRef: string | null; pollMs: number | null }>(store === 'im' ? '/me/swiggy/instamart/checkout' : '/me/swiggy/orders', 'POST', { addressId: ADDRESS, paymentMethod: method, expectedToPayPaise: c.pricing.toPayPaise, confirm: true });
    arch.flow(['app-api', 'api-sw'], 'Swiggy MCP · order', 'A regular Swiggy order: its own bike, its own delivery fee');
    if (o.state === 'awaiting_payment' && o.paymentUrl && o.paymentRef) await payByUpi({ orderId: o.orderId, paymentUrl: o.paymentUrl, paymentRef: o.paymentRef, pollMs: o.pollMs });
    s.state(`<span class="tick">✓</span><b>Order placed on Swiggy</b><small>Regular delivery · a bike just for you</small>`);
    after();
    await wait(800); dismiss(s.sheet);
    go(`strack/${store === 'im' ? 'im:' : ''}${o.orderId}`);
  } catch (e) {
    s.state(`<span class="tick bad">!</span><b>Couldn't place it</b><small>${esc((e as Error).message)}</small>`);
    await wait(2200); dismiss(s.sheet);
  }
}

// ---------- screen: a regular Swiggy order (unchanged Swiggy, read through its MCP) ----------
function renderSwiggyTrack(id: string) {
  let alive = true;
  paint(`<div class="scr strk"><div class="topbar"><button data-back aria-label="Back">${I.back}</button><span class="tb-t"><b>Swiggy order</b><small>Regular delivery</small></span><span></span></div><div class="body" id="stb"><div class="center"><span class="spin"></span></div></div></div>`);
  const load = async () => {
    let o: { status: string; statusMessage: string; etaMinutes: number | null };
    try { o = await api(id.startsWith('im:') ? `/me/swiggy/instamart/orders/${id.slice(3)}` : `/me/swiggy/orders/${id}`); } catch (e) { toast((e as Error).message); return; }
    if (!alive) return;
    const ST = ['CONFIRMED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
    const r = ST.indexOf(o.status);
    $('#stb').innerHTML = `
      <div class="s-hero"><span class="s-bike">${I.bike}</span><h2>${esc(o.statusMessage)}</h2>${o.etaMinutes ? `<p>Arriving in about ${o.etaMinutes} mins</p>` : ''}</div>
      <div class="prog four">${['Confirmed', 'Preparing', 'On the way', 'Delivered'].map((l, i) => `<span class="${i <= r ? 'done sw' : ''}"><i></i>${l}</span>`).join('')}</div>
      <p class="mcp-note"><i>Swiggy MCP</i> ${id.startsWith('im:') ? 'get_delivery_status' : 'track_food_order'} · ${esc(o.status)}</p>
      <div class="cmp hd">${MARK}<span><b>Next time, order ahead</b><small>One bike for the whole hostel, instead of one for you.</small></span><button data-go="hub">See how ›</button></div>`;
  };
  void load();
  const timer = setInterval(load, 10_000);
  onLeave(() => { alive = false; clearInterval(timer); });
}

// ---------- Instamart as it is today: its own products, cart and bill, through Swiggy's Instamart MCP ----------
export interface Product { spinId: string; skuId: string; name: string; pack: string | null; pricePaise: number; mrpPaise: number | null; inStock: boolean }
interface ImCart { bill: { lines: { label: string; value: string }[]; toPayPaise: number } }
let products: Product[] = [], loading: Promise<void> | null = null;
export const loadProducts = () => (loading ??= (async () => {
  const r = await Promise.all(['energy coffee', 'buttermilk milk cola', 'noodles cup', 'chips chocolate brownie'].map((q) => api<{ products: Product[] }>(`/me/swiggy/instamart/products?addressId=${ADDRESS}&q=${encodeURIComponent(q)}`)));
  const seen = new Set<string>(); products = r.flatMap((x) => x.products).filter((p) => !seen.has(p.spinId) && !!seen.add(p.spinId));
  arch.flow(['app-api', 'api-sw'], 'Swiggy MCP · Instamart', 'Products and prices, as Instamart lists them today');
})().catch((e) => { loading = null; throw e; }));
/** Instamart products matching a search. Instamart being down never hides the restaurants. */
export const searchProducts = async (q: string) => { try { await loadProducts(); } catch { return []; } return products.filter((p) => p.inStock && p.name.toLowerCase().includes(q.toLowerCase())); };
let imc: Record<string, number> = JSON.parse(sessionStorage.getItem('huddle.im') ?? '{}');
function saveIm() { sessionStorage.setItem('huddle.im', JSON.stringify(imc)); }
/** Sets Instamart's cart to exactly these items, and returns its own bill. */
const imBill = (want: Record<string, number>) => api<ImCart>('/me/swiggy/instamart/cart', 'PUT', { addressId: ADDRESS, items: products.filter((p) => p.inStock).map((p) => ({ spinId: p.spinId, skuId: p.skuId, quantity: want[p.spinId] ?? 0 })) });
/** What the same packets cost on Instamart this minute, with a rider of their own. Null if Instamart lacks one. */
export async function instamartNow(lines: { name: string; quantity: number }[]) {
  await loadProducts();
  const want: Record<string, number> = {};
  for (const l of lines) { const p = products.find((x) => x.name === l.name && x.inStock); if (!p) return null; want[p.spinId] = l.quantity; }
  return (await imBill(want)).bill.toPayPaise;
}
const imStep = (p: Product) => (!p.inStock ? '<span class="plus off">Sold out</span>' : imc[p.spinId] ? `<span class="add q sm"><button class="minus" data-act="im" data-d="-1" data-id="${p.spinId}" aria-label="Remove one">−</button><b>${imc[p.spinId]}</b><button data-act="im" data-d="1" data-id="${p.spinId}" aria-label="Add one">+</button></span>` : `<button class="plus" data-act="im" data-d="1" data-id="${p.spinId}" aria-label="Add ${esc(p.name)}">+</button>`);
async function renderInstamart() {
  if (!products.length) { paint(spinner); try { await loadProducts(); } catch (e) { toast((e as Error).message); go('home'); return; } if (page !== 'im') return; }
  const n = Object.values(imc).reduce((a, q) => a + q, 0), tot = products.reduce((a, p) => a + p.pricePaise * (imc[p.spinId] ?? 0), 0);
  paint(`<div class="scr im"><div class="topbar"><button data-back aria-label="Back">${I.back}</button><span class="tb-t"><b>Instamart</b><small>To Hostel, now</small></span><span></span></div>
    <div class="body"><button class="not-on hd" data-go="lane/L2">${MARK}<span><b class="ink">Can it wait till tonight?</b> <b>Cheaper on the hostel's run ›</b></span></button>
      <div class="pgrid">${products.map((p) => `<div class="pc" data-k="${p.spinId}"><span class="pc-i"><img src="${pic(p.name)}" alt=""/>${imStep(p)}</span><b>${rupees(p.pricePaise)}${p.mrpPaise && p.mrpPaise > p.pricePaise ? ` <s>${rupees(p.mrpPaise)}</s>` : ''}</b><span>${esc(p.name)}</span><small>${esc(p.pack ?? '')}</small></div>`).join('')}</div>
    </div>${n ? `<button class="cartbar" data-k="cartbar" data-go="imcart"><span>${n} item${n > 1 ? 's' : ''}<small>${rupees(tot)}</small></span><b>View cart ›</b></button>` : ''}</div>`);
}
let imNow: ImCart | null = null;
async function renderImCart() {
  if (!Object.keys(imc).length) { go('im', true); return; }
  if (!screen.querySelector('.cart')) paint(`<div class="scr cart"><div class="topbar"><button data-back aria-label="Back">${I.back}</button></div><div class="body">${boneRows(2)}${boneBill}</div></div>`);
  try { await loadProducts(); imNow = await imBill(imc); arch.flow(['app-api', 'api-sw'], 'Swiggy MCP · Instamart cart', rupees(imNow.bill.toPayPaise)); } catch (e) { toast((e as Error).message); go('im', true); return; }
  if (page !== 'imcart') return;
  const b = imNow.bill;
  paint(`<div class="scr cart"><div class="topbar"><button data-back aria-label="Back">${I.back}</button><span class="tb-t"><b>Instamart</b><small>Delivery to Hostel, now</small></span><span></span></div><div class="body">
    <div class="box">${products.filter((p) => imc[p.spinId]).map((p) => `<div class="cl" data-k="${p.spinId}"><img class="cl-i" src="${pic(p.name)}" alt=""/><span class="grow">${esc(p.name)}</span>${imStep(p)}<span class="amt">${rupees(p.pricePaise * imc[p.spinId])}</span></div>`).join('')}<button class="more" data-go="im">+ Add more items</button></div>
    <h4 class="bh">Bill Details</h4><div class="box">${b.lines.map((l) => `<div class="bl"><span>${esc(l.label)}</span><span>${esc(l.value)}</span></div>`).join('')}<div class="bl tot"><span>To Pay</span><span>${rupees(b.toPayPaise)}</span></div></div></div>
    <div class="paybar"><span class="pu"><small>PAY USING</small><b>UPI · student@okbank</b></span><button class="go" data-act="pay-im">Pay ${rupees(b.toPayPaise)}</button></div></div>`);
}
act('im', (el) => { const id = el.dataset.id!, q = Math.max(0, Math.min(10, (imc[id] ?? 0) + Number(el.dataset.d))); if (q) imc[id] = q; else delete imc[id]; saveIm(); go(page); });
act('pay-im', () => payRegular(async () => { imNow = await imBill(imc); return { pricing: { toPayPaise: imNow.bill.toPayPaise } }; }, () => { imc = {}; saveIm(); }, 'im'));
route('im', renderInstamart);
route('imcart', renderImCart);

route('sr', renderSwiggyRestaurant);
route('scart', renderSwiggyCart);
route('strack', renderSwiggyTrack);
const bump = (d: number) => (el: HTMLElement) => { const rid = page.startsWith('sr/') ? page.slice(3) : scart?.restaurantId; if (rid) { sadd(rid, el.dataset.id!, d); go(page); } };
act('sinc', bump(1)); act('sdec', bump(-1));
act('pay-swiggy', () => payRegular(async () => swCart!, () => { scart = null; saveScart(); }));
