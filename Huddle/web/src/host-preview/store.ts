/** The student's world: the runs open on each lane, the cart, and their orders. All of it from the API. */
import { api, arch, at, DEMO, NAME, rupees, toast } from './core';
import type { Dish, Lane } from './understand';

export interface MenuItem { id: string; name: string; category: string; pricePaise: number; mrpPaise: number | null; kitchenId: string; kitchenName: string; kitchenType: string; featured: boolean; isLight: boolean; unavailable: string | null }
export interface Slot { at: string; endsAt: string; cap: number; left: number }
export interface Run { id: string; name: string; lane: Lane; placesLeft: number; menu: MenuItem[]; slots: Slot[] | null; pickupPoints: { id: string; name: string; kitchenId: string | null }[] }
export interface Timetable { opens: string; lock: string; sealed: string; desk: string; ready: string; end: string; lastBite: string }
export interface Me { name: string; phone: string; pickupPoint: { id: string; name: string } | null }
interface SwMatch { restaurantId: string; restaurantName: string; itemId: string; pricePaise: number }

/** The three ways to order ahead. They differ in where you will be, so that is what they are called. */
export const WAY: Record<Lane, { where: string; verb: string; tag: string; carry: string; fee: string; icon: string }> = {
  L2: { where: 'In my hostel', verb: 'Delivered to your hostel', tag: 'DELIVERY', carry: 'One Swiggy bike for the whole hostel', fee: '₹4–15', icon: '<svg viewBox="0 0 24 24"><path d="M4 21V9l8-6 8 6v12h-6v-6h-4v6z"/></svg>' },
  L1: { where: 'Between classes', verb: 'Pick up at the canteen', tag: 'PICKUP', carry: 'No rider: it waits on the shelf', fee: '₹1–5', icon: '<svg viewBox="0 0 24 24"><path d="M4 8h13v2h2a3 3 0 0 1 0 6h-2.2A5 5 0 0 1 12 20H9a5 5 0 0 1-5-5zm13 4v2h2a1 1 0 0 0 0-2zM7 3h2v3H7zm4 0h2v3h-2z"/></svg>' },
  L3: { where: 'Going out', verb: 'Eat at the restaurant', tag: 'WALK IN', carry: 'No rider: ready as you arrive', fee: '₹0', icon: '<svg viewBox="0 0 24 24"><path d="M7 2v9a2 2 0 0 0 2 2v9h2v-9a2 2 0 0 0 2-2V2h-2v6h-1V2H9v6H8V2zm10 0c-2 0-3 2-3 5v6h2v9h2V2z"/></svg>' },
};
export const LANES: Lane[] = ['L2', 'L1', 'L3'];
/** What the plate rule did to a night run. For the person showing the prototype; students never see it. */
export interface Plate { mode: 'replace' | 'alongside' | 'usual'; served: string[]; menuFactor: number; weekday: number; hidden: { name: string; why: 'same_dish' | 'dinner_is_covered' | 'vending_machine' }[] }
export interface LaneInfo { enabled: boolean; run: Run | null; tt: Timetable | null; trigger: string | null; plate: Plate | null }
export const lanes: Record<Lane, LaneInfo> = { L1: blank(), L2: blank(), L3: blank() };
function blank(): LaneInfo { return { enabled: true, run: null, tt: null, trigger: null, plate: null }; }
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

