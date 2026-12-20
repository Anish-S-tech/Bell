/**
 * Swiggy's documented payloads (mcp.swiggy.com/builders/docs/reference) turned into the small
 * shapes Bell's screens use. Every field name Bell relies on is read here and nowhere else, so a
 * change at Swiggy is a change to this file. Pure functions, unit-tested. `any` in, typed out.
 */

// ---- small readers ----
/** Swiggy's prices are rupees, as numbers or as text ("₹1,249.50", "FREE"); Bell works in paise. */
export function toPaise(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v * 100) : null;
  if (typeof v !== 'string') return null;
  if (/^\s*free\s*$/i.test(v)) return 0;
  const m = /(-)?\s*(?:₹|rs\.?|inr)?\s*(-)?\s*(\d[\d,]*(?:\.\d+)?)/i.exec(v);
  return m ? Math.round(Number(m[3].replace(/,/g, '')) * 100) * (m[1] || m[2] ? -1 : 1) : null;
}
const text = (v: unknown): string | null => (v == null || v === '' ? null : String(v));
const num = (v: unknown): number | null => { const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(/\d+(\.\d+)?/.exec(v)?.[0] ?? NaN) : NaN; return Number.isFinite(n) ? n : null; };
const list = (v: unknown): any[] => (Array.isArray(v) ? v : []);
/** Menus say inStock as 1 or 0, carts as true or false. Missing means nobody said it is out. */
const stocked = (v: unknown) => v == null || v === true || Number(v) > 0;
const yes = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true';
const minutesIn = (v: unknown) => { const m = /(\d+)(?:\s*-\s*(\d+))?\s*min/i.exec(String(v ?? '')); return m ? Number(m[2] ?? m[1]) : null; };
/** Only web links are ever put on a button. */
const webUrl = (v: unknown) => { try { const u = new URL(String(v)); return u.protocol === 'https:' || (u.protocol === 'http:' && u.hostname === 'localhost') ? u.href : null; } catch { return null; } };

export type OrderStage = 'PENDING_PAYMENT' | 'CONFIRMED' | 'PREPARING' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED';
const DONE = new Set(['DELIVERED', 'CANCELLED']);
/** Swiggy describes progress in free text. The first text that says something clear decides. */
export function stageOf(...said: unknown[]): OrderStage | null {
  for (const s of said) {
    const t = String(s ?? '').replace(/[_-]+/g, ' ').toLowerCase();
    if (/cancel|reject|refund|\bfail/.test(t)) return 'CANCELLED';
    if (/(pending|awaiting|waiting for) payment|payment pending/.test(t)) return 'PENDING_PAYMENT';
    if (/\bdelivered\b/.test(t) && !/\b(to|will|be|not|yet)\b/.test(t)) return 'DELIVERED';
    if (/out for delivery|on (the|its|your) way|picked up|arriving|reached|nearby/.test(t)) return 'OUT_FOR_DELIVERY';
    if (/prepar|pack(ed|ing)|cook|being made/.test(t)) return 'PREPARING';
    if (/confirm|accept|placed|received/.test(t)) return 'CONFIRMED';
  }
  return null;
}

// ---- addresses ----
export interface SwiggyAddress { id: string; label: string; line: string }
export const addressView = (a: any): SwiggyAddress => ({ id: String(a.id), label: String(a.addressTag || a.addressCategory || 'Address'), line: String(a.addressLine ?? '') });

