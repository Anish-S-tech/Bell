/**
 * What Bell does with Swiggy's Food MCP, inside Bell's own screens, always on the signed-in
 * person's own Swiggy account (see the table in backend/README.md for the list and the limits):
 *
 *  - Restaurants near the student (search_restaurants) and their menus (get_restaurant_menu),
 *    dish search across Swiggy (search_menu), and coupons (fetch_food_coupons, apply_food_coupon).
 *  - The student's own Swiggy cart (update_food_cart / get_food_cart), never replacing a cart they
 *    already have without asking.
 *  - A backup order when a run is missed (place_food_order). Only after the student confirms the
 *    exact amount Swiggy shows, and only when ordering is switched on (see flags.ts). UPI waits
 *    for the student to pay in Swiggy's own payment page (check_payment_status, confirm_order).
 *    Bell never sees card or UPI details.
 *  - Live tracking of those orders (get_food_orders, track_food_order, get_food_delivery_status).
 *  - The student's Bell desk saved as a Swiggy address (create_address).
 *  - "My usual": past Swiggy orders read once, for the student's own request, and matched to
 *    tonight's run (get_food_orders). Nothing is kept.
 *
 * Nothing Swiggy returns is stored (Swiggy is the DPDP data fiduciary). The only record Bell
 * keeps is an audit line when it places an order for someone: who, the Swiggy order id, amount.
 */
import { Inject, Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client';
import { auditLogs, campuses, handoverPoints, users } from '../db/schema';
import { DB } from '../common/tokens';
import { bad, conflict, forbidden, notFound, tooMany } from '../common/errors';
import { CatalogService } from '../services/catalog.service';
import { SwiggyAuth, swiggyEnabled } from './swiggy-auth';
import { SwiggyMcp, type SwiggyServer } from './swiggy-mcp';
import { swiggyBatchOrders, swiggyEnvironment, swiggyOrdering } from './flags';
import { bestDish, dishSimilarity } from './match';

/** Swiggy's MCP shows prices in rupees (as on its app); Bell works in paise. */
export const toPaise = (rupees: unknown) => {
  const n = typeof rupees === 'string' ? Number(rupees) : rupees;
  return typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 100) : null;
};

export interface SwiggyRestaurantCard {
  id: string; name: string; cuisines: string[]; rating: number | null; ratings: string | null;
  etaMinutes: number | null; etaRange: string | null; costForTwo: string | null; distanceKm: number | null;
  offer: string | null; imageUrl: string | null; veg: boolean;
}
export interface SwiggyCart {
  empty: boolean;
  restaurant: { id: string | null; name: string | null } | null;
  items: { menuItemId: string | null; name: string; quantity: number; totalPaise: number | null; veg: boolean | null }[];
  pricing: { itemTotalPaise: number | null; deliveryPaise: number | null; deliveryStrikeoffPaise: number | null; taxesAndChargesPaise: number | null; couponDiscountPaise: number | null; toPayPaise: number | null };
  couponApplied: string | null;
}
export interface SwiggyMenuItem { id: string; name: string; description: string | null; pricePaise: number | null; veg: boolean; inStock: boolean; bestseller: boolean; imageUrl: string | null; customisable: boolean }
export interface SwiggyOrderCard {
  orderId: string; restaurantName: string | null; items: { name: string; quantity: number }[]; toPayPaise: number | null;
  status: string; statusMessage: string | null; etaMinutes: number | null; placedAt: string | null; active: boolean;
}

/** Swiggy look-ups per person per minute (SWIGGY_CALLS_PER_MINUTE; tests raise it). */
const CALLS_PER_MINUTE = Number(process.env.SWIGGY_CALLS_PER_MINUTE) || 40;
const ADDRESS_TTL_MS = 10 * 60_000;
const DONE = new Set(['DELIVERED', 'CANCELLED', 'CANCELED', 'FAILED', 'REFUNDED', 'COMPLETED']);

@Injectable()
export class SwiggyService {
  private addressCache = new Map<string, { at: number; value: Awaited<ReturnType<SwiggyService['fetchAddresses']>> }>();
  private calls = new Map<string, number[]>();

  constructor(@Inject(DB) private db: Db, private auth: SwiggyAuth, private mcp: SwiggyMcp, private catalog: CatalogService) {}

  async status(userId: string) {
    const available = swiggyEnabled();
    return {
      available, linked: available ? await this.auth.isLinked(userId) : false,
      environment: swiggyEnvironment(), ordering: swiggyOrdering(), batchOrders: swiggyBatchOrders(),
    };
  }

