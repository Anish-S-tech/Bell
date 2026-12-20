/**
 * What Bell does with Swiggy's Food MCP, inside Bell's own screens, always on the signed-in
 * person's own Swiggy account (see doc.txt for the list and the limits):
 *
 *  - Restaurants near the student (search_restaurants) and their menus (get_restaurant_menu),
 *    dish search across Swiggy (search_menu), and coupons (fetch_food_coupons, apply_food_coupon).
 *  - The student's own Swiggy cart (update_food_cart / get_food_cart), never replacing a cart they
 *    already have without asking. Paying and placing the order is checkout.service.ts.
 *  - Live tracking of their orders (get_food_orders, track_food_order, get_food_delivery_status).
 *  - The student's Bell desk saved as a Swiggy address (create_address).
 *  - "My usual": past Swiggy orders read once, for the student's own request, and matched to
 *    tonight's run (get_food_orders). Nothing is kept.
 *
 * Swiggy's field names are read in views.ts only. Nothing Swiggy returns is stored (Swiggy is
 * the DPDP data fiduciary); addresses are held in memory for 10 minutes.
 */
import { Inject, Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client';
import { campuses, handoverPoints, users } from '../db/schema';
import { DB } from '../common/tokens';
import { bad, conflict, forbidden, notFound, tooMany } from '../common/errors';
import { CatalogService } from '../services/catalog.service';
import { SwiggyAuth, swiggyEnabled } from './swiggy-auth';
import { SwiggyMcp, SwiggyRefused, type SwiggyServer } from './swiggy-mcp';
import { swiggyEnvironment, swiggyOrdering } from './flags';
import { bestDish, dishSimilarity } from './match';
import { addressView, cartProblem, coupons, foodCart, foodOrder, menuView, openRestaurants, searchedDishes, trackView, type SwiggyAddress, type SwiggyCart, type SwiggyMenuItem } from './views';

type Where = { addressId: string } | { latitude: number; longitude: number };
type CartLines = { addressId: string; restaurantId: string; restaurantName?: string; items: { menuItemId: string; quantity: number }[] };

/** Swiggy look-ups per person per minute (SWIGGY_CALLS_PER_MINUTE; tests raise it). */
const CALLS_PER_MINUTE = Number(process.env.SWIGGY_CALLS_PER_MINUTE) || 40;
const ADDRESS_TTL_MS = 10 * 60_000;

@Injectable()
export class SwiggyService {
  private addressCache = new Map<string, { at: number; value: { addresses: SwiggyAddress[]; defaultAddressId: string | null } }>();
  private calls = new Map<string, number[]>();
  private queues = new Map<string, Promise<unknown>>();

  constructor(@Inject(DB) private db: Db, private auth: SwiggyAuth, private mcp: SwiggyMcp, private catalog: CatalogService) {}

  async status(userId: string) {
    const available = swiggyEnabled();
    return {
      available, linked: available ? await this.auth.isLinked(userId) : false,
      environment: swiggyEnvironment(), ordering: swiggyOrdering(),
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

  /**
   * Runs steps on one person's cart one after another. Swiggy keeps one cart per person, so two
   * taps (or a price check and an order) must not read and write it at the same time.
   */
  inTurn<T>(userId: string, store: 'food' | 'im', steps: () => Promise<T>): Promise<T> {
    const k = `${userId}|${store}`;
    const run = (this.queues.get(k) ?? Promise.resolve()).then(steps);
    const tail: Promise<unknown> = run.catch(() => undefined).finally(() => { if (this.queues.get(k) === tail) this.queues.delete(k); });
    this.queues.set(k, tail);
    return run;
  }

  // ---- addresses ----
  async addresses(userId: string) {
    const c = this.addressCache.get(userId);
    if (c && Date.now() - c.at < ADDRESS_TTL_MS) return c.value;
    const addresses: SwiggyAddress[] = [];
    let defaultAddressId: string | null = null;
    for (let page = 1; page <= 5; page++) {
      this.limit(userId);
      const d = await this.mcp.call<any>(userId, 'food', 'get_addresses', { page, pageSize: 10 });
      addresses.push(...((d.addresses ?? []) as any[]).map(addressView));
      defaultAddressId ??= d.resolution?.defaultAddressId ?? null;
      if (!d.pagination?.hasMore) break;
    }
    const value = { addresses, defaultAddressId };
    this.addressCache.set(userId, { at: Date.now(), value });
    return value;
  }
  async assertAddress(userId: string, addressId: string) {
    const a = await this.addresses(userId);
    if (!a.addresses.some((x) => x.id === addressId)) throw bad('swiggy_address', 'Choose one of your saved Swiggy addresses.');
  }

  /**
   * Saves a Bell pickup point (the student's own by default) as an address in their Swiggy
   * account, so ordinary Swiggy orders also come to the same desk. Swiggy requires a PIN code,
   * which Bell does not keep for a college, so the person gives it.
   */
  async saveDeskAddress(userId: string, b: { handoverPointId?: string; postalCode: string }) {
    const u = await this.db.query.users.findFirst({ where: eq(users.id, userId) });
    const pointId = b.handoverPointId ?? u?.defaultHandoverPointId;
    if (!u || !pointId) throw bad('no_pickup_point', 'Choose your pickup point in Bell first.');
    const [row] = await this.db.select({ name: handoverPoints.name, lat: handoverPoints.lat, lng: handoverPoints.lng, campusId: handoverPoints.campusId, campus: campuses.name, city: campuses.city })
      .from(handoverPoints).innerJoin(campuses, eq(campuses.id, handoverPoints.campusId)).where(eq(handoverPoints.id, pointId));
    if (!row) throw notFound('Pickup point');
    if (b.handoverPointId && u.campusId !== row.campusId) {
      // Ops may save any desk to Bell's own account; students only their campus's.
      const ops = await this.db.execute(sql`select 1 from staff_roles where user_id = ${userId} and role = 'ops_admin' limit 1`);
      if (!ops.rows.length) throw forbidden('That pickup point is not on your campus.');
    }
    if (row.lat == null || row.lng == null) throw bad('no_location', 'This pickup point has no map location yet, so Swiggy cannot deliver to it.');
    const label = `Bell: ${row.name}`.slice(0, 40);
    const line = `${row.name}, ${row.campus}`;
    return this.inTurn(userId, 'food', async () => {
      const have = (await this.addresses(userId)).addresses.find((a) => a.label === label);
      if (have) return { address: have, created: false };
      this.limit(userId);
      const d = await this.mcp.call<any>(userId, 'food', 'create_address', {
        fullAddress: `${line}, ${row.city} ${b.postalCode}`, addressLine: line, addressLine2: '', city: row.city, postalCode: b.postalCode,
        latitude: Number(row.lat), longitude: Number(row.lng), addressCategory: 'OTHER', addressTag: label, userName: u.name, userPhone: u.phone,
      });
      this.addressCache.delete(userId);
      return { address: { id: String(d.addressId), label, line }, created: true };
    });
  }

  // ---- restaurants near the student ----
  async nearby(userId: string, where: Where, query: string, max = 8) {
    this.limit(userId);
    const d = await this.mcp.call<any>(userId, 'food', 'search_restaurants', { query, ...where });
    return { restaurants: openRestaurants(d).slice(0, max), query };
  }

  // ---- a restaurant's menu ----
  private async menuPage(userId: string, restaurantId: string, where: Where, page: number) {
    this.limit(userId);
    return menuView(await this.mcp.call<any>(userId, 'food', 'get_restaurant_menu', { restaurantId, ...where, page, pageSize: 8 }), restaurantId);
  }
  async menu(userId: string, restaurantId: string, addressId: string, page = 1) {
    const { restaurant, categories, hasMore } = await this.menuPage(userId, restaurantId, { addressId }, page);
    return { restaurant, categories, page, hasMore };
  }
  /** A restaurant's dishes (a few pages at most), for matching Bell dishes by name. `complete`: none were left out. */
  async allDishes(userId: string, restaurantId: string, where: Where) {
    const dishes: SwiggyMenuItem[] = [];
    let restaurant = { id: restaurantId, name: '', isOpen: true };
    let complete = true;
    for (let page = 1; ; page++) {
      const m = await this.menuPage(userId, restaurantId, where, page);
      restaurant = { id: restaurantId, name: restaurant.name || m.restaurant.name, isOpen: m.restaurant.isOpen };
      dishes.push(...m.categories.flatMap((c) => c.items));
      if (m.truncated) complete = false;
      if (!m.hasMore) break;
      if (page === 4) { complete = false; break; }
    }
    return { restaurant, dishes, complete };
  }

  // ---- dishes across Swiggy ----
  async searchDishes(userId: string, addressId: string, query: string, opts: { restaurantId?: string; vegOnly?: boolean } = {}) {
    this.limit(userId);
    return searchedDishes(await this.mcp.call<any>(userId, 'food', 'search_menu', {
      query, addressId, ...(opts.restaurantId ? { restaurantIdOfAddedItem: opts.restaurantId } : {}), ...(opts.vegOnly ? { vegFilter: 1 } : {}),
    }));
  }

  // ---- coupons ----
  async coupons(userId: string, restaurantId: string, addressId: string) {
    this.limit(userId);
    return { coupons: coupons(await this.mcp.call<any>(userId, 'food', 'fetch_food_coupons', { restaurantId, addressId })).slice(0, 8) };
  }
  async applyCoupon(userId: string, addressId: string, couponCode: string): Promise<SwiggyCart> {
    return this.inTurn(userId, 'food', async () => {
      this.limit(userId, 2);
      await this.mcp.call(userId, 'food', 'apply_food_coupon', { couponCode, addressId });
      const cart = await this.readCart(userId, addressId);
      // Swiggy can accept a code and still take nothing off.
      if (!cart.couponApplied) throw new SwiggyRefused(`${couponCode} takes nothing off this cart.`);
      return cart;
    });
  }

  // ---- the student's own Swiggy cart ----
  private async readCart(userId: string, addressId: string, restaurantName?: string) {
    return foodCart(await this.mcp.call<any>(userId, 'food', 'get_food_cart', { addressId, ...(restaurantName ? { restaurantName } : {}) }));
  }
  /** The cart, or null when there is none. Other refusals are passed on: an unread cart is never taken for an empty one. */
  async cartOrNull(userId: string, addressId: string): Promise<SwiggyCart | null> {
    try { return await this.readCart(userId, addressId); } catch (e) {
      if (e instanceof SwiggyRefused && /\bempty\b|\bno (active )?(cart|items)\b|cart (was )?not found/i.test(e.message)) return null;
      throw e;
    }
  }
  async cart(userId: string, addressId: string): Promise<SwiggyCart> {
    this.limit(userId);
    return await this.cartOrNull(userId, addressId) ?? foodCart({});
  }
  /** Sets the Swiggy cart to these dishes and reads back Swiggy's bill. Call inside inTurn. */
  async setCart(userId: string, b: CartLines): Promise<SwiggyCart> {
    const d = await this.mcp.call<any>(userId, 'food', 'update_food_cart', {
      restaurantId: b.restaurantId, addressId: b.addressId, ...(b.restaurantName ? { restaurantName: b.restaurantName } : {}),
      cartItems: b.items.map((i) => ({ menu_item_id: i.menuItemId, quantity: i.quantity })),
    });
    const problem = cartProblem(d);
    if (problem) throw new SwiggyRefused(problem);
    return this.readCart(userId, b.addressId, b.restaurantName);
  }
  async emptyCart(userId: string) { await this.mcp.call(userId, 'food', 'flush_food_cart', {}); }

  /**
   * Puts dishes in the person's Swiggy cart. Swiggy keeps one restaurant per cart and replaces
   * it on a new restaurant, so an existing cart is only replaced when they said so.
   */
  async fillCart(userId: string, b: CartLines & { replace?: boolean }): Promise<SwiggyCart> {
    return this.inTurn(userId, 'food', async () => {
      this.limit(userId, 3);
      const existing = b.replace ? null : await this.cartOrNull(userId, b.addressId);
      if (existing && !existing.empty) {
        throw conflict('swiggy_cart_not_empty', `Your Swiggy cart already has ${existing.items.length} item${existing.items.length === 1 ? '' : 's'}${existing.restaurant?.name ? ` from ${existing.restaurant.name}` : ''}. Replace it?`, { cart: existing });
      }
      return this.setCart(userId, b);
    });
  }

  assertOrdering() {
    if (!swiggyOrdering()) {
      throw forbidden('Ordering through Swiggy from Bell is switched off on this server. Pay in the Swiggy app instead.', 'swiggy_ordering_off');
    }
  }

  // ---- the student's Swiggy orders, live ----
  /** Swiggy wants an address to ask for orders, but answers for all of them. */
  async orders(userId: string, opts: { activeOnly?: boolean; count?: number } = {}) {
    const a = await this.addresses(userId);
    const addressId = a.defaultAddressId ?? a.addresses[0]?.id;
    if (!addressId) return [];
    this.limit(userId);
    const d = await this.mcp.call<any>(userId, 'food', 'get_food_orders', { addressId, activeOnly: !!opts.activeOnly, orderCount: opts.count ?? 10 });
    return ((d.orders ?? []) as any[]).map(foodOrder);
  }
  async activeOrders(userId: string) {
    return { orders: (await this.orders(userId, { activeOnly: true })).filter((o) => o.active) };
  }
  async track(userId: string, orderId: string) {
    this.limit(userId, 2);
    const [t, s] = await Promise.all([
      this.mcp.call<any>(userId, 'food', 'track_food_order', { orderId }),
      this.mcp.call<any>(userId, 'food', 'get_food_delivery_status', { orderId }).catch(() => null),
    ]);
    const one = ((t.orders ?? []) as any[]).find((o) => String(o.orderId) === orderId);
    if (!one && !s) throw notFound('Swiggy order');
    return trackView(orderId, one, s);
  }

  /**
   * "My usual": dishes the student has ordered on Swiggy before that are on this run tonight.
   * Read once for this request; the order history is not kept or used for anything else.
   */
  async usual(userId: string, runId: string) {
    const run = await this.catalog.runDetail(runId);
    const past = await this.orders(userId, { count: 15 });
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