// ---- food: restaurants and dishes ----
export interface SwiggyRestaurantCard {
  id: string; name: string; cuisines: string[]; rating: number | null; ratings: string | null;
  etaMinutes: number | null; etaRange: string | null; costForTwo: string | null; distanceKm: number | null;
  offer: string | null; imageUrl: string | null; veg: boolean;
}
export const restaurantCard = (r: any): SwiggyRestaurantCard => ({
  id: String(r.id), name: String(r.name ?? ''), cuisines: list(r.cuisines).slice(0, 3).map(String), rating: num(r.avgRating), ratings: text(r.totalRatings),
  etaMinutes: num(r.deliveryTimeMinutes), etaRange: text(r.deliveryTimeRange), costForTwo: text(r.costForTwo), distanceKm: num(r.distanceKm),
  offer: text(r.offer), imageUrl: webUrl(r.imageUrl), veg: yes(r.veg),
});
/** Restaurants that can take an order now. Swiggy marks the others CLOSED or UNAVAILABLE. */
export const openRestaurants = (d: any): SwiggyRestaurantCard[] => list(d.restaurants).filter((r) => r.id != null && (r.availabilityStatus ?? 'OPEN') === 'OPEN').map(restaurantCard);

export interface SwiggyMenuItem { id: string; name: string; description: string | null; pricePaise: number | null; veg: boolean; inStock: boolean; bestseller: boolean; imageUrl: string | null; customisable: boolean }
/** A dish on a menu (`id`) or in search results (`menu_item_id`). */
export const menuItem = (i: any): SwiggyMenuItem => ({
  id: String(i.menu_item_id ?? i.id), name: String(i.name ?? ''), description: text(i.description), pricePaise: toPaise(i.price),
  veg: yes(i.isVeg), inStock: stocked(i.inStock), bestseller: yes(i.isBestseller), imageUrl: webUrl(i.imageUrl),
  // Sizes and add-ons need choices Bell does not show; the student picks them in Swiggy.
  customisable: !!(i.hasVariants || i.hasAddons || list(i.variations).length || list(i.variantsV2).length),
});
export interface SwiggyDish extends SwiggyMenuItem { restaurant: { id: string; name: string } }
export const searchedDishes = (d: any): SwiggyDish[] => list(d.items)
  .filter((i) => i.menu_item_id != null && i.restaurant_id != null)
  .map((i) => ({ ...menuItem(i), restaurant: { id: String(i.restaurant_id), name: String(i.restaurant_name ?? '') } }));

export function menuView(d: any, restaurantId: string) {
  const r = d.restaurant ?? {};
  const flat = (cats: any[]): any[] => cats.flatMap((c) => (c.subcategories ? flat(list(c.subcategories)).map((s) => ({ ...s, title: `${c.title} · ${s.title}` })) : [c]));
  const cats = flat(list(d.categories));
  return {
    restaurant: { id: String(r.id ?? restaurantId), name: String(r.name ?? ''), area: text(r.areaName), isOpen: r.isOpen !== false, eta: text(r.slaString) ?? (r.deliveryTime != null ? `${r.deliveryTime} mins` : null), rating: text(r.avgRatingString ?? r.avgRating), costForTwo: text(r.costForTwoMessage) },
    categories: cats.map((c) => ({ title: String(c.title ?? ''), items: list(c.items).filter((i) => i.id != null).map(menuItem) })).filter((c) => c.items.length),
    /** Swiggy lists only the first dishes of a long category; the rest are found by search. */
    truncated: cats.some((c) => c.hasMoreItems),
    hasMore: !!d.hasMore,
  };
}

// ---- food: coupons and cart ----
export interface SwiggyCoupon { code: string; description: string; applicable: boolean }
export const coupons = (d: any): SwiggyCoupon[] => list(d.coupon_sections).flatMap((s) => list(s.coupons)).filter((c) => c.id)
  .map((c) => ({ code: String(c.id), description: String(c.title || c.subtitle || c.description || ''), applicable: c.applicable !== false }))
  .sort((a, b) => Number(b.applicable) - Number(a.applicable));