  link(userId: string, returnTo: string) { return this.auth.startLink(userId, returnTo).then((authorizeUrl) => ({ authorizeUrl })); }

  async unlink(userId: string) {
    this.addressCache.delete(userId);
    await this.mcp.forget(userId);
    return this.auth.unlink(userId);
  }

  /** Swiggy asks clients to stay gentle; this also stops a stuck screen from hammering it. */
  limit(userId: string, cost = 1) {
    const now = Date.now();
    const recent = (this.calls.get(userId) ?? []).filter((t) => now - t < 60_000);
    if (recent.length + cost > CALLS_PER_MINUTE) throw tooMany('swiggy_slow_down', 'Too many Swiggy look-ups. Wait a minute.');
    for (let i = 0; i < cost; i++) recent.push(now);
    this.calls.set(userId, recent);
  }

  call<T = any>(userId: string, server: SwiggyServer, tool: string, args: Record<string, unknown>) { return this.mcp.call<T>(userId, server, tool, args); }

  // ---- addresses ----
  private async fetchAddresses(userId: string) {
    const d = await this.mcp.call<any>(userId, 'food', 'get_addresses', { page: 1, pageSize: 10 });
    return {
      addresses: ((d.addresses ?? []) as any[]).map((a) => ({ id: String(a.id), label: (a.addressTag || a.addressCategory || 'Address') as string, line: (a.addressLine ?? '') as string })),
      defaultAddressId: (d.resolution?.defaultAddressId ?? null) as string | null,
    };
  }
  async addresses(userId: string) {
    const c = this.addressCache.get(userId);
    if (c && Date.now() - c.at < ADDRESS_TTL_MS) return c.value;
    this.limit(userId);
    const value = await this.fetchAddresses(userId);
    this.addressCache.set(userId, { at: Date.now(), value });
    return value;
  }
  async assertAddress(userId: string, addressId: string) {
    const a = await this.addresses(userId);
    if (!a.addresses.some((x) => x.id === addressId)) throw bad('swiggy_address', 'Choose one of your saved Swiggy addresses.');
  }

  /**
   * Saves a Bell pickup point (the student's own by default) as an address in their Swiggy
   * account, so ordinary Swiggy orders also come to the same desk.
   */
  async saveDeskAddress(userId: string, handoverPointId?: string) {
    const u = await this.db.query.users.findFirst({ where: eq(users.id, userId) });
    const pointId = handoverPointId ?? u?.defaultHandoverPointId;
    if (!pointId) throw bad('no_pickup_point', 'Choose your pickup point in Bell first.');
    const [row] = await this.db.select({ name: handoverPoints.name, lat: handoverPoints.lat, lng: handoverPoints.lng, campusId: handoverPoints.campusId, campus: campuses.name, city: campuses.city })
      .from(handoverPoints).innerJoin(campuses, eq(campuses.id, handoverPoints.campusId)).where(eq(handoverPoints.id, pointId));
    if (!row) throw notFound('Pickup point');
    if (handoverPointId && u?.campusId !== row.campusId) {
      // Ops may save any desk to Bell's own account (for batch orders); students only their campus's.
      const ops = await this.db.execute(sql`select 1 from staff_roles where user_id = ${userId} and role = 'ops_admin' limit 1`);
      if (!ops.rows.length) throw forbidden('That pickup point is not on your campus.');
    }
    if (row.lat == null || row.lng == null) throw bad('no_location', 'This pickup point has no map location yet, so Swiggy cannot deliver to it.');
    this.limit(userId);
    const d = await this.mcp.call<any>(userId, 'food', 'create_address', {
      addressLine: `${row.name}, ${row.campus}, ${row.city}`, addressTag: `Bell: ${row.name}`.slice(0, 40), landmark: `Bell desk at ${row.campus}`,
      latitude: Number(row.lat), longitude: Number(row.lng),
    });
    this.addressCache.delete(userId);
    const a = d.address ?? d;
    return { address: { id: String(a.id), label: String(a.addressTag ?? 'Bell desk'), line: String(a.addressLine ?? '') }, created: d.created !== false };
  }

