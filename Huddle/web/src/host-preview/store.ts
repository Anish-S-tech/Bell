/** The student's world: the runs open on each lane, the cart, and their orders. All of it from the API. */
import { api, ApiError, arch, at, DEMO, NAME, plus, rupees } from './core';
import type { Dish, Lane } from './understand';

export interface MenuItem { id: string; name: string; category: string; pricePaise: number; mrpPaise: number | null; kitchenId: string; kitchenName: string; kitchenType: string; featured: boolean; isLight: boolean; unavailable: string | null }
export interface Slot { at: string; endsAt: string; cap: number; left: number }
/** Who cooks, and where: in which block of the college, or how far outside it. */
export interface Place { id: string; name: string; type: string; inside: boolean; block: string | null; km: number | null }
/** One departure of the day: a bike to the hostel, or a break at the counter. */
export interface Batch { id: string; name: string; kind: 'fixed' | 'menu' | 'extra' | 'group'; readyAt: string; orderBy: string; ordered: number; capacity: number; full: boolean; bikes: number }
export interface Run { id: string; name: string; kind: Batch['kind']; places: Place[]; lane: Lane; placesLeft: number; menu: MenuItem[]; slots: Slot[] | null; pickupPoints: { id: string; name: string; womenOnly: boolean; kitchenId: string | null }[] }
export interface Timetable { opens: string; lock: string; sealed: string; desk: string; ready: string; end: string; lastBite: string }
export interface Me { name: string; phone: string; pickupPoint: { id: string; name: string } | null }
interface SwMatch { restaurantId: string; restaurantName: string; itemId: string; pricePaise: number }

/** The three ways to order ahead. They differ in where you will be, so that is what they are called. */
export const WAY: Record<Lane, { where: string; verb: string; tag: string; carry: string; fee: string; icon: string }> = {
  L2: { where: 'In my hostel', verb: 'Delivered to your hostel', tag: 'DELIVERY', carry: 'One Swiggy bike for the whole hostel', fee: '₹4–15', icon: '<svg viewBox="0 0 24 24"><path d="M4 21V9l8-6 8 6v12h-6v-6h-4v6z"/></svg>' },
  L1: { where: 'Between classes', verb: 'Pick up inside college', tag: 'PICKUP', carry: 'No rider: it waits on the shelf', fee: '₹1–5', icon: '<svg viewBox="0 0 24 24"><path d="M4 8h13v2h2a3 3 0 0 1 0 6h-2.2A5 5 0 0 1 12 20H9a5 5 0 0 1-5-5zm13 4v2h2a1 1 0 0 0 0-2zM7 3h2v3H7zm4 0h2v3h-2z"/></svg>' },
  L3: { where: 'Going out', verb: 'Eat at the restaurant', tag: 'WALK IN', carry: 'No rider: ready as you arrive', fee: '₹0', icon: '<svg viewBox="0 0 24 24"><path d="M7 2v9a2 2 0 0 0 2 2v9h2v-9a2 2 0 0 0 2-2V2h-2v6h-1V2H9v6H8V2zm10 0c-2 0-3 2-3 5v6h2v9h2V2z"/></svg>' },
};
export const LANES: Lane[] = ['L2', 'L1', 'L3'];
/** What the plate rule did to a night run. For the person showing the prototype; students never see it. */
export interface Plate { mode: 'replace' | 'alongside' | 'usual'; served: string[]; menuFactor: number; weekday: number; hidden: { name: string; why: 'same_dish' | 'dinner_is_covered' | 'vending_machine' }[] }
export interface LaneInfo { enabled: boolean; run: Run | null; tt: Timetable | null; trigger: string | null; plate: Plate | null; batches: Batch[] }
export const lanes: Record<Lane, LaneInfo> = { L1: blank(), L2: blank(), L3: blank() };
function blank(): LaneInfo { return { enabled: true, run: null, tt: null, trigger: null, plate: null, batches: [] }; }
/** The college's dinners this week. */
export let week: { weekday: number; dishes: string; mode: Plate['mode'] }[] = [];
export const loadWeek = async () => { week = (await api<{ days: typeof week }>(`${DEMO}/mess-week`)).days; };
export let me: Me | null = null;
/** The student's own choice of Swiggy address. Empty while Swiggy is not connected: then nothing is compared. */
export let ADDRESS = '';
export const loadMe = async () => {
  const [m, a] = await Promise.all([api<Me>('/me'), api<{ addresses: { id: string }[]; defaultAddressId: string | null }>('/me/swiggy/addresses').catch(() => null)]);
  me = m; ADDRESS = a?.defaultAddressId ?? a?.addresses[0]?.id ?? '';
};
export const desk = () => me?.pickupPoint?.name ?? 'Hostel desk';
export const nonVeg = (n: string) => /chicken|egg|mutton|fish/i.test(n);

