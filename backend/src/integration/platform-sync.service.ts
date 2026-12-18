import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, gt, isNotNull, isNull, ne, or } from 'drizzle-orm';
import type { Db } from '../db/client';
import { kitchens, orderPlatformSync, orders, runs, users } from '../db/schema';
import { CLOCK, Clock, DB } from '../common/tokens';
import { addMin } from '../domain/time';
import { PlatformClient } from './platform';

/** How a Bell order reads in Swiggy's Orders tab. */
const SWIGGY_STATUS: Record<string, string> = {
  open: 'confirmed', locked: 'preparing', packed: 'preparing', in_transit: 'on_the_way', at_handover: 'ready_for_pickup',
  collected: 'collected', last_bite: 'not_collected', refunded: 'refunded', expired: 'refunded',
};
const LOOKBACK_MIN = 7 * 24 * 60;

/**
 * Keeps Swiggy's order history in step with Bell. Each scheduler tick sends Swiggy the paid
 * orders of Swiggy customers whose status changed since Swiggy last heard, then records what
 * was sent. A failed call is simply retried on the next tick. Bell code that changes an order's
 * status never has to remember to tell Swiggy.
 */
@Injectable()
export class PlatformSyncService {
  private log = new Logger('SwiggyPlatform');

  constructor(@Inject(DB) private db: Db, @Inject(CLOCK) private clock: Clock, private platform: PlatformClient) {}

  async syncOrders(limit = 100): Promise<number> {
    const since = addMin(this.clock.now(), -LOOKBACK_MIN);
    const changed = await this.db.select({
      id: orders.id, status: orders.status, bagCode: orders.bagCode, totalPaise: orders.totalPaise, paidAt: orders.paidAt,
      collectedAt: orders.collectedAt, swiggyUserId: users.swiggyUserId, run: runs.name, readyAt: runs.readyAt, windowEndAt: runs.windowEndAt,
      kitchen: kitchens.name,
    })
      .from(orders)
      .innerJoin(users, eq(users.id, orders.userId))
      .innerJoin(runs, eq(runs.id, orders.runId))
      .innerJoin(kitchens, eq(kitchens.id, orders.kitchenId))
      .leftJoin(orderPlatformSync, eq(orderPlatformSync.orderId, orders.id))
      .where(and(
        isNotNull(users.swiggyUserId), isNotNull(orders.paidAt), gt(orders.createdAt, since),
        or(isNull(orderPlatformSync.orderId), ne(orderPlatformSync.status, orders.status)),
      ))
      .orderBy(orders.paidAt)
      .limit(limit);
    if (!changed.length) return 0;

    await this.platform.post('/bell/v1/orders', {
      orders: changed.map((o) => ({
        bellOrderId: o.id, swiggyUserId: o.swiggyUserId, status: SWIGGY_STATUS[o.status] ?? o.status, bellStatus: o.status,
        title: `${o.run} · ${o.kitchen}`, subtitle: `Bag ${o.bagCode}`, totalPaise: o.totalPaise,
        placedAt: o.paidAt, readyAt: o.readyAt, windowEndAt: o.windowEndAt, collectedAt: o.collectedAt,
        // Opens this order inside the Bell tab of the Swiggy app.
        deepLink: `/orders/${o.id}`,
      })),
    });
    const now = this.clock.now();
    for (const o of changed) {
      await this.db.insert(orderPlatformSync).values({ orderId: o.id, status: o.status, syncedAt: now })
        .onConflictDoUpdate({ target: orderPlatformSync.orderId, set: { status: o.status, syncedAt: now } });
    }
    return changed.length;
  }

  /** Scheduler step: never lets a Swiggy outage stop the rest of the tick. */
  async tick(): Promise<number> {
    try { return await this.syncOrders(); } catch (e) { this.log.warn(`Order history sync failed, retrying next tick: ${(e as Error).message}`); return 0; }
  }
}

// Kept for tests: the full mapping Swiggy's Orders tab receives.
export const swiggyOrderStatus = (bellStatus: string) => SWIGGY_STATUS[bellStatus] ?? bellStatus;