  // ---- restaurants near the student ----
  restaurantCard(r: any): SwiggyRestaurantCard {
    return {
      id: String(r.id), name: String(r.name ?? ''), cuisines: (r.cuisines ?? []).slice(0, 3),
      rating: typeof r.avgRating === 'number' ? r.avgRating : Number(r.avgRating) || null, ratings: r.totalRatings != null ? String(r.totalRatings) : null,
      etaMinutes: typeof r.deliveryTimeMinutes === 'number' ? r.deliveryTimeMinutes : null, etaRange: r.deliveryTimeRange ?? null,
      costForTwo: r.costForTwo != null ? String(r.costForTwo) : null, distanceKm: typeof r.distanceKm === 'number' ? r.distanceKm : null,
      offer: r.offer ? String(r.offer) : null, imageUrl: r.imageUrl ?? null, veg: !!r.veg,
    };
  }
  async nearby(userId: string, where: { addressId: string } | { latitude: number; longitude: number }, query: string, max = 8): Promise<{ restaurants: SwiggyRestaurantCard[]; query: string }> {
    this.limit(userId);
    const d = await this.mcp.call<any>(userId, 'food', 'search_restaurants', { query, ...where });
    const restaurants = ((d.restaurants ?? []) as any[])
      .filter((r) => (r.availabilityStatus ?? 'OPEN') === 'OPEN')
      .slice(0, max)
      .map((r) => this.restaurantCard(r));
    return { restaurants, query };
  }

  // ---- a restaurant's menu ----
  private menuItem(i: any): SwiggyMenuItem {
    return {
      id: String(i.id), name: String(i.name ?? ''), description: i.description ?? null, pricePaise: toPaise(i.price),
      veg: !!i.isVeg, inStock: i.inStock !== false, bestseller: !!i.isBestseller, imageUrl: i.imageUrl ?? null,
      // Variants and add-ons need choices Bell does not show; the student picks them in Swiggy.
      customisable: !!(i.hasVariants || i.hasAddons),
    };
  }
  async menu(userId: string, restaurantId: string, addressId: string, page = 1) {
    this.limit(userId);
    const d = await this.mcp.call<any>(userId, 'food', 'get_restaurant_menu', { restaurantId, addressId, page, pageSize: 8 });
    const flat = (cats: any[]): any[] => cats.flatMap((c) => (c.subcategories ? flat(c.subcategories).map((s) => ({ ...s, title: `${c.title} · ${s.title}` })) : [c]));
    const r = d.restaurant ?? {};
    return {
      restaurant: { id: String(r.id ?? restaurantId), name: String(r.name ?? ''), area: r.areaName ?? null, isOpen: r.isOpen !== false, eta: r.slaString ?? r.deliveryTime ?? null, rating: r.avgRatingString ?? null, costForTwo: r.costForTwoMessage ?? null },
      categories: flat(d.categories ?? []).map((c) => ({ title: String(c.title ?? ''), items: ((c.items ?? []) as any[]).map((i) => this.menuItem(i)) })).filter((c) => c.items.length),
      page, hasMore: !!d.hasMore,
    };
  }
  /** Every dish of a restaurant (a few pages at most), for matching Bell dishes by name. */
  async allDishes(userId: string, restaurantId: string, where: { addressId: string } | { latitude: number; longitude: number }) {
    const out: SwiggyMenuItem[] = [];
    let name = '';
    let isOpen = true;
    for (let page = 1; page <= 4; page++) {
      this.limit(userId);
      const d = await this.mcp.call<any>(userId, 'food', 'get_restaurant_menu', { restaurantId, ...where, page, pageSize: 8 });
      name ||= String(d.restaurant?.name ?? '');
      isOpen = d.restaurant?.isOpen !== false;
      const flat = (cats: any[]): any[] => cats.flatMap((c) => (c.subcategories ? flat(c.subcategories) : [c]));
      for (const c of flat(d.categories ?? [])) for (const i of c.items ?? []) out.push(this.menuItem(i));
      if (!d.hasMore) break;
    }
    return { restaurant: { id: restaurantId, name, isOpen }, dishes: out };
  }

  // ---- dishes across Swiggy ----
  async searchDishes(userId: string, addressId: string, query: string, opts: { restaurantId?: string; vegOnly?: boolean } = {}) {
    this.limit(userId);
    const d = await this.mcp.call<any>(userId, 'food', 'search_menu', {
      query, addressId, ...(opts.restaurantId ? { restaurantIdOfAddedItem: opts.restaurantId } : {}), ...(opts.vegOnly ? { vegFilter: 1 } : {}),
    });
    return ((d.dishes ?? d.items ?? []) as any[]).map((i) => ({
      ...this.menuItem(i),
      restaurant: { id: String(i.restaurant?.id ?? i.restaurantId ?? ''), name: String(i.restaurant?.name ?? i.restaurantName ?? ''), etaMinutes: i.restaurant?.deliveryTimeMinutes ?? null, rating: i.restaurant?.avgRating ?? null },
    })).filter((i) => i.restaurant.id);
  }