const swMap = new Map<string, SwMatch>(); // a dish on tonight's run → the same dish on Swiggy right now
export const onSwiggy = (id: string) => swMap.get(id);
/** Settles when the comparison with Swiggy is in. Menus do not wait for it; the cart does. */
export let compared: Promise<void> = Promise.resolve();
let onCompared: () => void = () => undefined;
export const whenCompared = (f: () => void) => { onCompared = f; };

/** A run to order from on this lane. A prototype never says "come back later". */
export async function loadLane(l: Lane, runId: string | null = cart.lane === l ? cart.runId : null, fresh = false) {
  const r = await api<{ enabled: boolean; runId: string | null; timetable: Timetable | null; trigger: string | null; plate: Plate | null }>(`${DEMO}/open-run`, 'POST', { lane: l, ...(runId ? { runId } : l === 'L2' && S.night ? { weekday: S.night } : {}), ...(fresh ? { fresh } : {}) });
  const [run, batches] = r.runId ? await Promise.all([fetch(`/runs/${r.runId}`).then((x) => x.json()) as Promise<Run>, fetch(`/runs/${r.runId}/batches`).then((x) => x.json()).catch(() => []) as Promise<Batch[]>]) : [null, []];
  lanes[l] = { enabled: r.enabled, run, tt: r.timetable, trigger: r.trigger, plate: r.plate, batches };
  // The cart moves to the run that is open now; only what that run does not sell is left behind.
  if (cart.lane === l && cart.runId && cart.runId !== r.runId) {
    if (!run) clearCart(); else { cart.runId = run.id; cart.code = null; cart.slot = null; for (const id of Object.keys(cart.lines)) if (!run.menu.some((m) => m.id === id && !m.unavailable)) delete cart.lines[id]; if (!cartCount()) clearCart(); saveCart(); }
  }
  if (l === 'L2' && run) { compared = compare(run); void compared.then(onCompared); }
}
/** Reasons that mean "that run has moved on", not "you did something wrong". */
const MOVED = ['run_closed', 'run_full', 'kitchen_full', 'slot_full', 'bad_slot', 'not_found'];
/** Does something on this lane's run; if that run has closed or filled meanwhile, does it on the next one. Nobody is told to come back later. */
export async function onRun<T>(l: Lane, f: () => Promise<T>): Promise<T> {
  try { return await f(); } catch (e) { if (!(e instanceof ApiError) || !MOVED.includes(e.code)) throw e; await loadLane(l, null); return f(); }
}
async function compare(run: Run) {
  try {
    const c = await api<{ dishes: { menuItemId: string; swiggy: SwMatch & { inStock: boolean } | null }[] }>(`/me/swiggy/compare/${run.id}?addressId=${ADDRESS}`);
    swMap.clear();
    c.dishes.forEach((d) => d.swiggy?.inStock && swMap.set(d.menuItemId, d.swiggy));
    arch.flow(['app-api', 'api-sw'], `${NAME} → Swiggy MCP`, "Swiggy's own prices for the same dishes");
  } catch { /* Swiggy MCP off: no comparison is shown, rather than a made-up one */ }
}
export const dishes = (l: Lane) => (lanes[l].run?.menu ?? []).filter((m) => !m.unavailable && m.kitchenType !== 'instamart');
export const extras = (l: Lane) => (lanes[l].run?.menu ?? []).filter((m) => !m.unavailable && m.kitchenType === 'instamart');
/** The same dish can be on two lanes (biryani rides to the hostel, and is eaten at the restaurant): `first` says which is meant. */
export const findItem = (id: string, first?: Lane) => { for (const l of first ? [first, ...LANES.filter((x) => x !== first)] : LANES) { const m = lanes[l].run?.menu.find((x) => x.id === id); if (m) return { m, lane: l }; } return null; };
/** Nothing full on the menu tonight: the college's own dinner is the dinner. */
export const sidesOnly = (l: Lane) => l === 'L2' && lanes.L2.plate?.mode === 'alongside';
export const allDishes = (): Dish[] => LANES.flatMap((l) => [...dishes(l), ...extras(l)].map((m) => ({ id: m.id, name: m.name, category: m.category, pricePaise: m.pricePaise, isLight: m.isLight, lane: l })));
/** The dish the run leads with: what the trigger message named first. */
export function lead(l: Lane) {
  const d = dishes(l);
  const said = lanes[l].trigger ? d.find((m) => lanes[l].trigger!.includes(`${m.name} `)) : undefined;
  return said ?? d.find((m) => m.featured && m.category === 'meal') ?? d.find((m) => m.category === (l === 'L1' ? 'snack' : 'meal')) ?? d[0];
}
/** How often this student, and the whole college, ordered each dish. Counted from real orders. */
const taste = { mine: new Map<string, number>(), all: new Map<string, number>() };
export const loadTaste = async () => {
  const t = await api<Record<'mine' | 'popular', { menuItemId: string; orders: number }[]>>('/me/taste');
  taste.mine = new Map(t.mine.map((x) => [x.menuItemId, x.orders])); taste.all = new Map(t.popular.map((x) => [x.menuItemId, x.orders]));
};
export const myTimes = (id: string) => taste.mine.get(id) ?? 0;
export const orderedBy = (id: string) => taste.all.get(id) ?? 0;
export const byOrders = (a: MenuItem, b: MenuItem) => orderedBy(b.id) - orderedBy(a.id) || +b.featured - +a.featured;
export const pointFor = (l: Lane, kitchenId?: string) => (l === 'L2' ? me?.pickupPoint : lanes[l].run?.pickupPoints.find((p) => p.kitchenId === kitchenId) ?? lanes[l].run?.pickupPoints[0]) ?? null;
/** Where a kitchen is: inside the college or outside it, which block, how far. */
export const placeOf = (kitchenId: string) => { for (const l of LANES) { const p = lanes[l].run?.places?.find((x) => x.id === kitchenId); if (p) return p; } return null; };
/** The prototype's phone lives on the run's own day, whatever day and hour it is being shown. */
export const day = (l: Lane) => (lanes[l].tt ? (l === 'L2' ? 'Tonight' : 'Today') : '');
/** The time on the student's phone while choosing: early evening for the hostel, just before the break, about lunch when going out. */
export const phoneNow = (l: Lane, tt = lanes[l].tt) => (!tt ? null : l === 'L2' ? new Date(tt.opens) : plus(tt.lock, l === 'L1' ? -2 : -15));
/** Minutes from now, on the student's phone. */
export const inMin = (l: Lane, t: string) => Math.max(1, Math.round((+new Date(t) - +(phoneNow(l) ?? new Date(t))) / 60_000));
/** When it is in your hands, in the fewest words. */
export const when = (l: Lane) => (!lanes[l].tt ? '' : l === 'L2' ? at(lanes[l].tt!.ready) : l === 'L1' ? `${inMin(l, lanes[l].tt!.ready)} min` : 'Any time');
export const readyTime = (l: Lane) => (lanes[l].tt ? at(lanes[l].tt!.ready) : '');
export const lockTime = (l: Lane) => (lanes[l].tt ? at(lanes[l].tt!.lock) : '');

