import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import type { Db } from '../db/client';
import { campuses, creditEntries, handoverPoints, notifications, orders, users } from '../db/schema';
import { CLOCK, Clock, DB } from '../common/tokens';
import { bad, forbidden, notFound } from '../common/errors';
import { istAt, istDate } from '../domain/time';

@Injectable()
export class AccountService {
  constructor(@Inject(DB) private db: Db, @Inject(CLOCK) private clock: Clock) {}

  async me(userId: string) {
    const u = await this.db.query.users.findFirst({ where: eq(users.id, userId) });
    if (!u) throw notFound('User');
    const campus = u.campusId ? await this.db.query.campuses.findFirst({ where: eq(campuses.id, u.campusId) }) : null;
    const point = u.defaultHandoverPointId ? await this.db.query.handoverPoints.findFirst({ where: eq(handoverPoints.id, u.defaultHandoverPointId) }) : null;
    return {
      id: u.id, name: u.name, phone: u.phone, type: u.type,
      campus: campus ? { id: campus.id, name: campus.name } : null,
      pickupPoint: point ? { id: point.id, name: point.name, lane: point.lane } : null,
      creditBalancePaise: await this.balance(userId),
      womenOnlyAccess: u.womenOnlyAccess,
      canChangeCampus: !u.campusId || !(await this.hasOrders(userId)),
    };
  }

  private async hasOrders(userId: string): Promise<boolean> {
    const [o] = await this.db.select({ id: orders.id }).from(orders).where(eq(orders.userId, userId)).limit(1);
    return !!o;
  }

  /**
   * Set name, college and default pickup point. The pickup point must be on that college.
   * A user picks their college freely until their first order; after that only the college
   * can move them (SEC-04). Women-only desks need a resident verified by the college.
   */
  async update(userId: string, input: { name?: string; type?: 'student' | 'staff' | 'visitor'; campusId?: string; joinCode?: string; defaultHandoverPointId?: string; pushToken?: string }) {
    const u = await this.db.query.users.findFirst({ where: eq(users.id, userId) });
    if (!u) throw notFound('User');
    if (input.campusId && u.campusId && input.campusId !== u.campusId && (await this.hasOrders(userId))) {
      throw forbidden('Your college is set. Ask your college to move your account.', 'campus_locked');
    }
    if (input.campusId && input.campusId !== u.campusId) {
      // Joining a college needs the code the college gives its students.
      const c = await this.db.query.campuses.findFirst({ where: eq(campuses.id, input.campusId) });
      if (!c || !c.active) throw notFound('College');
      const norm = (x: string) => x.replace(/[\s-]/g, '').toUpperCase();
      if (c.joinCode && (!input.joinCode || norm(input.joinCode) !== norm(c.joinCode))) {
        throw forbidden(input.joinCode ? 'That college code is not right. Check the notice board or your class group.' : `Enter the college code for ${c.name}.`, 'bad_join_code');
      }
    }
    const campusId = input.campusId ?? u.campusId;
    if (input.defaultHandoverPointId) {
      const p = await this.db.query.handoverPoints.findFirst({ where: eq(handoverPoints.id, input.defaultHandoverPointId) });
      if (!p || p.campusId !== campusId) throw bad('bad_pickup_point', 'That pickup point is not on your college');
      if (p.womenOnly && !u.womenOnlyAccess) {
        throw forbidden(`${p.name} is for verified residents. Ask your warden to add your number.`, 'women_only');
      }
    }
    if (input.campusId && input.campusId !== u.campusId && !input.defaultHandoverPointId) {
      // Changing college clears the old pickup point.
      await this.db.update(users).set({ defaultHandoverPointId: null }).where(eq(users.id, userId));
    }
    await this.db.update(users).set({
      ...(input.name ? { name: input.name.trim() } : {}), ...(input.type ? { type: input.type } : {}),
      ...(input.campusId ? { campusId: input.campusId } : {}), ...(input.defaultHandoverPointId ? { defaultHandoverPointId: input.defaultHandoverPointId } : {}),
      ...(input.pushToken ? { pushToken: input.pushToken } : {}),
    }).where(eq(users.id, userId));
    return this.me(userId);
  }

  async balance(userId: string): Promise<number> {
    const [r] = await this.db.select({ s: sql<number>`coalesce(sum(${creditEntries.amountPaise}),0)::int` }).from(creditEntries).where(eq(creditEntries.userId, userId));
    return r.s;
  }

  async credits(userId: string) {
    const entries = await this.db.select().from(creditEntries).where(eq(creditEntries.userId, userId)).orderBy(desc(creditEntries.createdAt)).limit(100);
    return { balancePaise: await this.balance(userId), entries: entries.map((e) => ({ amountPaise: e.amountPaise, reason: e.reason, orderId: e.orderId, at: e.createdAt })) };
  }

  /** Visible savings against normal on-demand delivery fees. */
  async savings(userId: string) {
    const monthStart = istAt(`${istDate(this.clock.now()).slice(0, 7)}-01`, '00:00');
    const q = (since?: Date) => this.db.select({
      orders: sql<number>`count(*)::int`,
      paidFees: sql<number>`coalesce(sum(${orders.feePaise}),0)::int`,
      onDemandFees: sql<number>`coalesce(sum(${orders.onDemandFeePaise}),0)::int`,
    }).from(orders).where(and(eq(orders.userId, userId), inArray(orders.status, ['collected', 'last_bite', 'at_handover', 'locked', 'packed', 'in_transit', 'open']),
      since ? gte(orders.createdAt, since) : sql`true`));
    const [[month], [all]] = await Promise.all([q(monthStart), q()]);
    const view = (r: typeof month) => ({ orders: r.orders, feesPaidPaise: r.paidFees, onDemandFeesPaise: r.onDemandFees, savedPaise: Math.max(0, r.onDemandFees - r.paidFees) });
    return { thisMonth: view(month), allTime: view(all) };
  }

  async notifications(userId: string) {
    return this.db.select({ id: notifications.id, kind: notifications.kind, body: notifications.body, at: notifications.createdAt, orderId: notifications.orderId })
      .from(notifications).where(eq(notifications.userId, userId)).orderBy(desc(notifications.createdAt)).limit(50);
  }
}