  // ---- coupons ----
  async coupons(userId: string, restaurantId: string, addressId: string) {
    this.limit(userId);
    const d = await this.mcp.call<any>(userId, 'food', 'fetch_food_coupons', { restaurantId, addressId });
    return {
      coupons: ((d.coupons ?? d.offers ?? []) as any[]).slice(0, 8).map((c) => ({
        code: String(c.couponCode ?? c.code ?? ''), description: String(c.description ?? c.title ?? ''), minOrderPaise: toPaise(c.minOrderValue ?? c.minOrder),
      })).filter((c) => c.code),
    };
  }
  async applyCoupon(userId: string, addressId: string, couponCode: string): Promise<SwiggyCart> {
    this.limit(userId, 2);
    await this.mcp.call(userId, 'food', 'apply_food_coupon', { couponCode, addressId });
    return this.cartView(await this.mcp.call<any>(userId, 'food', 'get_food_cart', { addressId }));
  }

  // ---- the student's own Swiggy cart ----
  cartView(d: any): SwiggyCart {
    const c = d?.data?.cart_id !== undefined || d?.data?.items ? d.data : d; // get_food_cart nests one level deeper
    const items = ((c?.items ?? []) as any[]).map((i) => ({ menuItemId: i.menu_item_id != null ? String(i.menu_item_id) : null, name: String(i.name ?? ''), quantity: Number(i.quantity ?? 1), totalPaise: toPaise(i.final_price ?? i.total ?? i.subtotal), veg: typeof i.is_veg === 'boolean' ? i.is_veg : null }));
    const p = c?.pricing ?? {};
    return {
      empty: items.length === 0,
      restaurant: c?.restaurant ? { id: c.restaurant.id != null ? String(c.restaurant.id) : null, name: c.restaurant.name ?? null } : null,
      items,
      pricing: {
        itemTotalPaise: toPaise(p.item_total), deliveryPaise: toPaise(p.delivery_charge), deliveryStrikeoffPaise: toPaise(p.delivery_charge_strikeoff),
        taxesAndChargesPaise: toPaise(p.taxes_and_charges), couponDiscountPaise: toPaise(p.coupon_discount ?? c?.offers?.coupon_discount), toPayPaise: toPaise(p.to_pay),
      },
      couponApplied: c?.offers?.coupon_applied || null,
    };
  }

  async cart(userId: string, addressId: string): Promise<SwiggyCart> {
    this.limit(userId);
    return this.cartView(await this.mcp.call<any>(userId, 'food', 'get_food_cart', { addressId }));
  }

  /** The cart, or null when Swiggy says it is empty (an empty cart can come back as a refusal). */
  async cartOrNull(userId: string, addressId: string): Promise<SwiggyCart | null> {
    return this.mcp.call<any>(userId, 'food', 'get_food_cart', { addressId })
      .then((d) => this.cartView(d), (e) => { if (e?.getResponse?.()?.code === 'swiggy_refused') return null; throw e; });
  }

  /**
   * Puts dishes in the person's Swiggy cart. Swiggy keeps one restaurant per cart and replaces
   * it on a new restaurant, so an existing cart is only replaced when they said so.
   */
  async fillCart(userId: string, b: { addressId: string; restaurantId: string; restaurantName?: string; items: { menuItemId: string; quantity: number }[]; replace?: boolean }): Promise<SwiggyCart> {
    this.limit(userId, 3);
    const existing = await this.cartOrNull(userId, b.addressId);
    if (existing && !existing.empty && !b.replace) {
      throw conflict('swiggy_cart_not_empty', `Your Swiggy cart already has ${existing.items.length} item${existing.items.length === 1 ? '' : 's'}${existing.restaurant?.name ? ` from ${existing.restaurant.name}` : ''}. Replace it?`, { cart: existing });
    }
    await this.mcp.call(userId, 'food', 'update_food_cart', {
      restaurantId: b.restaurantId, addressId: b.addressId, ...(b.restaurantName ? { restaurantName: b.restaurantName } : {}),
      cartItems: b.items.map((i) => ({ menu_item_id: i.menuItemId, quantity: i.quantity })),
    });
    // Swiggy: the user cannot see the cart from update_food_cart; read it back.
    return this.cartView(await this.mcp.call<any>(userId, 'food', 'get_food_cart', { addressId: b.addressId, ...(b.restaurantName ? { restaurantName: b.restaurantName } : {}) }));
  }