export interface SwiggyCart {
  empty: boolean;
  restaurant: { id: string | null; name: string | null } | null;
  items: { menuItemId: string | null; name: string; quantity: number; totalPaise: number | null; veg: boolean | null }[];
  pricing: { itemTotalPaise: number | null; deliveryPaise: number | null; deliveryStrikeoffPaise: number | null; taxesAndChargesPaise: number | null; couponDiscountPaise: number | null; toPayPaise: number | null };
  couponApplied: string | null;
}
export function foodCart(d: any): SwiggyCart {
  const c = d?.data ?? d ?? {}; // the cart sits one level down, beside addressId and paymentOptions
  const items = list(c.items).map((i) => ({ menuItemId: text(i.menu_item_id), name: String(i.name ?? ''), quantity: Number(i.quantity ?? 1), totalPaise: toPaise(i.final_price ?? i.total ?? i.subtotal), veg: i.is_veg == null ? null : yes(i.is_veg) }));
  const p = c.pricing ?? {};
  const discount = toPaise(c.offers?.coupon_discount) ?? 0;
  return {
    empty: items.length === 0,
    restaurant: c.restaurant ? { id: text(c.restaurant.id), name: text(c.restaurant.name) } : null,
    items,
    pricing: {
      itemTotalPaise: toPaise(p.item_total), deliveryPaise: toPaise(p.delivery_charge), deliveryStrikeoffPaise: toPaise(p.delivery_charge_strikeoff),
      taxesAndChargesPaise: toPaise(p.taxes_and_charges), couponDiscountPaise: discount, toPayPaise: toPaise(p.to_pay),
    },
    // Swiggy names a suggested coupon here too. It is applied only when it takes money off.
    couponApplied: discount > 0 ? text(c.offers?.coupon_applied) : null,
  };
}
/** Swiggy accepted the update but could not take a dish as asked. */
export const cartProblem = (d: any) => text(d?.data?.modifier_issue ?? d?.modifier_issue);

// ---- food and Instamart: orders ----
export interface SwiggyOrderCard {
  orderId: string; restaurantName: string | null; items: { name: string; quantity: number }[]; toPayPaise: number | null;
  status: string; statusMessage: string | null; etaMinutes: number | null; placedAt: string | null; active: boolean;
}
/** "2 x Masala Dosa, Filter Coffee x 1" → dishes. */
export function orderedItems(s: unknown): { name: string; quantity: number }[] {
  return String(s ?? '').split(/[,\n;]/).map((p) => p.trim()).filter(Boolean).map((p) => {
    const front = /^(\d+)\s*[x×]\s*(.+)$/i.exec(p); const back = /^(.+?)\s*[x×]\s*(\d+)$/i.exec(p);
    return front ? { name: front[2], quantity: Number(front[1]) } : back ? { name: back[1], quantity: Number(back[2]) } : { name: p, quantity: 1 };
  });
}
export function foodOrder(o: any): SwiggyOrderCard {
  const again = list(o.actions).flatMap((a) => list(a.reorderMeta?.orderItems)).filter((i) => i.name);
  const stage = stageOf(o.orderDeliveryStatus, o.orderStatus);
  return {
    orderId: String(o.orderId), restaurantName: text(o.restaurantName),
    items: again.length ? again.map((i) => ({ name: String(i.name), quantity: num(i.quantity) ?? 1 })) : orderedItems(o.orderedItems),
    toPayPaise: toPaise(o.orderTotal), status: stage ?? String(o.orderStatus ?? 'UNKNOWN').toUpperCase(), statusMessage: text(o.orderDeliveryStatus ?? o.orderStatus),
    etaMinutes: null, placedAt: text(o.orderedTime), active: !!o.isActiveOrder,
  };
}
export function instamartOrder(o: any): SwiggyOrderCard & { addressId: string | null } {
  const stage = stageOf(o.currentStatus, o.statusMessage, o.status);
  return {
    orderId: String(o.orderId), restaurantName: 'Instamart', items: list(o.items).map((i) => ({ name: String(i.name ?? ''), quantity: num(i.quantity) ?? 1 })),
    toPayPaise: toPaise(o.totalAmount), status: stage ?? String(o.currentStatus ?? o.status ?? 'UNKNOWN').toUpperCase(), statusMessage: text(o.statusMessage ?? o.currentStatus),
    etaMinutes: minutesIn(o.estimatedDeliveryTime), placedAt: text(o.createdAt), active: !!o.isActive, addressId: text(o.deliveryAddress?.id),
  };
}

