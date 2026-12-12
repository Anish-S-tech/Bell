import { Inject, Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client';
import { handoverPoints, kitchens, orders, runs, shareLinks, users } from '../db/schema';
import { CLOCK, Clock, DB } from '../common/tokens';
import { bad, conflict, notFound } from '../common/errors';
import { shareCode } from '../domain/codes';
import { CatalogService, LANE_POINT_TYPES } from './catalog.service';
import { OrdersService } from './orders.service';

/**
 * Bell Share (SS-1): one link for a room or group of friends. Each friend adds and pays for
 * their own items; nobody sees the group total (SYS-010).
 */
@Injectable()
export class ShareService {
  constructor(@Inject(DB) private db: Db, @Inject(CLOCK) private clock: Clock, private catalog: CatalogService, private ordersSvc: OrdersService) {}

  async create(hostUserId: string, input: { runId: string; kitchenId: string; handoverPointId: string }) {
    const run = await this.db.query.runs.findFirst({ where: eq(runs.id, input.runId) });
    if (!run) throw notFound('Run');
    if (run.status !== 'open' || this.clock.now() >= run.lockAt) throw conflict('run_closed', 'This run is not taking orders');
    const kitchen = await this.db.query.kitchens.findFirst({ where: eq(kitchens.id, input.kitchenId) });
    if (!kitchen || kitchen.campusId !== run.campusId || kitchen.type === 'instamart') throw bad('bad_kitchen', 'Pick a kitchen on this campus');
    const point = await this.db.query.handoverPoints.findFirst({ where: eq(handoverPoints.id, input.handoverPointId) });
    if (!point || point.campusId !== run.campusId || !LANE_POINT_TYPES[run.lane].includes(point.type)) throw bad('bad_pickup_point', 'Pick a pickup point for this run');
    if (run.womenOnly && !point.womenOnly) throw bad('bad_pickup_point', 'This run delivers only to the women\'s hostel desk');
    const [link] = await this.db.insert(shareLinks).values({ code: shareCode(), runId: run.id, kitchenId: kitchen.id, handoverPointId: point.id, hostUserId, createdAt: this.clock.now() }).returning();
    return { code: link.code, url: `https://swiggy.com/bell/s/${link.code}`, run: run.name, kitchen: kitchen.name, pickupPoint: point.name, orderBy: run.lockAt };
  }

  /** What anyone opening the link sees. Member names, never amounts. */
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
    const paidMembers = await this.ordersSvc.distinctPaidMembers(this.db, link.id);
    const rule = await this.catalog.feeRule(this.db, run!.campusId, run!.lane, run!.serviceDate);
    const menu = (await this.catalog.runDetail(run!.id)).menu.filter((m) => m.kitchenId === kitchen!.id || m.kitchenType === 'instamart');
    return {
      code: link.code, status: link.status, host: host!.name, youAreHost: viewerId === link.hostUserId,
      run: { id: run!.id, name: run!.name, orderBy: run!.lockAt, readyAt: run!.readyAt, windowEndAt: run!.windowEndAt },
      kitchen: kitchen!.name, pickupPoint: point!.name,
      members: members.map((m) => ({ name: m.name, paid: m.paid })),
      paidMembers, hostFreeAt: rule.hostFreeMinMembers, hostRidesFree: paidMembers >= rule.hostFreeMinMembers,
      menu,
    };
  }
}