  // ---- paying and ordering (only when switched on; see flags.ts) ----
  assertOrdering(batch = false) {
    if (batch ? !swiggyBatchOrders() : !swiggyOrdering()) {
      throw forbidden(batch
        ? 'Batch orders through Swiggy are switched off. They need Swiggy\'s written permission first.'
        : 'Ordering through Swiggy from Bell is switched off on this server. Pay in the Swiggy app instead.', 'swiggy_ordering_off');
    }
  }

  async paymentOptions(userId: string, server: 'food' | 'im', addressId: string) {
    this.limit(userId);
    const d = await this.mcp.call<any>(userId, server, 'get_payment_options', { addressId });
    return {
      methods: ((d.paymentMethods ?? d.methods ?? d.options ?? []) as any[])
        .filter((m) => m.available !== false)
        .map((m) => ({ id: String(m.id ?? m.code ?? m.paymentMethod), name: String(m.name ?? m.label ?? m.id) })),
    };
  }

  /** Places an order from what is in the Swiggy cart now, after the person confirmed the amount. */
  async placeFoodOrder(userId: string, b: { addressId: string; paymentMethod: string; expectedToPayPaise: number }, audit: { entityType: string; entityId: string } = { entityType: 'user', entityId: userId }) {
    await this.assertAddress(userId, b.addressId);
    this.limit(userId, 3);
    const cart = await this.cartOrNull(userId, b.addressId);
    if (!cart || cart.empty) throw conflict('swiggy_cart_empty', 'Your Swiggy cart is empty.');
    // The person agreed to one amount. If Swiggy's price moved since, ask again.
    if (cart.pricing.toPayPaise !== b.expectedToPayPaise) throw conflict('swiggy_price_changed', 'Swiggy\'s total changed. Check the new amount.', { cart });
    const { methods } = await this.paymentOptions(userId, 'food', b.addressId);
    if (!methods.some((m) => m.id === b.paymentMethod)) throw bad('swiggy_payment_method', 'That payment method is not offered for this order.');
    const d = await this.mcp.call<any>(userId, 'food', 'place_food_order', { addressId: b.addressId, paymentMethod: b.paymentMethod });
    const placed = this.placedView(d, cart.pricing.toPayPaise);
    await this.db.insert(auditLogs).values({
      actorUserId: userId, action: 'swiggy_order_placed', entityType: audit.entityType, entityId: audit.entityId,
      after: { swiggyOrderId: placed.orderId, toPayPaise: placed.toPayPaise, paymentMethod: b.paymentMethod, items: cart.items.reduce((a, i) => a + i.quantity, 0) },
    });
    return placed;
  }

  placedView(d: any, toPayPaise: number | null) {
    const status = String(d.status ?? d.orderStatus ?? 'PLACED').toUpperCase();
    return {
      orderId: String(d.orderId ?? d.order_id ?? d.id ?? ''),
      state: (status.includes('PENDING') ? 'awaiting_payment' : 'placed') as 'awaiting_payment' | 'placed',
      paymentUrl: (d.paymentLink ?? d.paymentUrl ?? d.payment_url ?? null) as string | null,
      toPayPaise: toPaise(d.toPay ?? d.to_pay) ?? toPayPaise,
      message: d.message ? String(d.message) : null,
    };
  }

  /** After a UPI payment: Swiggy says paid, then Bell confirms the order (Swiggy's documented flow). */
  async paymentStatus(userId: string, server: 'food' | 'im', orderId: string) {
    this.limit(userId);
    const d = await this.mcp.call<any>(userId, server, 'check_payment_status', { orderId });
    const s = String(d.paymentStatus ?? d.status ?? '').toUpperCase();
    if (['SUCCESS', 'PAID', 'COMPLETED', 'CAPTURED'].includes(s)) {
      await this.mcp.call(userId, server, 'confirm_order', { orderId });
      return { orderId, state: 'placed' as const };
    }
    if (['FAILED', 'CANCELLED', 'EXPIRED'].includes(s)) return { orderId, state: 'payment_failed' as const };
    return { orderId, state: 'awaiting_payment' as const };
  }