export interface SwiggyTrack { orderId: string; status: string; statusMessage: string | null; detail: string | null; etaMinutes: number | null; active: boolean; pollSeconds: number }
/** Swiggy asks for at least 10 s between looks, or the interval it names. */
const MIN_POLL_S = 10;
/** One order's progress: `t` from track_food_order (or the order itself), `s` from the delivery status tool. */
export function trackView(orderId: string, t: any, s: any): SwiggyTrack {
  const left = num(s?.deliveryBy) && num(s?.serverNow) ? Math.max(0, Math.round((s.deliveryBy - s.serverNow) / 60_000)) : null;
  const stage = s?.cancelled ? 'CANCELLED' : s?.delivered ? 'DELIVERED' : stageOf(s?.statusText, t?.title, t?.orderStatus, t?.subtitle);
  const status = stage ?? String(t?.orderStatus ?? 'UNKNOWN').toUpperCase();
  const active = !DONE.has(status);
  return {
    orderId, status, statusMessage: text(t?.title) ?? text(s?.statusText), detail: text(t?.subtitle),
    etaMinutes: active ? left ?? minutesIn(s?.etaText) ?? minutesIn(t?.etaText) : null, active,
    pollSeconds: Math.max(MIN_POLL_S, num(s?.pollIntervalSec) ?? 0, num(t?.pollingDuration) ?? 0),
  };
}

// ---- Instamart ----
export interface InstamartProduct { spinId: string; skuId: string; name: string; brand: string | null; pack: string | null; pricePaise: number | null; mrpPaise: number | null; inStock: boolean; maxQuantity: number | null; imageUrl: string | null }
/** Each pack size is its own row: the cart is kept by pack (spinId and skuId), not by product. */
export const instamartProducts = (d: any): InstamartProduct[] => list(d.products).flatMap((p) => list(p.variations).filter((v) => v.spinId && v.skuId).map((v) => ({
  spinId: String(v.spinId), skuId: String(v.skuId), name: String(v.displayName || p.displayName || ''), brand: text(v.brandName ?? p.brand), pack: text(v.quantityDescription),
  pricePaise: toPaise(v.price?.offerPrice ?? v.price?.mrp), mrpPaise: toPaise(v.price?.mrp), inStock: v.isInStockAndAvailable !== false && p.isAvail !== false,
  maxQuantity: num(v.maxQuantity), imageUrl: webUrl(v.imageUrl),
})));

export interface InstamartCart {
  items: { spinId: string; skuId: string; name: string; pack: string | null; quantity: number; totalPaise: number | null; inStock: boolean }[];
  /** Swiggy's own bill, line by line, in its own words. */
  bill: { lines: { label: string; value: string; paise: number | null }[]; toPayPaise: number | null };
  /** What Swiggy changed or cannot deliver, to show above the bill. */
  notices: string[];
}
export function instamartCart(d: any): InstamartCart {
  const b = d.billBreakdown ?? {};
  const items = d.cartAbsent ? [] : list(d.items).map((i) => ({ spinId: String(i.spinId), skuId: String(i.skuId), name: String(i.itemName ?? ''), pack: text(i.itemVariant), quantity: Number(i.quantity ?? 1), totalPaise: toPaise(i.discountedFinalPrice ?? i.mrp), inStock: i.isInStockAndAvailable !== false }));
  return {
    items,
    bill: { lines: list(b.lineItems).map((l) => ({ label: String(l.label ?? ''), value: String(l.value ?? ''), paise: toPaise(l.value) })), toPayPaise: items.length ? toPaise(b.toPay?.value ?? d.cartTotalAmount) : 0 },
    notices: [
      text(d.addressWarning), text(d.cartWarning?.message),
      ...list(d.unserviceableItems).map((i) => `${i.itemName} cannot be delivered to this address.`),
      ...list(d.removedOutOfStockItems).map((i) => `${i.itemName} is out of stock, so it was taken out.`),
      ...list(d.reducedQuantityItems).map((i) => `${i.itemName}: only ${i.cappedQuantity} of ${i.requestedQuantity} available.`),
    ].filter((x): x is string => !!x),
  };
}

