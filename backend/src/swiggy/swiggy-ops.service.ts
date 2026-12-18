/**
 * Swiggy for Bell ops (Swiggy uses 11 and 12, backend/README.md), on the ops person's linked Swiggy account, which acts
 * as Bell's own Swiggy account:
 *
 *  - scout: restaurants near a college (search_restaurants at the college's location), to choose
 *    which to invite as run kitchens. The invitation itself happens outside the app.
 *  - linkKitchen: record a Bell kitchen's public Swiggy restaurant id, so students see its live
 *    Swiggy prices next to the run.
 *  - batch: order a whole run's dishes from a kitchen as one Swiggy order to the hostel desk, so
 *    the batch rides Swiggy's delivery fleet. The riskiest use: Swiggy orders cannot be
 *    cancelled, Swiggy's size limits are unknown, and reselling food may break Swiggy's terms.
 *    It is switched off on production until SWIGGY_BATCH_ORDERS=on (after Swiggy's written OK),
 *    needs the exact amount confirmed by a person, and is audited.
 */
import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Db } from '../db/client';
import { auditLogs, campuses, handoverPoints, kitchens, orderItems, orders, runs } from '../db/schema';
import { DB } from '../common/tokens';
import { bad, conflict, notFound } from '../common/errors';
import { SwiggyService } from './swiggy.service';
import { bestDish } from './match';

/** Orders whose food the kitchen must make (paid, not refunded or expired). */
const PAID = ['open', 'locked', 'packed', 'in_transit', 'at_handover', 'collected', 'last_bite'] as const;

@Injectable()
export class SwiggyOpsService {
  constructor(@Inject(DB) private db: Db, private swiggy: SwiggyService) {}

  async scout(userId: string, b: { campusId?: string; latitude?: number; longitude?: number; query: string }) {
    const loc = b.campusId ? await this.swiggy.campusLocation(b.campusId) : b.latitude != null && b.longitude != null ? { latitude: b.latitude, longitude: b.longitude } : null;
    if (!loc) throw bad('no_location', 'Pick a college or give a location.');
    const { restaurants } = await this.swiggy.nearby(userId, loc, b.query, 12);
    const linked = b.campusId
      ? await this.db.select({ id: kitchens.id, name: kitchens.name, swiggyRestaurantId: kitchens.swiggyRestaurantId }).from(kitchens).where(and(eq(kitchens.campusId, b.campusId), eq(kitchens.active, true)))
      : [];
    return {
      location: loc,
      restaurants: restaurants.map((r) => ({ ...r, kitchenId: linked.find((k) => k.swiggyRestaurantId === r.id)?.id ?? null })),
      kitchens: linked,
    };
  }

  async linkKitchen(userId: string, kitchenId: string, swiggyRestaurantId: string | null) {
    const k = await this.db.query.kitchens.findFirst({ where: eq(kitchens.id, kitchenId) });
    if (!k) throw notFound('Kitchen');
    if (k.type === 'instamart') throw bad('not_a_restaurant', 'Instamart is not a Swiggy restaurant.');
    await this.db.transaction(async (tx) => {
      await tx.update(kitchens).set({ swiggyRestaurantId }).where(eq(kitchens.id, kitchenId));
      await tx.insert(auditLogs).values({ actorUserId: userId, action: 'kitchen_swiggy_link', entityType: 'kitchen', entityId: kitchenId, before: { swiggyRestaurantId: k.swiggyRestaurantId }, after: { swiggyRestaurantId } });
    });
    return { kitchenId, swiggyRestaurantId };
  }