  // ---- the student's Swiggy orders, live ----
  orderCard(o: any): SwiggyOrderCard {
    const status = String(o.status ?? o.orderStatus ?? 'UNKNOWN').toUpperCase();
    return {
      orderId: String(o.orderId ?? o.order_id ?? o.id), restaurantName: o.restaurantName ?? o.restaurant?.name ?? null,
      items: ((o.items ?? []) as any[]).map((i) => ({ name: String(i.name ?? ''), quantity: Number(i.quantity ?? 1) })),
      toPayPaise: toPaise(o.toPay ?? o.to_pay ?? o.orderTotal), status, statusMessage: o.statusMessage ?? null,
      etaMinutes: typeof o.etaMinutes === 'number' ? o.etaMinutes : null, placedAt: o.placedAt ?? o.orderTime ?? null,
      active: !DONE.has(status),
    };
  }
  async orders(userId: string, pageSize = 10) {
    this.limit(userId);
    const d = await this.mcp.call<any>(userId, 'food', 'get_food_orders', { page: 1, pageSize });
    return ((d.orders ?? []) as any[]).map((o) => this.orderCard(o));
  }
  async activeOrders(userId: string) {
    return { orders: (await this.orders(userId, 10)).filter((o) => o.active) };
  }
  async track(userId: string, orderId: string) {
    this.limit(userId, 2);
    const [t, s] = await Promise.all([
      this.mcp.call<any>(userId, 'food', 'track_food_order', { orderId }),
      this.mcp.call<any>(userId, 'food', 'get_food_delivery_status', { orderId }).catch(() => ({})),
    ]);
    const status = String(t.status ?? s.status ?? 'UNKNOWN').toUpperCase();
    return {
      orderId, status, statusMessage: (t.statusMessage ?? s.statusMessage ?? null) as string | null,
      etaMinutes: typeof t.etaMinutes === 'number' ? t.etaMinutes : typeof s.etaMinutes === 'number' ? s.etaMinutes : null,
      deliveryPartnerAssigned: !!s.deliveryPartnerAssigned, active: !DONE.has(status),
    };
  }

  /**
   * "My usual": dishes the student has ordered on Swiggy before that are on this run tonight.
   * Read once for this request; the order history is not kept or used for anything else.
   */
  async usual(userId: string, runId: string) {
    const run = await this.catalog.runDetail(runId);
    const past = await this.orders(userId, 20);
    const counts = new Map<string, { name: string; times: number }>();
    for (const o of past) for (const i of o.items) {
      const key = i.name.toLowerCase();
      counts.set(key, { name: i.name, times: (counts.get(key)?.times ?? 0) + i.quantity });
    }
    const pastDishes = [...counts.values()];
    const picks = run.menu
      .filter((m) => !m.unavailable && m.kitchenType !== 'instamart')
      .map((m) => {
        const hit = bestDish(m.name, pastDishes, 0.6);
        return hit ? { menuItemId: m.id, name: m.name, pricePaise: m.pricePaise, kitchenName: m.kitchenName, timesOrdered: hit.times, onSwiggyAs: hit.name, score: dishSimilarity(m.name, hit.name) } : null;
      })
      .filter(<T>(x: T | null): x is T => !!x)
      .sort((a, b) => b.timesOrdered - a.timesOrdered || b.score - a.score)
      .slice(0, 3)
      .map(({ score: _s, ...rest }) => rest);
    return { suggestions: picks, lookedAt: past.length };
  }

  /** Lat/lng of a campus: the middle of its pickup points. For Dineout and kitchen scouting. */
  async campusLocation(campusId: string): Promise<{ latitude: number; longitude: number }> {
    const [r] = await this.db.select({ lat: sql<string | null>`avg(${handoverPoints.lat})`, lng: sql<string | null>`avg(${handoverPoints.lng})` })
      .from(handoverPoints).where(and(eq(handoverPoints.campusId, campusId), eq(handoverPoints.active, true)));
    if (!r?.lat || !r?.lng) throw bad('no_location', 'This college has no map location yet.');
    return { latitude: Math.round(Number(r.lat) * 1e6) / 1e6, longitude: Math.round(Number(r.lng) * 1e6) / 1e6 };
  }
  async userCampus(userId: string) {
    const u = await this.db.query.users.findFirst({ where: eq(users.id, userId) });
    if (!u?.campusId) throw bad('no_campus', 'Join your college in Bell first.');
    return u.campusId;
  }
}