// ---- paying ----
export interface PayMethod { id: string; name: string; kind: 'upi_app' | 'upi_qr' | 'cash' | 'wallet' }
/** The methods Swiggy offers for this cart that Bell can use. Ids are Swiggy's, echoed back unchanged. */
export function payMethods(d: any): PayMethod[] {
  const out = new Map<string, PayMethod>();
  const add = (m: any, kind: PayMethod['kind'], fallback: string) => { if (m?.id != null && m.enabled !== false && m.available !== false && !out.has(String(m.id))) out.set(String(m.id), { id: String(m.id), name: String(m.displayName || fallback), kind }); };
  list(d.platforms?.mobile?.methods).forEach((m) => add(m, 'upi_app', 'UPI'));
  list(d.platforms?.desktop?.methods).forEach((m) => add(m, 'upi_qr', 'UPI: scan a QR code'));
  list(d.allMethods).forEach((m) => {
    if (m.kind === 'qr' || /^(paywithqr|pay_with_qr|qr)$/i.test(m.id)) add(m, 'upi_qr', 'UPI: scan a QR code');
    else if (m.kind === 'intent') add(m, 'upi_app', 'UPI');
  });
  if (d.swiggyMoney?.available) add(d.swiggyMoney, 'wallet', 'Swiggy Money');
  if (d.cod?.available) add(d.cod, 'cash', 'Cash on delivery');
  return [...out.values()];
}
/** How Swiggy's order tools want the chosen method said. */
export const payArgs = (m: PayMethod): Record<string, unknown> => ({
  upi_app: { paymentMethod: 'UPI', intentApp: m.id }, upi_qr: { paymentMethod: 'UPI', generateUPIQR: true }, cash: { paymentMethod: 'Cash' }, wallet: { paymentMethod: 'SwiggyPay' },
})[m.kind];

export type SwiggyStore = 'food' | 'im';
/** What Swiggy needs back to check and finish a UPI payment. Coordinates only if Swiggy gave them. */
export interface PendingPayment { store: SwiggyStore; orderId: string; paasId: string; addressId?: string; cartId?: string; lat?: number; lng?: number; pollMs: number; until: number; toPayPaise: number | null }
export interface Placement { orderId: string; orderIds: string[]; state: 'placed' | 'awaiting_payment'; paymentUrl: string | null; toPayPaise: number | null; message: string | null; pending: PendingPayment | null }

/** The answer of place_food_order or checkout. Null when it names no order, so nobody can say what happened. */
export function placement(store: SwiggyStore, d: any, billPaise: number | null, now = Date.now()): Placement | null {
  const toPayPaise = toPaise(d.totalAmount ?? d.cartTotal) ?? billPaise;
  if (String(d.status ?? '').toUpperCase() === 'PENDING_PAYMENT') {
    const paymentUrl = webUrl(d.bridgeUrl);
    if (!d.orderId || !d.paasId || !paymentUrl) return null;
    const pending: PendingPayment = {
      store, orderId: String(d.orderId), paasId: String(d.paasId), pollMs: Math.max(2_000, num(d.pollingIntervalInMs) ?? 5_000), until: now + (num(d.maxTimeToPollForInMs) ?? 300_000), toPayPaise,
      ...(store === 'food' ? { ...(d.addressId ? { addressId: String(d.addressId) } : {}), ...(d.cartId ? { cartId: String(d.cartId) } : {}), ...(typeof d.lat === 'number' && typeof d.lng === 'number' ? { lat: d.lat, lng: d.lng } : {}) } : {}),
    };
    return { orderId: pending.orderId, orderIds: [pending.orderId], state: 'awaiting_payment', paymentUrl, toPayPaise, message: null, pending };
  }
  // Instamart can split a cart over stores: one order each, and some may fail.
  const parts = Array.isArray(d.orders) ? list(d.orders) : null;
  const ids = parts ? parts.filter((o) => o.orderId && !o.error).map((o) => String(o.orderId)) : d.orderId ? [String(d.orderId)] : [];
  if (!ids.length) return null;
  const missed = parts ? parts.length - ids.length : 0;
  return {
    orderId: ids[0], orderIds: ids, state: 'placed', paymentUrl: null, toPayPaise, pending: null,
    message: missed ? `Swiggy split this into ${parts!.length} orders and ${missed} did not go through. Check the Swiggy app for what is missing.` : null,
  };
}