/** A run to order from on this lane. A prototype never says "come back later". */
export async function loadLane(l: Lane, runId: string | null = cart.lane === l ? cart.runId : null, fresh = false) {
  const r = await api<{ enabled: boolean; runId: string | null; timetable: Timetable | null; trigger: string | null; plate: Plate | null }>(`${DEMO}/open-run`, 'POST', { lane: l, ...(runId ? { runId } : l === 'L2' && S.night ? { weekday: S.night } : {}), ...(fresh ? { fresh } : {}) });
  const run = r.runId ? await fetch(`/runs/${r.runId}`).then((x) => x.json()) as Run : null;
  lanes[l] = { enabled: r.enabled, run, tt: r.timetable, trigger: r.trigger, plate: r.plate };
  if (cart.lane === l && cart.runId && cart.runId !== r.runId) clearCart();
  if (l !== 'L2' || !run) return;
  try {
    const c = await api<{ dishes: { menuItemId: string; swiggy: SwMatch & { inStock: boolean } | null }[] }>(`/me/swiggy/compare/${run.id}?addressId=${ADDRESS}`);
    swMap.clear();
    c.dishes.forEach((d) => d.swiggy?.inStock && swMap.set(d.menuItemId, d.swiggy));
    arch.flow(['app-api', 'api-sw'], `${NAME} → Swiggy MCP`, "Swiggy's own prices for the same dishes");
  } catch { /* Swiggy MCP off: no comparison is shown, rather than a made-up one */ }
}
export const dishes = (l: Lane) => (lanes[l].run?.menu ?? []).filter((m) => !m.unavailable && m.kitchenType !== 'instamart');
export const extras = (l: Lane) => (lanes[l].run?.menu ?? []).filter((m) => !m.unavailable && m.kitchenType === 'instamart');
export const findItem = (id: string) => { for (const l of LANES) { const m = lanes[l].run?.menu.find((x) => x.id === id); if (m) return { m, lane: l }; } return null; };
/** Nothing full on the menu tonight: the college's own dinner is the dinner. */
export const sidesOnly = (l: Lane) => l === 'L2' && lanes.L2.plate?.mode === 'alongside';
export const allDishes = (): Dish[] => LANES.flatMap((l) => [...dishes(l), ...extras(l)].map((m) => ({ id: m.id, name: m.name, category: m.category, pricePaise: m.pricePaise, isLight: m.isLight, lane: l })));
/** The dish the run leads with: what the trigger message named first. */
export function lead(l: Lane) {
  const d = dishes(l);
  const said = lanes[l].trigger ? d.find((m) => lanes[l].trigger!.includes(`${m.name} `)) : undefined;
  return said ?? d.find((m) => m.featured && m.category === 'meal') ?? d.find((m) => m.category === (l === 'L1' ? 'snack' : 'meal')) ?? d[0];
}
export const pointFor = (l: Lane, kitchenId?: string) => (l === 'L2' ? me?.pickupPoint : lanes[l].run?.pickupPoints.find((p) => p.kitchenId === kitchenId) ?? lanes[l].run?.pickupPoints[0]) ?? null;
/** "Tonight", "Tomorrow" or the weekday the run really is on. */
export function day(l: Lane) {
  const t = lanes[l].tt; if (!t) return '';
  const d = (x: Date) => x.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const r = new Date(t.ready), now = new Date();
  if (d(r) === d(now)) return l === 'L2' ? 'Tonight' : 'Today';
  if (d(r) === d(new Date(+now + 86_400_000))) return l === 'L2' ? 'Tomorrow night' : 'Tomorrow';
  return r.toLocaleDateString('en-IN', { weekday: 'long', timeZone: 'Asia/Kolkata' });
}
export const readyTime = (l: Lane) => (lanes[l].tt ? at(lanes[l].tt!.ready) : '');
export const lockTime = (l: Lane) => (lanes[l].tt ? at(lanes[l].tt!.lock) : '');

// ---------- cart: one lane, one kitchen ----------
export interface Cart { lane: Lane; runId: string | null; kitchenId: string | null; lines: Record<string, number>; slot: string | null; now: boolean; code: string | null; credit: boolean }
const none = (): Cart => ({ lane: 'L2', runId: null, kitchenId: null, lines: {}, slot: null, now: false, code: null, credit: true });
export let cart: Cart = { ...none(), ...JSON.parse(sessionStorage.getItem('huddle.cart') ?? '{}') };
export const saveCart = () => sessionStorage.setItem('huddle.cart', JSON.stringify(cart));
export function clearCart() { cart = none(); saveCart(); }
export const cartLines = () => Object.entries(cart.lines).map(([id, q]) => ({ m: findItem(id)?.m as MenuItem, q })).filter((l) => l.m);
export const cartCount = () => Object.values(cart.lines).reduce((a, q) => a + q, 0);
export function add(id: string, d: number) {
  const f = findItem(id); if (!f) return;
  const { m, lane } = f, extra = m.kitchenType === 'instamart', main = cartLines().find((x) => x.m.kitchenType !== 'instamart');
  if (cart.lane !== lane && cartCount()) { clearCart(); toast(`New cart: ${WAY[lane].verb.toLowerCase()}`); }
  if (!extra && main && main.m.kitchenId !== m.kitchenId) {
    if (d < 0) return;
    for (const x of cartLines()) if (x.m.kitchenType !== 'instamart') delete cart.lines[x.m.id];
    toast(`One kitchen per bag: now ${m.kitchenName}`);
  }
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
export interface Live { status: string; lane: Lane; bagCode: string; bags: number; readySent: boolean }
export interface Paid { totalPaise: number; feePaise: number; onDemandFeePaise: number; regularPaise: number | null }
interface Saved { lane: Lane; /** Which night's dinner is being shown, 1 = Monday. 0: the next run, whatever is for dinner. */ night: number; orders: Partial<Record<Lane, string>>; paid: Partial<Record<Lane, Paid>>; times: Partial<Record<Lane, Timetable>>; seen: string[]; bite: string | null;
  /** What the kitchen has ticked off, by run sheet. */ kit: Record<string, { cooked: string[]; sealed: string[] }>;
  /** The partner's trip, once accepted. */ trip: { id: string; step: 'go' | 'scan' | 'ride' | 'photo'; got: string[] } | null }
const fresh = (): Saved => ({ lane: 'L2', night: 0, orders: {}, paid: {}, times: {}, seen: [], bite: null, kit: {}, trip: null });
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
