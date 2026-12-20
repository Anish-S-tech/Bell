import { Inject, Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import {
  auditLogs, campusCalendar, handoverPoints, kitchens, laneSwitches, menuItems, messMenuDays, orders, payments, runMenuItems,
  runSchedules, runs, scheduleMenuItems, creditEntries, users, campuses,
} from '../db/schema';
import { CLOCK, Clock, DB } from '../common/tokens';
import { assertCampusAdmin, isOps, Principal } from '../common/auth';
import { bad, conflict, forbidden, notFound } from '../common/errors';
import { recordScan } from '../common/ledger';
import { NotifyService } from './notify.service';
import { PaymentsService } from './payments.service';
import { SchedulerService } from './scheduler.service';
import { opsCollegesOverview, runSummary } from './ledger-queries';
import { istDate } from '../domain/time';

type Lane = 'L1' | 'L2' | 'L3';

/** Campus Profile (SS-5), Kitchen Profile and Run Menu (SS-6), and run control. Every change is audited. */
@Injectable()
export class AdminService {
  constructor(
    @Inject(DB) private db: Db, @Inject(CLOCK) private clock: Clock,
    private notify: NotifyService, private payments: PaymentsService, private scheduler: SchedulerService,
  ) {}

  private async audit(tx: Tx, p: Principal, action: string, entityType: string, entityId: string, before: unknown, after: unknown) {
    await tx.insert(auditLogs).values({ actorUserId: p.id, action, entityType, entityId, before: before as any, after: after as any, occurredAt: this.clock.now() });
  }

  /**
   * SEC-04: only ops moves a user to another college (a support case, e.g. a student whose
   * college email is not working yet). Users are found by phone. Audited.
   */
  async updateMember(p: Principal, campusId: string, input: { phone: string; moveHere: true }) {
    assertCampusAdmin(p, campusId);
    if (!isOps(p)) throw forbidden('Only Bell ops can move a user to another college');
    return this.db.transaction(async (tx) => {
      const [before] = await tx.select().from(users).where(eq(users.phone, input.phone));
      if (!before) throw notFound('User');
      if (before.campusId === campusId) return { userId: before.id, name: before.name, campusId };
      const [after] = await tx.update(users).set({
        campusId, defaultHandoverPointId: null, verifiedVia: 'ops', verifiedAt: this.clock.now(), verifiedUntil: null, email: null,
      }).where(eq(users.id, before.id)).returning();
      await this.audit(tx, p, 'update', 'user_access', before.id,
        { campusId: before.campusId, verifiedVia: before.verifiedVia }, { campusId: after.campusId, verifiedVia: after.verifiedVia });
      return { userId: after.id, name: after.name, campusId: after.campusId };
    });
  }

  /** The college code students enter to join. Campus staff share it on the notice board. */
  async joinCode(p: Principal, campusId: string) {
    assertCampusAdmin(p, campusId);
    const c = await this.db.query.campuses.findFirst({ where: eq(campuses.id, campusId) });
    if (!c) throw notFound('College');
    return { campusId, joinCode: c.joinCode, emailDomains: c.emailDomains };
  }

  /** New college code (e.g. after it leaked). Students who already joined stay joined. */
  async rotateJoinCode(p: Principal, campusId: string) {
    assertCampusAdmin(p, campusId, ['campus_admin']);
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const code = Array.from(randomBytes(8), (b) => alphabet[b % alphabet.length]).join('');
    return this.db.transaction(async (tx) => {
      const [before] = await tx.select({ joinCode: campuses.joinCode }).from(campuses).where(eq(campuses.id, campusId));
      await tx.update(campuses).set({ joinCode: code }).where(eq(campuses.id, campusId));
      await this.audit(tx, p, 'rotate', 'join_code', campusId, { set: !!before?.joinCode }, { set: true });
      return { campusId, joinCode: code };
    });
  }

  /** SYS-060 kill switch. Takes effect from the next run: runs already open finish normally. */
  async setLane(p: Principal, campusId: string, lane: Lane, enabled: boolean) {
    assertCampusAdmin(p, campusId);
    return this.db.transaction(async (tx) => {
      const [before] = await tx.select().from(laneSwitches).where(and(eq(laneSwitches.campusId, campusId), eq(laneSwitches.lane, lane)));
      const [after] = await tx.insert(laneSwitches).values({ campusId, lane, enabled, changedBy: p.id, changedAt: this.clock.now() })
        .onConflictDoUpdate({ target: [laneSwitches.campusId, laneSwitches.lane], set: { enabled, changedBy: p.id, changedAt: this.clock.now() } }).returning();
      await this.audit(tx, p, enabled ? 'lane_on' : 'lane_off', 'lane_switch', `${campusId}:${lane}`, before ?? null, after);
      return { lane, enabled, effective: 'from the next run' };
    });
  }

  async setStudentRewards(p: Principal, campusId: string, required: boolean) {
    assertCampusAdmin(p, campusId);
    return this.db.transaction(async (tx) => {
      const [before] = await tx.select({ requireStudentRewards: campuses.requireStudentRewards }).from(campuses).where(eq(campuses.id, campusId));
      if (!before) throw notFound('Campus');
      await tx.update(campuses).set({ requireStudentRewards: required }).where(eq(campuses.id, campusId));
      await this.audit(tx, p, required ? 'student_rewards_on' : 'student_rewards_off', 'campus', campusId, before, { requireStudentRewards: required });
      return { requireStudentRewards: required, effective: 'from the next order' };
    });
  }

  async upsertHandoverPoint(p: Principal, campusId: string, id: string | undefined, input: Partial<typeof handoverPoints.$inferInsert>) {
    assertCampusAdmin(p, campusId, ['campus_admin']);
    return this.db.transaction(async (tx) => {
      if (id) {
        const [before] = await tx.select().from(handoverPoints).where(and(eq(handoverPoints.id, id), eq(handoverPoints.campusId, campusId)));
        if (!before) throw notFound('Pickup point');
        const [after] = await tx.update(handoverPoints).set({ ...input, campusId }).where(eq(handoverPoints.id, id)).returning();
        await this.audit(tx, p, 'update', 'handover_point', id, before, after);
        return after;
      }
      const [row] = await tx.insert(handoverPoints).values({ ...(input as any), campusId }).returning();
      await this.audit(tx, p, 'create', 'handover_point', row.id, null, row);
      return row;
    });
  }

  /** SYS-062 whitelist, and kitchen profile fields. */
  async updateKitchen(p: Principal, kitchenId: string, input: Partial<Pick<typeof kitchens.$inferInsert, 'whitelisted' | 'active' | 'maxBatch' | 'closesAt' | 'opensAt' | 'whatsappPhone' | 'rideMinutes'>>) {
    const k = await this.db.query.kitchens.findFirst({ where: eq(kitchens.id, kitchenId) });
    if (!k) throw notFound('Kitchen');
    assertCampusAdmin(p, k.campusId);
    return this.db.transaction(async (tx) => {
      const [after] = await tx.update(kitchens).set(input).where(eq(kitchens.id, kitchenId)).returning();
      await this.audit(tx, p, 'update', 'kitchen', kitchenId, k, after);
      return after;
    });
  }

  async upsertMenuItem(p: Principal, kitchenId: string, id: string | undefined, input: Partial<typeof menuItems.$inferInsert>) {
    const k = await this.db.query.kitchens.findFirst({ where: eq(kitchens.id, kitchenId) });
    if (!k) throw notFound('Kitchen');
    assertCampusAdmin(p, k.campusId, ['campus_admin']);
    return this.db.transaction(async (tx) => {
      if (id) {
        const [before] = await tx.select().from(menuItems).where(and(eq(menuItems.id, id), eq(menuItems.kitchenId, kitchenId)));
        if (!before) throw notFound('Menu item');
        const [after] = await tx.update(menuItems).set({ ...input, kitchenId }).where(eq(menuItems.id, id)).returning();
        await this.audit(tx, p, 'update', 'menu_item', id, before, after);
        return after;
      }
      const [row] = await tx.insert(menuItems).values({ ...(input as any), kitchenId }).returning();
      await this.audit(tx, p, 'create', 'menu_item', row.id, null, row);
      return row;
    });
  }

  /** Mess menu, entered by hand when the mess changes it. Internal signal only. */
  async putMessMenu(p: Principal, campusId: string, days: { menuDate: string; meal: string; dishes: string; menuFactor: number }[]) {
    assertCampusAdmin(p, campusId, ['campus_admin']);
    return this.db.transaction(async (tx) => {
      for (const d of days) {
        await tx.insert(messMenuDays).values({ campusId, menuDate: d.menuDate, meal: d.meal, dishes: d.dishes, menuFactor: d.menuFactor.toFixed(2) })
          .onConflictDoUpdate({ target: [messMenuDays.campusId, messMenuDays.menuDate, messMenuDays.meal], set: { dishes: d.dishes, menuFactor: d.menuFactor.toFixed(2) } });
      }
      await this.audit(tx, p, 'put', 'mess_menu', campusId, null, { days: days.length });
      return { saved: days.length };
    });
  }

  async addCalendar(p: Principal, campusId: string, input: { kind: 'exam' | 'fest' | 'holiday'; label: string; startDate: string; endDate: string }) {
    assertCampusAdmin(p, campusId);
    return this.db.transaction(async (tx) => {
      const [row] = await tx.insert(campusCalendar).values({ ...input, campusId }).returning();
      await this.audit(tx, p, 'create', 'calendar', row.id, null, row);
      return row;
    });
  }

  async listSchedules(p: Principal, campusId: string) {
    assertCampusAdmin(p, campusId);
    const list = await this.db.select().from(runSchedules).where(eq(runSchedules.campusId, campusId)).orderBy(asc(runSchedules.readyTime));
    const items = list.length ? await this.db.select({ scheduleId: scheduleMenuItems.scheduleId, name: menuItems.name, id: menuItems.id })
      .from(scheduleMenuItems).innerJoin(menuItems, eq(menuItems.id, scheduleMenuItems.menuItemId)).where(inArray(scheduleMenuItems.scheduleId, list.map((s) => s.id))) : [];
    return list.map((s) => ({ ...s, menu: items.filter((i) => i.scheduleId === s.id).map((i) => ({ id: i.id, name: i.name })) }));
  }

  async upsertSchedule(p: Principal, campusId: string, id: string | undefined, input: Partial<typeof runSchedules.$inferInsert> & { menuItemIds?: string[] }) {
    assertCampusAdmin(p, campusId, ['campus_admin']);
    const { menuItemIds, ...fields } = input;
    return this.db.transaction(async (tx) => {
      let row;
      if (id) {
        const [before] = await tx.select().from(runSchedules).where(and(eq(runSchedules.id, id), eq(runSchedules.campusId, campusId)));
        if (!before) throw notFound('Schedule');
        [row] = await tx.update(runSchedules).set({ ...fields, campusId }).where(eq(runSchedules.id, id)).returning();
        await this.audit(tx, p, 'update', 'run_schedule', id, before, row);
      } else {
        [row] = await tx.insert(runSchedules).values({ ...(fields as any), campusId }).returning();
        await this.audit(tx, p, 'create', 'run_schedule', row.id, null, row);
      }
      if (menuItemIds) {
        await tx.delete(scheduleMenuItems).where(eq(scheduleMenuItems.scheduleId, row.id));
        if (menuItemIds.length) await tx.insert(scheduleMenuItems).values(menuItemIds.map((m) => ({ scheduleId: row.id, menuItemId: m })));
      }
      return row;
    });
  }

  /** Change one run's menu before it locks. */
  async setRunMenu(p: Principal, runId: string, menuItemIds: string[]) {
    const run = await this.db.query.runs.findFirst({ where: eq(runs.id, runId) });
    if (!run) throw notFound('Run');
    assertCampusAdmin(p, run.campusId, ['campus_admin']);
    if (!['scheduled', 'open'].includes(run.status)) throw conflict('run_locked', 'The run is locked; its menu cannot change');
    const items = await this.db.select({ id: menuItems.id, kitchenCampus: kitchens.campusId }).from(menuItems).innerJoin(kitchens, eq(kitchens.id, menuItems.kitchenId)).where(inArray(menuItems.id, menuItemIds));
    if (items.length !== menuItemIds.length || items.some((i) => i.kitchenCampus !== run.campusId)) throw bad('bad_items', 'Every item must belong to a kitchen on this campus');
    return this.db.transaction(async (tx) => {
      await tx.update(runMenuItems).set({ available: false }).where(eq(runMenuItems.runId, runId));
      for (const m of menuItemIds) {
        await tx.insert(runMenuItems).values({ runId, menuItemId: m }).onConflictDoUpdate({ target: [runMenuItems.runId, runMenuItems.menuItemId], set: { available: true } });
      }
      await this.audit(tx, p, 'set_menu', 'run', runId, null, { menuItemIds });
      return { runId, items: menuItemIds.length };
    });
  }

  async runsOn(p: Principal, campusId: string, date: string) {
    assertCampusAdmin(p, campusId);
    const list = await this.db.select({ id: runs.id }).from(runs).where(and(eq(runs.campusId, campusId), eq(runs.serviceDate, date))).orderBy(asc(runs.readyAt));
    return Promise.all(list.map((r) => runSummary(this.db, r.id)));
  }

  /** A run fails only if Swiggy or a partner fails (SYS-004): everyone paid is refunded in full. */
  async cancelRun(p: Principal, runId: string, reason: string) {
    const run = await this.db.query.runs.findFirst({ where: eq(runs.id, runId) });
    if (!run) throw notFound('Run');
    assertCampusAdmin(p, run.campusId, ['campus_admin']);
    if (['closed', 'cancelled'].includes(run.status)) throw conflict('run_finished', 'This run is already finished');
    const now = this.clock.now();
    return this.db.transaction(async (tx) => {
      const affected = await tx.select().from(orders).where(and(eq(orders.runId, runId), inArray(orders.status, ['pending_payment', 'open', 'locked', 'packed', 'in_transit', 'at_handover'])));
      for (const o of affected) {
        const [pay] = await tx.select().from(payments).where(and(eq(payments.orderId, o.id), eq(payments.status, 'captured')));
        if (pay) await this.payments.queueRefund(tx, pay.id, pay.amountPaise, `Run cancelled: ${reason}`, now);
        if (o.creditUsedPaise > 0) await tx.insert(creditEntries).values({ userId: o.userId, orderId: o.id, amountPaise: o.creditUsedPaise, reason: 'goodwill', note: 'Credit returned: run cancelled', createdAt: now }).onConflictDoNothing();
        await tx.update(orders).set({ status: o.status === 'pending_payment' ? 'expired' : 'refunded' }).where(eq(orders.id, o.id));
        if (o.status !== 'pending_payment') await this.notify.enqueue(tx, { userId: o.userId, orderId: o.id, runId, kind: 'general', body: `Sorry: the ${run.name} is cancelled. Bag ${o.bagCode} is refunded in full.` });
      }
      await tx.update(runs).set({ status: 'cancelled' }).where(eq(runs.id, runId));
      await recordScan(tx, { type: 'run_cancelled', at: now, actorUserId: p.id, runId, meta: { reason, orders: affected.length } });
      await this.audit(tx, p, 'cancel', 'run', runId, { status: run.status }, { status: 'cancelled', reason });
      return { cancelled: true, refundedOrders: affected.length };
    });
  }

  /** Ops overview of every college (IST month and day from the business clock). Counts only. */
  async opsColleges() {
    const now = this.clock.now();
    const today = istDate(now);
    return opsCollegesOverview(this.db, today.slice(0, 7), today, new Date(now.getTime() - 7 * 86_400_000));
  }

  /** Ops tool: run the scheduler now instead of waiting for the next tick. */
  tick() { return this.scheduler.tick(); }
}