export type PaymentState = 'awaiting_payment' | 'placed' | 'payment_failed' | 'cancelled' | 'cart_changed' | 'refunding' | 'unknown';
/** `paid` still needs confirm_order; everything else is Bell's own state for the screen. */
export function paymentState(d: any): PaymentState | 'paid' {
  const s = String(d.status ?? '').toLowerCase().replace(/_/g, '-');
  if (d.isTerminalSuccess || s === 'success' || s === 'paid') return d.confirmed ? 'placed' : 'paid';
  if (s === 'cancelled') return 'cancelled';
  if (s === 'cart-changed') return 'cart_changed';
  if (s === 'refund-initiated') return 'refunding';
  if (s === 'failed' || d.isTerminalFailure) return 'payment_failed';
  return 'awaiting_payment';
}
/** Food confirms by address, Instamart by payment id. */
export const confirmArgs = (p: PendingPayment): Record<string, unknown> => (p.store === 'food'
  ? { orderId: p.orderId, ...(p.addressId ? { addressId: p.addressId } : {}), ...(p.cartId ? { cartId: p.cartId } : {}), ...(p.lat != null ? { lat: p.lat, lng: p.lng } : {}) }
  : { orderId: p.orderId, paasId: p.paasId });
export const checkArgs = (p: PendingPayment): Record<string, unknown> => ({ ...confirmArgs(p), paasId: p.paasId });

// ---- Dineout ----
export interface DineoutRestaurant { id: string; name: string; cuisines: string[]; rating: number | null; costForTwo: string | null; area: string | null; distanceKm: number | null }
export const dineoutRestaurant = (r: any): DineoutRestaurant => ({
  id: String(r.id), name: String(r.name ?? ''), cuisines: list(r.cuisine).slice(0, 3).map(String), rating: num(r.rating?.value) || null,
  costForTwo: text(r.costForTwo), area: text(r.locality || r.area), distanceKm: num(r.distance),
});

const IST_MS = 330 * 60_000;
const istDate = (ms: number) => new Date(ms + IST_MS).toISOString().slice(0, 10);
const epochMs = (t: unknown) => { const n = num(t); return n == null ? null : n > 1e12 ? n : n * 1000; };
export interface DineoutSlot { slotId: string; time: string; free: boolean; deal: string | null }
/** `booking` is what book_table needs, copied from the chosen slot's own free deal; null when only paid deals are left. */
export interface BookableSlot extends DineoutSlot { booking: { slotId: number; itemId: string; reservationTime: number } | null }
/** One day's tables out of the week Swiggy answers with, at least 15 minutes away. */
export function dineoutSlots(d: any, date: string, now = Date.now()): BookableSlot[] {
  return list(d.slots).flatMap((s) => {
    const at = epochMs(s.reservationTime);
    if (at == null || istDate(at) !== date || at < now + 15 * 60_000 || num(s.availableInventory) === 0) return [];
    const deals = list(s.deals).filter((x) => !x.soldOut && num(x.availableInventory) !== 0);
    const free = deals.find((x) => x.isFree === true && x.itemId && !num(x.bookingPrice));
    const paid = deals.find((x) => x !== free);
    if (!free && !paid) return [];
    return [{
      slotId: `${s.slotId}-${s.reservationTime}`, time: String(s.displayTime ?? ''), free: !!free, deal: free ? null : [paid.title, paid.displayFee].filter(Boolean).join(', ') || 'Prepaid deal',
      booking: free ? { slotId: Number(free.slotId ?? s.slotId), itemId: String(free.itemId), reservationTime: Number(s.reservationTime) } : null,
    }];
  });
}
