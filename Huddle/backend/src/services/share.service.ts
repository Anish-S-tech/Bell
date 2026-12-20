import { Inject, Injectable } from '@nestjs/common';
import { and, eq, or, sql } from 'drizzle-orm';
import type { Db } from '../db/client';
import { handoverPoints, kitchens, menuItems, orders, runMenuItems, runs, runSchedules, shareLinks, users } from '../db/schema';
import { CLOCK, Clock, DB } from '../common/tokens';
import { bad, conflict, notFound } from '../common/errors';
import { shareCode } from '../domain/codes';
import { addMin } from '../domain/time';
import { OWN_BIKE_MAX_BAGS, OWN_BIKE_PAISE } from '../domain/vehicles';
import { CatalogService, LANE_POINT_TYPES } from './catalog.service';
import { OrdersService } from './orders.service';

/**
 * Bell Share (SS-1): one link for a room or group of friends. Each friend adds and pays for
 * their own items; nobody sees what anyone else spent (SYS-010). A group filling its own bike sees
 * one shared total, because that total is what earns the bike.
 */
@Injectable()
export class ShareService {
  constructor(@Inject(DB) private db: Db, @Inject(CLOCK) private clock: Clock, private catalog: CatalogService, private ordersSvc: OrdersService) {}

  async create(hostUserId: string, input: { runId: string; kitchenId: string; handoverPointId: string; ownBike?: boolean }) {
    let run = await this.db.query.runs.findFirst({ where: eq(runs.id, input.runId) });
    if (!run) throw notFound('Run');
    if (run.status !== 'open' || this.clock.now() >= run.lockAt) throw conflict('run_closed', 'This run is not taking orders');
    const kitchen = await this.db.query.kitchens.findFirst({ where: eq(kitchens.id, input.kitchenId) });
    if (!kitchen || kitchen.campusId !== run.campusId) throw bad('bad_kitchen', 'Pick a kitchen on this campus');
    const point = await this.db.query.handoverPoints.findFirst({ where: eq(handoverPoints.id, input.handoverPointId) });
    if (!point || point.campusId !== run.campusId || !LANE_POINT_TYPES[run.lane].includes(point.type)) throw bad('bad_pickup_point', 'Pick a pickup point for this run');
    if (run.womenOnly && !point.womenOnly) throw bad('bad_pickup_point', 'This run delivers only to the women\'s hostel desk');
    if (input.ownBike) {
      if (run.lane !== 'L2' || run.kind === 'group') throw bad('no_own_bike', 'Only a hostel batch can be split into a bike of your own');
      run = await this.ownBatch(run, kitchen.id);
    }
    const [link] = await this.db.insert(shareLinks).values({ code: shareCode(), runId: run.id, kitchenId: kitchen.id, handoverPointId: point.id, hostUserId, createdAt: this.clock.now() }).returning();
    return { code: link.code, url: `https://swiggy.com/bell/s/${link.code}`, runId: run.id, run: run.name, kitchen: kitchen.name, pickupPoint: point.name, orderBy: run.lockAt, readyAt: run.readyAt };
  }

  /**
   * A bike of their own for one group: the same kitchen, sooner than the shared batch. It closes
   * before the shared one does, so a group that stays small can still ride with everyone else.
   */
  private async ownBatch(parent: typeof runs.$inferSelect, kitchenId: string) {
    const now = this.clock.now(), plan = parent.scheduleId ? await this.db.query.runSchedules.findFirst({ where: eq(runSchedules.id, parent.scheduleId) }) : null;
    // Counted from when tonight's batches open, or from now if that has passed.
    const evening = addMin(parent.readyAt, -(plan?.openOffsetMin ?? 220)), from = evening > now && evening < addMin(parent.lockAt, -1) ? evening : now;
    const lockAt = new Date(Math.min(+addMin(from, 20), +addMin(parent.lockAt, -1))), readyAt = addMin(lockAt, 50);
    return this.db.transaction(async (tx) => {
      const [run] = await tx.insert(runs).values({
        campusId: parent.campusId, name: 'Own bike', lane: 'L2', kind: 'group', parentRunId: parent.id, serviceDate: parent.serviceDate, womenOnly: parent.womenOnly,
        opensAt: new Date(Math.min(+now, +lockAt)), lockAt, packBy: addMin(readyAt, -25), readyAt, windowEndAt: addMin(readyAt, 10), lastBiteAt: addMin(readyAt, 30), capacity: OWN_BIKE_MAX_BAGS, status: 'open',
      }).returning();
      const menu = await tx.select({ row: runMenuItems }).from(runMenuItems).innerJoin(menuItems, eq(menuItems.id, runMenuItems.menuItemId)).innerJoin(kitchens, eq(kitchens.id, menuItems.kitchenId))
        .where(and(eq(runMenuItems.runId, parent.id), or(eq(kitchens.id, kitchenId), eq(kitchens.type, 'instamart'))));
      await tx.insert(runMenuItems).values(menu.map((m) => ({ ...m.row, runId: run.id })));
      return run;
    });
  }

  /** What anyone opening the link sees. Member names, never who spent what. */
  async view(code: string, viewerId?: string) {
    const link = await this.db.query.shareLinks.findFirst({ where: eq(shareLinks.code, code.toUpperCase()) });
    if (!link) throw notFound('Group link');
    const [run, kitchen, point, host] = await Promise.all([
      this.db.query.runs.findFirst({ where: eq(runs.id, link.runId) }),
      this.db.query.kitchens.findFirst({ where: eq(kitchens.id, link.kitchenId) }),
      this.db.query.handoverPoints.findFirst({ where: eq(handoverPoints.id, link.handoverPointId) }),
      this.db.query.users.findFirst({ where: eq(users.id, link.hostUserId) }),
    ]);
    const members = await this.db.select({ name: users.name, userId: users.id, paid: sql<boolean>`${orders.paidAt} is not null` })
      .from(orders).innerJoin(users, eq(users.id, orders.userId))
      .where(and(eq(orders.shareLinkId, link.id), sql`${orders.status} not in ('expired', 'pending_payment')`));
    const [spent] = run!.kind === 'group' ? await this.db.select({ paise: sql<number>`coalesce(sum(${orders.foodPaise}), 0)::int` }).from(orders).where(and(eq(orders.runId, run!.id), eq(orders.status, 'open'))) : [{ paise: 0 }];
    const paidMembers = await this.ordersSvc.distinctPaidMembers(this.db, link.id);
    const rule = await this.catalog.feeRule(this.db, run!.campusId, run!.lane, run!.serviceDate);
    const menu = (await this.catalog.runDetail(run!.id)).menu.filter((m) => m.kitchenId === kitchen!.id || m.kitchenType === 'instamart');
    return {
      code: link.code, status: link.status, host: host!.name, youAreHost: viewerId === link.hostUserId,
      /** Their own bike, and the food value it takes; null on a shared batch. */
      ownBike: run!.kind === 'group' ? { needsPaise: OWN_BIKE_PAISE, paidPaise: spent.paise, ready: spent.paise >= OWN_BIKE_PAISE } : null,
      run: { id: run!.id, name: run!.name, orderBy: run!.lockAt, readyAt: run!.readyAt, windowEndAt: run!.windowEndAt },
      kitchen: kitchen!.name, pickupPoint: point!.name,
      members: members.map((m) => ({ name: m.name, paid: m.paid })),
      paidMembers, hostFreeAt: rule.hostFreeMinMembers, hostRidesFree: paidMembers >= rule.hostFreeMinMembers,
      menu,
    };
  }
}