// ---------- things that go together, ordered in one tap ----------
export interface Combo { key: string; lane: Lane; items: MenuItem[]; pricePaise: number }
const PAIRS: Record<Lane, [RegExp, RegExp][]> = {
  L2: [[/^chicken biryani/i, /^energy/i], [/^veg biryani/i, /^masala buttermilk/i], [/^egg roll/i, /^iced coffee/i], [/^chicken 65 \(side/i, /^energy/i], [/^gulab/i, /^iced coffee/i]],
  L1: [[/^samosa/i, /^tea/i], [/^masala puff/i, /^filter coffee/i], [/^veg sandwich/i, /^lemon/i], [/^idli/i, /^sukku/i], [/^parotta/i, /^sukku/i], [/^egg puff/i, /^cold coffee/i], [/^chicken sandwich/i, /^cold coffee/i]],
  L3: [[/^chicken biryani/i, /^chicken 65/i]],
};
export function combos(l: Lane): Combo[] {
  const all = [...dishes(l), ...extras(l)];
  return PAIRS[l].map(([a, b]) => [all.find((m) => a.test(m.name)), all.find((m) => b.test(m.name))]).filter((p): p is MenuItem[] => !!p[0] && !!p[1] && (l === 'L2' || p[0].kitchenId === p[1].kitchenId))
    .slice(0, 3).map((items) => ({ key: `${lanes[l].run!.id}:${items.map((m) => m.id).join('+')}`, lane: l, items, pricePaise: items.reduce((a, m) => a + m.pricePaise, 0) }));
}

// ---------- cart: one lane, one kitchen ----------
export interface Cart { lane: Lane; runId: string | null; kitchenId: string | null; lines: Record<string, number>; slot: string | null; now: boolean; code: string | null; credit: boolean }
const none = (): Cart => ({ lane: 'L2', runId: null, kitchenId: null, lines: {}, slot: null, now: false, code: null, credit: true });
export let cart: Cart = { ...none(), ...JSON.parse(sessionStorage.getItem('huddle.cart') ?? '{}') };
export const saveCart = () => sessionStorage.setItem('huddle.cart', JSON.stringify(cart));
export function clearCart() { cart = none(); saveCart(); }
export const cartLines = () => Object.entries(cart.lines).map(([id, q]) => ({ m: findItem(id, cart.lane)?.m as MenuItem, q })).filter((l) => l.m);
export const cartCount = () => Object.values(cart.lines).reduce((a, q) => a + q, 0);
/** What would have to leave the cart for this dish to go in: another place's order, or another restaurant's dishes. */
export function clash(id: string, l: Lane): { from: string; why: 'place' | 'kitchen' } | null {
  const f = findItem(id, l), main = cartLines().find((x) => x.m.kitchenType !== 'instamart'); if (!f || !cartCount()) return null;
  if (cart.lane !== f.lane) return { from: WAY[cart.lane].verb.toLowerCase(), why: 'place' };
  return f.m.kitchenType !== 'instamart' && main && main.m.kitchenId !== f.m.kitchenId ? { from: main.m.kitchenName, why: 'kitchen' } : null;
}
/** Puts the cart back as it was. */
export function restoreCart(c: string) { cart = JSON.parse(c) as Cart; saveCart(); }
export function add(id: string, d: number, l: Lane = cart.lane) {
  const f = findItem(id, l); if (!f) return;
  const { lane } = f, c = clash(id, l);
  if (c && d < 0) return;
  if (c?.why === 'place') clearCart();
  if (c?.why === 'kitchen') for (const x of cartLines()) if (x.m.kitchenType !== 'instamart') delete cart.lines[x.m.id];
  cart.lane = lane; cart.runId = lanes[lane].run!.id;
  const q = Math.max(0, Math.min(10, (cart.lines[id] ?? 0) + d));
  if (q) cart.lines[id] = q; else delete cart.lines[id];
  // One restaurant and anything from Instamart, or Instamart on its own. A group link belongs to one kitchen.
  const left = cartLines(), k = (left.find((x) => x.m.kitchenType !== 'instamart') ?? left[0])?.m.kitchenId ?? null;
  if (!k) clearCart(); else { if (k !== cart.kitchenId) cart.code = null; cart.kitchenId = k; }
  saveCart();
}
export const orderBody = () => ({
  runId: cart.runId, handoverPointId: pointFor(cart.lane, cart.kitchenId ?? undefined)?.id,
  items: cartLines().map((l) => ({ menuItemId: l.m.id, quantity: l.q })),
  ...(cart.code ? { shareLinkCode: cart.code } : {}), ...(cart.slot ? { slotAt: cart.slot } : {}), ...(cart.credit ? { useCredits: true } : {}),
});

// ---------- orders ----------
export interface Live { status: string; runId: string; lane: Lane; bagCode: string; bags: number; readySent: boolean }
export interface Paid { totalPaise: number; feePaise: number; onDemandFeePaise: number; regularPaise: number | null }
interface Saved { lane: Lane; /** Which night's dinner is being shown, 1 = Monday. 0: the next run, whatever is for dinner. */ night: number; orders: Partial<Record<Lane, string>>; paid: Partial<Record<Lane, Paid>>; times: Partial<Record<Lane, Timetable>>; seen: string[]; bite: string | null;
  /** What the kitchen has ticked off, by run sheet. */ kit: Record<string, { cooked: string[]; sealed: string[] }>;
  /** The partner's trip, once accepted. */ trip: { id: string; step: 'go' | 'scan' | 'ride' | 'photo'; got: string[] } | null;
  /** The group's own bike this order is on, until it is sent or joins the hostel's. */ own: { code: string; order: string } | null }
const fresh = (): Saved => ({ lane: 'L2', night: 0, orders: {}, paid: {}, times: {}, seen: [], bite: null, kit: {}, trip: null, own: null });
export let S: Saved = { ...fresh(), ...JSON.parse(sessionStorage.getItem('huddle.s') ?? '{}') };
export const save = () => sessionStorage.setItem('huddle.s', JSON.stringify(S));
export const live: Partial<Record<Lane, Live>> = {};
export const ENDED = ['collected', 'refunded', 'expired', 'cancelled', 'last_bite'];
export const isLive = (l: Lane) => !!S.orders[l] && !!live[l] && !ENDED.includes(live[l]!.status);
/** The order the student is waiting for, if any: the lane in view first. */
export const current = () => [S.lane, ...LANES].find((l) => isLive(l)) ?? null;
/** Marks a piece of the plan as seen working. */
export function seen(id: string) { if (!S.seen.includes(id)) { S.seen.push(id); save(); } }
export function startOver() { S = fresh(); save(); clearCart(); for (const l of LANES) delete live[l]; }
export function statusLine(s: string, lane: Lane, ready: boolean) {
  const there = lane === 'L2' ? 'at the desk' : lane === 'L1' ? 'on the shelf' : 'at the counter';
  return ({ pending_payment: 'Waiting for payment', open: 'Order placed', locked: 'Being cooked', packed: 'Packed and sealed', in_transit: 'On the way', at_handover: ready ? `Ready ${there}` : `Just reached: ${there}`, collected: 'Collected', cancelled: 'Cancelled', expired: 'Expired, not paid', refunded: 'Cancelled, refunded', last_bite: 'Went to Last-Bite' } as Record<string, string>)[s] ?? s.replace('_', ' ');
}
export const money = rupees;