  /** What a batch order for each kitchen of a run would contain, matched to its Swiggy menu. */
  async batchPreview(userId: string, runId: string, addressId: string) {
    const run = await this.db.query.runs.findFirst({ where: eq(runs.id, runId) });
    if (!run) throw notFound('Run');
    const rows = await this.db.select({
      kitchenId: orderItems.kitchenId, name: orderItems.nameSnapshot, quantity: sql<number>`sum(${orderItems.quantity})::int`,
    }).from(orderItems).innerJoin(orders, eq(orders.id, orderItems.orderId))
      .where(and(eq(orders.runId, runId), inArray(orders.status, [...PAID])))
      .groupBy(orderItems.kitchenId, orderItems.nameSnapshot);
    const ids = [...new Set(rows.map((r) => r.kitchenId))];
    const ks = ids.length ? await this.db.select().from(kitchens).where(inArray(kitchens.id, ids)) : [];
    const out = [];
    for (const k of ks) {
      const lines = rows.filter((r) => r.kitchenId === k.id);
      if (!k.swiggyRestaurantId || k.type === 'instamart') {
        out.push({ kitchenId: k.id, kitchenName: k.name, swiggyRestaurantId: null, restaurantName: null, lines: lines.map((l) => ({ name: l.name, quantity: l.quantity, swiggy: null })), estimatePaise: null, ready: false, note: k.type === 'instamart' ? 'Instamart items are not part of a restaurant order.' : 'Link this kitchen to its Swiggy restaurant first.' });
        continue;
      }
      const menu = await this.swiggy.allDishes(userId, k.swiggyRestaurantId, { addressId });
      const matched = lines.map((l) => {
        const best = bestDish(l.name, menu.dishes.filter((d) => d.inStock && !d.customisable));
        return { name: l.name, quantity: l.quantity, swiggy: best ? { itemId: best.id, name: best.name, pricePaise: best.pricePaise } : null };
      });
      const ready = menu.restaurant.isOpen && matched.every((m) => m.swiggy);
      out.push({
        kitchenId: k.id, kitchenName: k.name, swiggyRestaurantId: k.swiggyRestaurantId, restaurantName: menu.restaurant.name, lines: matched,
        estimatePaise: matched.reduce((a, m) => a + (m.swiggy?.pricePaise ?? 0) * m.quantity, 0), ready,
        note: !menu.restaurant.isOpen ? 'The restaurant is closed on Swiggy right now.' : ready ? null : 'Some dishes are not on its Swiggy menu; order those another way.',
      });
    }
    return { runId, runName: run.name, kitchens: out };
  }

  private async batchFor(userId: string, runId: string, kitchenId: string, addressId: string) {
    const p = await this.batchPreview(userId, runId, addressId);
    const k = p.kitchens.find((x) => x.kitchenId === kitchenId);
    if (!k) throw notFound('Kitchen in this run');
    if (!k.ready || !k.swiggyRestaurantId) throw conflict('batch_not_ready', k.note ?? 'This batch cannot be ordered on Swiggy.');
    return k;
  }

  /** Fills Bell's Swiggy cart with one kitchen's batch and returns Swiggy's bill. Orders nothing. */
  async batchCart(userId: string, b: { runId: string; kitchenId: string; addressId: string; replace?: boolean }) {
    this.swiggy.assertOrdering(true);
    const k = await this.batchFor(userId, b.runId, b.kitchenId, b.addressId);
    return this.swiggy.fillCart(userId, {
      addressId: b.addressId, restaurantId: k.swiggyRestaurantId!, restaurantName: k.restaurantName ?? undefined, replace: b.replace,
      items: k.lines.map((l) => ({ menuItemId: l.swiggy!.itemId, quantity: l.quantity })),
    });
  }

  /** Places the batch order, after a person confirmed Swiggy's exact total. */
  async batchPlace(userId: string, b: { runId: string; kitchenId: string; addressId: string; paymentMethod: string; expectedToPayPaise: number }) {
    this.swiggy.assertOrdering(true);
    const k = await this.batchFor(userId, b.runId, b.kitchenId, b.addressId);
    // The cart must hold exactly this batch (nobody changed it in between).
    const cart = await this.swiggy.cartOrNull(userId, b.addressId);
    const want = new Map(k.lines.map((l) => [l.swiggy!.itemId, l.quantity]));
    const same = !!cart && cart.restaurant?.id === k.swiggyRestaurantId && cart.items.length === want.size && cart.items.every((i) => i.menuItemId && want.get(i.menuItemId) === i.quantity);
    if (!same) throw conflict('batch_cart_changed', 'Bell\'s Swiggy cart no longer holds this batch. Fill it again.');
    return this.swiggy.placeFoodOrder(userId, b, { entityType: 'run', entityId: b.runId });
  }

  /** The run's desks, to save one as an address in Bell's Swiggy account. */
  async desks(runId: string) {
    const run = await this.db.query.runs.findFirst({ where: eq(runs.id, runId) });
    if (!run) throw notFound('Run');
    const [c] = await this.db.select({ name: campuses.name }).from(campuses).where(eq(campuses.id, run.campusId));
    const points = await this.db.select({ id: handoverPoints.id, name: handoverPoints.name }).from(handoverPoints).where(and(eq(handoverPoints.campusId, run.campusId), eq(handoverPoints.active, true)));
    return { campus: c?.name ?? null, points };
  }
}
