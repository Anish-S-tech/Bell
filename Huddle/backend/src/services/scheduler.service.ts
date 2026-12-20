import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { and, asc, eq, gte, inArray, isNull, lte, lt, ne, notInArray, or, sql, desc } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import {
  auditLogs, batchKitchens, campuses, creditEntries, deliveryBatches, handoverPoints, kitchens, lastBiteListings, menuItems, messMenuDays,
  orderItems, orders, outboxEvents, packages, payments, runMenuItems, runSchedules, runSheetLines, runSheets, runWaitlist, runs,
  scheduleMenuItems, shareLinks, staffRoles, users, vehicleAssignments, refunds,
} from '../db/schema';
import { CLOCK, Clock, DB } from '../common/tokens';
import { recordScan, recordScans } from '../common/ledger';
import { forecastOrders } from '../domain/forecast';
import { type Plate, plateFor, REPLACE_AT } from '../domain/plate';
import { conflict, notFound } from '../common/errors';
import { buildRunMessage, validateMessage } from '../domain/triggers';
import { FOOD_AGE_MAX_MIN, OWN_BIKE_PAISE, planVehicles } from '../domain/vehicles';
import { addDays, addMin, istAt, istClock, istDate, isoWeekday, istHour, rupees } from '../domain/time';
import { CatalogService, LANE_POINT_TYPES } from './catalog.service';
import { NotifyService } from './notify.service';
import { OrdersService, PAYMENT_HOLD_MIN } from './orders.service';
import { PaymentsService } from './payments.service';
import { FulfilmentService } from './fulfilment.service';
import { PlatformSyncService } from '../integration/platform-sync.service';
import { DispatchService } from '../integration/dispatch.service';

export const LATE_GRACE_MIN = 10;
export const LATE_CREDIT_PAISE = 2000;
export const OVERFLOW_WAITING = 6;
export const LAST_BITE_SHELF_MIN = 60;
/** A batch this full gets an extra one behind it, this many minutes later. */
export const EXTRA_AT = 0.8, EXTRA_AFTER_MIN = 25;

/**
 * The timetable. Each step is idempotent and driven only by timestamps already stored on
 * the run, so the worker can stop and restart at any point (and the seed can replay past
 * days through exactly this code).
 */
@Injectable()
export class SchedulerService implements OnApplicationBootstrap, OnApplicationShutdown {
  private log = new Logger('Scheduler');
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    @Inject(DB) private db: Db,
    @Inject(CLOCK) private clock: Clock,
    private catalog: CatalogService,
    private notify: NotifyService,
    private payments: PaymentsService,
    private ordersSvc: OrdersService,
    private fulfilment: FulfilmentService,
    private platformSync: PlatformSyncService,
    private dispatch: DispatchService,
  ) {}

  onApplicationBootstrap() {
    const sec = Number(process.env.SCHEDULER_TICK_SECONDS ?? 30);
    if (sec > 0) {
      this.timer = setInterval(() => this.safeTick(), sec * 1000);
      setTimeout(() => this.safeTick(), 1000);
      this.log.log(`Ticking every ${sec}s`);
    }
  }

  onApplicationShutdown() { if (this.timer) clearInterval(this.timer); }

  private async safeTick() {
    if (this.running) return;
    this.running = true;
    try { await this.tick(); } catch (e) { this.log.error((e as Error).stack); } finally { this.running = false; }
  }

  async tick() {
    const report = {
      materialised: await this.materialiseRuns(),
      opened: await this.openRuns(),
      expired: await this.expireUnpaid(),
      overflow: await this.overflow(),
      extra: await this.extraBatches(),
      locked: await this.lockDueRuns(),
      // Batched pickup jobs on Swiggy's fleet, asked for once each run locks.
      dispatched: await this.dispatch.tick(),
      late: await this.lateKitchens(),
      ready: await this.readyDue(),
      reminded: await this.reminders(),
      lastBite: await this.lastBite(),
      outbox: await this.processOutbox(),
      sent: await this.notify.dispatch(),
      // Swiggy's Orders tab follows every status change of a Swiggy customer's paid order.
      swiggyOrders: await this.platformSync.tick(),
    };
    return report;
  }

  // ---------- 1. Materialise runs from fixed schedules ----------

  async materialiseRuns(daysAhead = 2, from = 0): Promise<number> {
    const today = istDate(this.clock.now());
    const schedules = await this.db.select().from(runSchedules).where(eq(runSchedules.active, true));
    let created = 0;
    for (let d = from; d <= daysAhead; d++) {
      const date = addDays(today, d);
      for (const s of schedules) {
        if (!s.daysOfWeek.includes(isoWeekday(date))) continue;
        if (s.examOnly && !(await this.catalog.isExamDay(this.db, s.campusId, date))) continue;
        // The college's menu decides how many batches a night needs.
        if (s.kind === 'menu' && (await this.dinnerFactor(s.campusId, date)) < REPLACE_AT) continue;
        const readyAt = istAt(date, s.readyTime, s.readyDayOffset);
        const lockAt = addMin(readyAt, -s.lockOffsetMin);
        const row = await this.db.transaction(async (tx) => {
          const [run] = await tx.insert(runs).values({
            campusId: s.campusId, scheduleId: s.id, name: s.name, lane: s.lane, serviceDate: date,
            // A bike needs the bags 25 minutes early. Inside the college they only cross a counter.
            opensAt: addMin(readyAt, -s.openOffsetMin), lockAt, packBy: addMin(readyAt, s.lane === 'L1' ? -2 : -25), readyAt,
            windowEndAt: addMin(readyAt, s.windowMin), lastBiteAt: addMin(readyAt, Math.max(30, s.windowMin + 20)),
            capacity: s.capacity, slotMinutes: s.slotMinutes, slotCap: s.slotCap, womenOnly: s.womenOnly, kind: s.kind, forecastOrders: await this.forecast(tx, s, date),
          }).onConflictDoNothing().returning();
          if (!run) return null;
          const items = await tx.select().from(scheduleMenuItems).where(eq(scheduleMenuItems.scheduleId, s.id));
          if (items.length) await tx.insert(runMenuItems).values(items.map((i) => ({ runId: run.id, menuItemId: i.menuItemId })));
          await this.applyPlate(tx, run);
          return run;
        });
        if (row) created++;
      }
      await this.markLastOfNight(date);
    }
    return created;
  }

  private async dinnerFactor(campusId: string, date: string) {
    const [m] = await this.db.select({ f: messMenuDays.menuFactor }).from(messMenuDays).where(and(eq(messMenuDays.campusId, campusId), eq(messMenuDays.menuDate, date), eq(messMenuDays.meal, 'dinner')));
    return Number(m?.f ?? 1);
  }

  /** The night's last L2 run (not the women's run) gets the overflow rule (SYS-022). */
  private async markLastOfNight(date: string) {
    const list = await this.db.select().from(runs).where(and(eq(runs.serviceDate, date), eq(runs.lane, 'L2'), eq(runs.womenOnly, false), ne(runs.kind, 'group'), ne(runs.status, 'cancelled')));
    const byCampus = new Map<string, typeof list>();
    list.forEach((r) => byCampus.set(r.campusId, [...(byCampus.get(r.campusId) ?? []), r]));
    for (const rs of byCampus.values()) {
      const last = rs.sort((a, b) => +b.readyAt - +a.readyAt)[0];
      for (const r of rs) {
        const v = r.id === last.id;
        if (r.isLastOfNight !== v) await this.db.update(runs).set({ isLastOfNight: v }).where(eq(runs.id, r.id));
      }
    }
  }

  private async forecast(tx: Tx, s: typeof runSchedules.$inferSelect, date: string): Promise<number> {
    const past = await tx.select({ n: sql<number>`count(${orders.id})::int` }).from(runs)
      .leftJoin(orders, and(eq(orders.runId, runs.id), inArray(orders.status, ['collected', 'last_bite'])))
      .where(and(eq(runs.scheduleId, s.id), lt(runs.serviceDate, date))).groupBy(runs.id).orderBy(desc(runs.serviceDate)).limit(4);
    const base = past.length ? past.reduce((a, b) => a + b.n, 0) / past.length : s.capacity * 0.4;
    const [menu] = await tx.select().from(messMenuDays).where(and(eq(messMenuDays.campusId, s.campusId), eq(messMenuDays.menuDate, date), eq(messMenuDays.meal, 'dinner')));
    return forecastOrders({
      base, isoWeekday: isoWeekday(date), dayOfMonth: Number(date.slice(8, 10)),
      menuFactor: s.lane === 'L2' && menu ? Number(menu.menuFactor) : 1, examWeek: await this.catalog.isExamDay(tx, s.campusId, date),
    });
  }

  // ---------- 2. Open runs and send the trigger message ----------

  async openRuns(): Promise<number> {
    const now = this.clock.now();
    const due = await this.db.select().from(runs).where(and(eq(runs.status, 'scheduled'), lte(runs.opensAt, now)));
    for (const run of due) {
      if (!(await this.catalog.laneEnabled(this.db, run.campusId, run.lane)) || now >= run.lockAt) {
        await this.db.update(runs).set({ status: 'cancelled' }).where(eq(runs.id, run.id));
        continue;
      }
      await this.db.transaction(async (tx) => {
        await tx.update(runs).set({ status: 'open' }).where(eq(runs.id, run.id));
        await this.applyPlate(tx, run); // the mess menu may have changed since the run was scheduled
        await this.sendTrigger(tx, run);
      });
    }
    return due.length;
  }

  /** The plate rule for one evening run (domain/plate.ts). Null for canteen, outing and after-midnight runs. */
  async plate(tx: Tx | Db, run: typeof runs.$inferSelect): Promise<(Plate & { served: string[]; menuFactor: number }) | null> {
    if (run.lane !== 'L2' || istHour(run.readyAt) < 18) return null;
    const campus = await tx.query.campuses.findFirst({ where: eq(campuses.id, run.campusId) });
    const [menu] = await tx.select().from(messMenuDays).where(and(eq(messMenuDays.campusId, run.campusId), eq(messMenuDays.menuDate, run.serviceDate), eq(messMenuDays.meal, 'dinner')));
    const items = await tx.select({ id: menuItems.id, name: menuItems.name, category: menuItems.category }).from(runMenuItems)
      .innerJoin(menuItems, eq(menuItems.id, runMenuItems.menuItemId)).where(eq(runMenuItems.runId, run.id));
    const served = menu ? menu.dishes.split(',').map((d) => d.trim()) : [], menuFactor = menu ? Number(menu.menuFactor) : 1;
    return { ...plateFor({ menuFactor, served, vending: campus?.vendingItems ?? [], items }), served, menuFactor };
  }

  /** Puts the plate rule on the run's menu, unless the campus lead has set that menu by hand. */
  private async applyPlate(tx: Tx, run: typeof runs.$inferSelect) {
    const byHand = await tx.query.auditLogs.findFirst({ where: and(eq(auditLogs.entityId, run.id), eq(auditLogs.action, 'set_menu')) });
    const plate = byHand ? null : await this.plate(tx, run);
    if (!plate) return;
    await tx.update(runMenuItems).set({ available: true }).where(and(eq(runMenuItems.runId, run.id), inArray(runMenuItems.menuItemId, plate.show)));
    if (plate.hidden.length) await tx.update(runMenuItems).set({ available: false }).where(and(eq(runMenuItems.runId, run.id), inArray(runMenuItems.menuItemId, plate.hidden.map((h) => h.id))));
  }

  /** The run's message and the dishes it leads with, or null when nothing can be said. */
  async composeTrigger(tx: Tx | Db, run: typeof runs.$inferSelect) {
    const [menu] = await tx.select().from(messMenuDays).where(and(eq(messMenuDays.campusId, run.campusId), eq(messMenuDays.menuDate, run.serviceDate), eq(messMenuDays.meal, run.lane === 'L1' ? 'breakfast' : 'dinner')));
    const messDishes = menu ? menu.dishes.split(',').map((d) => d.trim()) : [];
    let items = await tx.select({ id: menuItems.id, name: menuItems.name, pricePaise: menuItems.pricePaise, mrpPaise: menuItems.mrpPaise, category: menuItems.category })
      .from(runMenuItems).innerJoin(menuItems, eq(menuItems.id, runMenuItems.menuItemId))
      .where(and(eq(runMenuItems.runId, run.id), eq(runMenuItems.available, true))).orderBy(asc(menuItems.pricePaise));
    if (!items.length) return null;
    // Never lead with a dish the mess is also serving tonight.
    items = items.filter((i) => validateMessage(i.name, messDishes).ok);
    if (!items.length) return null;
    const input = {
      runName: run.name, lane: run.lane, readyAt: run.readyAt, windowEndAt: run.windowEndAt, lockAt: run.lockAt,
      menuFactor: menu ? Number(menu.menuFactor) : 1, examWeek: await this.catalog.isExamDay(tx, run.campusId, run.serviceDate),
      dayOfMonth: Number(run.serviceDate.slice(8, 10)), isoWeekday: isoWeekday(run.serviceDate), items,
    };
    let { rule, body } = buildRunMessage(input);
    if (!validateMessage(body, messDishes).ok) ({ rule, body } = buildRunMessage({ ...input, menuFactor: 1, dayOfMonth: 10 }));
    if (!validateMessage(body, messDishes).ok) return null;
    const named = items.filter((i) => body.includes(`${i.name} `));
    const featured = named.length ? named : items.filter((i) => i.category === 'meal');
    return { rule, body, featured: featured.slice(0, 2).map((f) => f.id) };
  }

  private async sendTrigger(tx: Tx, run: typeof runs.$inferSelect) {
    const now = this.clock.now();
    const t = await this.composeTrigger(tx, run);
    if (!t) return;
    const { body } = t;
    if (t.featured.length) await tx.update(runMenuItems).set({ featured: true }).where(and(eq(runMenuItems.runId, run.id), inArray(runMenuItems.menuItemId, t.featured)));

    const recipients = await tx.select({ id: users.id }).from(users).innerJoin(handoverPoints, eq(handoverPoints.id, users.defaultHandoverPointId))
      .where(and(eq(users.campusId, run.campusId), inArray(handoverPoints.type, LANE_POINT_TYPES[run.lane] as any),
        run.womenOnly ? eq(handoverPoints.womenOnly, true) : sql`true`));
    await this.notify.enqueuePromo(tx, run.id, recipients.map((r) => r.id), body);
    await tx.update(runs).set({ triggerSentAt: now }).where(eq(runs.id, run.id));
  }

  // ---------- 3. Unpaid orders give their place back ----------

  async expireUnpaid(): Promise<number> {
    const now = this.clock.now();
    const stale = await this.db.select({ id: orders.id }).from(orders).innerJoin(runs, eq(runs.id, orders.runId))
      .where(and(eq(orders.status, 'pending_payment'), or(lte(orders.createdAt, addMin(now, -PAYMENT_HOLD_MIN)), lte(runs.lockAt, now))));
    if (!stale.length) return 0;
    const ids = stale.map((s) => s.id);
    await this.db.transaction(async (tx) => {
      await tx.update(orders).set({ status: 'expired' }).where(and(inArray(orders.id, ids), eq(orders.status, 'pending_payment')));
      await tx.update(payments).set({ status: 'failed' }).where(and(inArray(payments.orderId, ids), eq(payments.status, 'created')));
      // Give back any credit that was held for these orders.
      await tx.delete(creditEntries).where(and(inArray(creditEntries.orderId, ids), eq(creditEntries.reason, 'redeemed')));
    });
    return ids.length;
  }

  // ---------- 4. Overflow: add a vehicle when 6+ wait on the last run ----------

  async overflow(): Promise<number> {
    const now = this.clock.now();
    const rows = await this.db.select({ runId: runWaitlist.runId, n: sql<number>`count(*)::int` }).from(runWaitlist)
      .innerJoin(runs, eq(runs.id, runWaitlist.runId))
      .where(and(isNull(runWaitlist.notifiedAt), eq(runs.status, 'open'), eq(runs.isLastOfNight, true), sql`${runs.lockAt} > ${now}`))
      .groupBy(runWaitlist.runId);
    let added = 0;
    for (const r of rows.filter((x) => x.n >= OVERFLOW_WAITING)) {
      await this.db.transaction(async (tx) => {
        const run = await tx.query.runs.findFirst({ where: eq(runs.id, r.runId) });
        await tx.update(runs).set({ capacity: run!.capacity + 8 }).where(eq(runs.id, r.runId));
        const waiting = await tx.update(runWaitlist).set({ notifiedAt: now }).where(and(eq(runWaitlist.runId, r.runId), isNull(runWaitlist.notifiedAt))).returning();
        await this.notify.enqueue(tx, waiting.map((w) => ({ userId: w.userId, runId: r.runId, kind: 'general' as const, body: `Space opened on the ${run!.name}. Order by ${istClock(run!.lockAt)}.` })));
      });
      added++;
    }
    return added;
  }

  /**
   * More batches when more people order: a hostel batch that is 80% full gets another one behind it,
   * with the same menu, unless a later batch that night still has room.
   */
  async extraBatches(): Promise<number> {
    const now = this.clock.now();
    const open = await this.db.select().from(runs).where(and(eq(runs.lane, 'L2'), eq(runs.status, 'open'), eq(runs.womenOnly, false), ne(runs.kind, 'group'), sql`${runs.lockAt} > ${now.toISOString()}::timestamptz`)).orderBy(asc(runs.readyAt));
    let added = 0;
    for (const run of open) {
      const full = async (r: typeof run) => (await this.catalog.placesTaken(this.db, r.id)) >= r.capacity * EXTRA_AT;
      if (!(await full(run))) continue;
      const later = await this.db.select().from(runs).where(and(eq(runs.campusId, run.campusId), eq(runs.serviceDate, run.serviceDate), eq(runs.lane, 'L2'), eq(runs.womenOnly, false), ne(runs.kind, 'group'),
        inArray(runs.status, ['scheduled', 'open']), sql`${runs.readyAt} > ${run.readyAt.toISOString()}::timestamptz`, sql`${runs.readyAt} <= ${addMin(run.readyAt, 60).toISOString()}::timestamptz`));
      let room = false;
      for (const r of later) if (!(await full(r))) room = true;
      if (room || later.some((r) => r.parentRunId === run.id)) continue;
      await this.db.transaction(async (tx) => {
        const t = (d: Date) => addMin(d, EXTRA_AFTER_MIN);
        const [extra] = await tx.insert(runs).values({
          campusId: run.campusId, name: 'Extra batch', lane: 'L2', kind: 'extra', parentRunId: run.id, serviceDate: run.serviceDate,
          opensAt: now, lockAt: t(run.lockAt), packBy: t(run.packBy), readyAt: t(run.readyAt), windowEndAt: t(run.windowEndAt), lastBiteAt: t(run.lastBiteAt), capacity: run.capacity, status: 'open',
        }).returning();
        const menu = await tx.select().from(runMenuItems).where(eq(runMenuItems.runId, run.id));
        if (menu.length) await tx.insert(runMenuItems).values(menu.map((m) => ({ ...m, runId: extra.id })));
      });
      await this.markLastOfNight(run.serviceDate);
      added++;
    }
    return added;
  }

  // ---------- A group's own bike ----------

  private async ownGroup(tx: Tx, userId: string, code: string) {
    const link = await tx.query.shareLinks.findFirst({ where: eq(shareLinks.code, code.toUpperCase()) });
    if (!link || link.hostUserId !== userId) throw notFound('Group link');
    const run = (await tx.query.runs.findFirst({ where: eq(runs.id, link.runId) }))!;
    if (run.kind !== 'group') throw conflict('shared_batch', 'This group rides with the hostel batch already');
    if (run.status !== 'open') throw conflict('run_closed', 'This bike has already been sent');
    return { link, run };
  }
  private async paid(tx: Tx, runId: string) {
    const [r] = await tx.select({ bags: sql<number>`count(*)::int`, foodPaise: sql<number>`coalesce(sum(${orders.foodPaise}), 0)::int` }).from(orders).where(and(eq(orders.runId, runId), eq(orders.status, 'open')));
    return r;
  }

  /** Enough of them have paid: the list goes to the kitchen now, without waiting for anyone else. */
  async sendGroup(userId: string, code: string) {
    const { run } = await this.ownGroup(this.db, userId, code), { bags, foodPaise } = await this.paid(this.db, run.id);
    if (foodPaise < OWN_BIKE_PAISE) throw conflict('group_small', `₹${Math.ceil((OWN_BIKE_PAISE - foodPaise) / 100)} more for your own bike`);
    await this.lockRun(run.id);
    await this.dispatch.requestJobs(50);
    return { runId: run.id, bags, bikes: planVehicles(bags).length, readyAt: run.readyAt };
  }

  async mergeGroup(userId: string, code: string) {
    return this.db.transaction(async (tx) => {
      const { run } = await this.ownGroup(tx, userId, code);
      if (!(await this.joinParent(tx, run))) throw conflict('run_full', 'The hostel batch has no room for this group');
      return { runId: run.parentRunId!, readyAt: (await tx.query.runs.findFirst({ where: eq(runs.id, run.parentRunId!) }))!.readyAt };
    });
  }

  /** Moves a group's bags from their own bike to the shared batch they came from. False when that batch cannot take them. */
  private async joinParent(tx: Tx, run: typeof runs.$inferSelect): Promise<boolean> {
    const now = this.clock.now();
    if (!run.parentRunId) return false;
    const [to] = await tx.select().from(runs).where(eq(runs.id, run.parentRunId)).for('update');
    if (!to || to.status !== 'open' || now >= to.lockAt) return false;
    const riding = await tx.select({ o: orders, pointId: deliveryBatches.handoverPointId }).from(orders).innerJoin(deliveryBatches, eq(deliveryBatches.id, orders.batchId))
      .where(and(eq(orders.runId, run.id), inArray(orders.status, ['pending_payment', 'open'])));
    if ((await this.catalog.placesTaken(tx, to.id)) + riding.length > to.capacity) return false;
    const bkAt = async (batchId: string, kitchenId: string) => (await tx.insert(batchKitchens).values({ batchId, kitchenId })
      .onConflictDoUpdate({ target: [batchKitchens.batchId, batchKitchens.kitchenId], set: { kitchenId } }).returning())[0].id;
    for (const { o, pointId } of riding) {
      const [batch] = await tx.insert(deliveryBatches).values({ runId: to.id, handoverPointId: pointId })
        .onConflictDoUpdate({ target: [deliveryBatches.runId, deliveryBatches.handoverPointId], set: { runId: to.id } }).returning();
      const packs = await tx.select({ id: packages.id, kitchenId: batchKitchens.kitchenId }).from(packages).innerJoin(batchKitchens, eq(batchKitchens.id, packages.batchKitchenId)).where(eq(packages.orderId, o.id));
      for (const p of packs) await tx.update(packages).set({ batchKitchenId: await bkAt(batch.id, p.kitchenId) }).where(eq(packages.id, p.id));
      await tx.update(orders).set({ runId: to.id, batchId: batch.id, batchKitchenId: await bkAt(batch.id, o.kitchenId) }).where(eq(orders.id, o.id));
    }
    await tx.update(shareLinks).set({ runId: to.id }).where(eq(shareLinks.runId, run.id));
    await tx.update(runs).set({ status: 'cancelled' }).where(eq(runs.id, run.id));
    await this.notify.enqueue(tx, riding.filter((r) => r.o.status === 'open').map(({ o }) => ({ userId: o.userId, orderId: o.id, runId: to.id, kind: 'general' as const, body: `Your group now rides the hostel batch: bag ${o.bagCode}, ready ${istClock(to.readyAt)}.` })));
    return true;
  }

  // ---------- 5. Lock at T-75: run sheets, Swiggy pickup jobs, host perk ----------

  async lockDueRuns(): Promise<number> {
    const now = this.clock.now();
    const due = await this.db.select().from(runs).where(and(eq(runs.status, 'open'), lte(runs.lockAt, now)));
    for (const run of due) await this.lockRun(run.id);
    return due.length;
  }

  async lockRun(runId: string) {
    const now = this.clock.now();
    await this.db.transaction(async (tx) => {
      const run = (await tx.query.runs.findFirst({ where: eq(runs.id, runId) }))!;
      if (run.status !== 'open') return;
      // Too few for a bike of their own: they ride with the hostel's batch, as the host was told they would.
      if (run.kind === 'group' && (await this.paid(tx, run.id)).foodPaise < OWN_BIKE_PAISE && (await this.joinParent(tx, run))) return;
      // Unpaid orders lose their place at the cut-off.
      const unpaid = await tx.update(orders).set({ status: 'expired' }).where(and(eq(orders.runId, run.id), eq(orders.status, 'pending_payment'))).returning({ id: orders.id });
      if (unpaid.length) await tx.delete(creditEntries).where(and(inArray(creditEntries.orderId, unpaid.map((u) => u.id)), eq(creditEntries.reason, 'redeemed')));
      const locked = await tx.update(orders).set({ status: 'locked' }).where(and(eq(orders.runId, run.id), eq(orders.status, 'open'))).returning();
      await tx.update(shareLinks).set({ status: 'locked' }).where(and(eq(shareLinks.runId, run.id), eq(shareLinks.status, 'open')));
      await recordScans(tx, locked.map((o) => ({ type: 'order_locked' as const, at: now, runId: run.id, orderId: o.id })));
      await this.hostPerks(tx, run, now);

      // One run sheet per kitchen per drop point.
      const bks = await tx.select({ bk: batchKitchens, kitchen: kitchens, pointId: deliveryBatches.handoverPointId }).from(batchKitchens)
        .innerJoin(deliveryBatches, eq(deliveryBatches.id, batchKitchens.batchId)).innerJoin(kitchens, eq(kitchens.id, batchKitchens.kitchenId))
        .where(eq(deliveryBatches.runId, run.id));
      const riders = run.lane === 'L2'
        ? await tx.select({ userId: staffRoles.userId }).from(staffRoles).where(and(eq(staffRoles.role, 'rider'), eq(staffRoles.campusId, run.campusId)))
        : [];
      let riderIdx = 0;
      for (const { bk, kitchen } of bks) {
        const lines = await tx.select({ menuItemId: orderItems.menuItemId, name: orderItems.nameSnapshot, temperature: orderItems.temperature, qty: sql<number>`sum(${orderItems.quantity})::int` })
          .from(orderItems).innerJoin(packages, and(eq(packages.orderId, orderItems.orderId), eq(packages.batchKitchenId, bk.id)))
          .innerJoin(orders, eq(orders.id, orderItems.orderId))
          .where(and(eq(orders.status, 'locked'), eq(orderItems.kitchenId, bk.kitchenId),
            sql`(case when ${orderItems.temperature} in ('cold','frozen') then 'cold' else 'hot' end) = ${packages.temperature}::text`))
          .groupBy(orderItems.menuItemId, orderItems.nameSnapshot, orderItems.temperature);
        const bags = await tx.selectDistinct({ bagCode: orders.bagCode }).from(orders).innerJoin(packages, eq(packages.orderId, orders.id))
          .where(and(eq(packages.batchKitchenId, bk.id), eq(orders.status, 'locked'))).orderBy(orders.bagCode);
        if (!bags.length) { await tx.update(batchKitchens).set({ status: 'cancelled' }).where(eq(batchKitchens.id, bk.id)); continue; }
        const [sheet] = await tx.insert(runSheets).values({
          batchKitchenId: bk.id, lockedAt: now, sentVia: kitchen.onSwiggy ? 'app' : 'whatsapp', sentAt: now, orderCount: bags.length, bagCodes: bags.map((b) => b.bagCode),
        }).onConflictDoNothing().returning();
        if (!sheet) continue;
        await tx.insert(runSheetLines).values(lines.map((l) => ({ runSheetId: sheet.id, menuItemId: l.menuItemId, name: l.name, temperature: l.temperature, totalQuantity: l.qty })));
        await tx.update(batchKitchens).set({ status: 'sheet_sent' }).where(eq(batchKitchens.id, bk.id));
        const summary = lines.map((l) => `${l.qty} × ${l.name}`).join(', ');
        const msg = `Run sheet, ${run.name}: ${summary}. ${bags.length} bags (${bags.map((b) => b.bagCode).join(' ')}). Pack by ${istClock(run.packBy)}.`;
        if (!kitchen.onSwiggy && kitchen.whatsappPhone) {
          await this.notify.enqueue(tx, { toPhone: kitchen.whatsappPhone, runId: run.id, channel: 'whatsapp', kind: 'run_sheet', body: msg });
        } else {
          const staff = await tx.select({ userId: staffRoles.userId }).from(staffRoles).where(and(eq(staffRoles.role, 'kitchen_staff'), eq(staffRoles.kitchenId, kitchen.id)));
          await this.notify.enqueue(tx, staff.map((s) => ({ userId: s.userId, runId: run.id, kind: 'run_sheet' as const, body: msg })));
        }
        await recordScan(tx, { type: 'sheet_sent', at: now, runId: run.id, batchKitchenId: bk.id, meta: { bags: bags.length } });

        if (run.lane === 'L2') {
          // One kitchen per job, 8 sealed bags per Swiggy bike; each bag on exactly one job.
          // The seeded riders are the development stand-in for Swiggy's fleet.
          let from = 0;
          for (const v of planVehicles(bags.length)) {
            const rider = riders.length ? riders[riderIdx++ % riders.length].userId : null;
            const bagCodes = bags.slice(from, from + v.orderCount).map((b) => b.bagCode);
            from += v.orderCount;
            await tx.insert(vehicleAssignments).values({ batchKitchenId: bk.id, riderUserId: rider, vehicleType: v.vehicleType, orderCount: v.orderCount, bagCodes, bookedAt: now });
          }
        }
      }
      await tx.update(runs).set({ status: 'locked' }).where(eq(runs.id, run.id));
    });
  }

  /** SYS-020: the host's own fee is 0 at 5+ distinct paid members. Refunded at lock if they paid it. */
  private async hostPerks(tx: Tx, run: typeof runs.$inferSelect, now: Date) {
    const links = await tx.select().from(shareLinks).where(eq(shareLinks.runId, run.id));
    for (const link of links) {
      const rule = await this.catalog.feeRule(tx, run.campusId, run.lane, run.serviceDate);
      const members = await this.ordersSvc.distinctPaidMembers(tx, link.id);
      if (members < rule.hostFreeMinMembers) continue;
      const [host] = await tx.select().from(orders).where(and(eq(orders.shareLinkId, link.id), eq(orders.userId, link.hostUserId), eq(orders.status, 'locked'), sql`${orders.feePaise} > 0`));
      if (!host) continue;
      const [pay] = await tx.select().from(payments).where(and(eq(payments.orderId, host.id), eq(payments.status, 'captured')));
      if (!pay) continue;
      const existing = await tx.select({ id: refunds.id }).from(refunds).where(and(eq(refunds.paymentId, pay.id), eq(refunds.reason, 'Host perk')));
      if (existing.length) continue;
      await this.payments.queueRefund(tx, pay.id, Math.min(host.feePaise, pay.amountPaise), 'Host perk', now);
      await recordScan(tx, { type: 'host_perk_refund', at: now, runId: run.id, orderId: host.id, meta: { members, feePaise: host.feePaise } });
      await this.notify.enqueue(tx, { userId: host.userId, orderId: host.id, runId: run.id, kind: 'credit', body: `${members} friends paid on your link: your ${rupees(host.feePaise)} fee is refunded.` });
    }
  }

  // ---------- 6. Late kitchens (SYS-025) ----------

  async lateKitchens(): Promise<number> {
    const now = this.clock.now();
    const late = await this.db.select({ bk: batchKitchens, run: runs, kitchen: kitchens.name }).from(batchKitchens)
      .innerJoin(deliveryBatches, eq(deliveryBatches.id, batchKitchens.batchId)).innerJoin(runs, eq(runs.id, deliveryBatches.runId))
      .innerJoin(kitchens, eq(kitchens.id, batchKitchens.kitchenId))
      .where(and(eq(runs.lane, 'L2'), eq(batchKitchens.status, 'sheet_sent'), isNull(batchKitchens.lateNoticeAt), lte(runs.packBy, addMin(now, -LATE_GRACE_MIN))));
    for (const { bk, run } of late) await this.noticeLate(bk, run);
    return late.length;
  }

  /** Tells everyone in a late kitchen's batch, and credits them, once. */
  async noticeLate(bk: { id: string }, run: typeof runs.$inferSelect) {
    const now = this.clock.now();
    await this.db.transaction(async (tx) => {
      await tx.update(batchKitchens).set({ status: 'late', lateNoticeAt: now }).where(eq(batchKitchens.id, bk.id));
      const affected = await tx.selectDistinct({ id: orders.id, userId: orders.userId, bagCode: orders.bagCode }).from(orders)
        .innerJoin(packages, eq(packages.orderId, orders.id)).where(and(eq(packages.batchKitchenId, bk.id), eq(orders.status, 'locked')));
      for (const o of affected) {
        const ins = await tx.insert(creditEntries).values({ userId: o.userId, orderId: o.id, amountPaise: LATE_CREDIT_PAISE, reason: 'late_kitchen', createdAt: now }).onConflictDoNothing().returning();
        await this.notify.enqueue(tx, {
          userId: o.userId, orderId: o.id, runId: run.id, kind: 'late_kitchen',
          body: `The kitchen is running late for bag ${o.bagCode}. Your food is still coming${run.isLastOfNight ? ' tonight' : ''}; "Ready" will follow the rider.${ins.length ? ` ₹${LATE_CREDIT_PAISE / 100} credit added.` : ''}`,
        });
      }
      await recordScan(tx, { type: 'kitchen_late', at: now, runId: run.id, batchKitchenId: bk.id, meta: { minutesPastPackBy: Math.round((+now - +run.packBy) / 60000), orders: affected.length } });
    });
  }

  // ---------- 7. Ready at T for bags already at the handover point ----------

  async readyDue(): Promise<number> {
    const now = this.clock.now();
    const batches = await this.db.selectDistinct({ id: orders.batchId }).from(orders).innerJoin(runs, eq(runs.id, orders.runId))
      .where(and(eq(orders.status, 'at_handover'), or(eq(runs.lane, 'L3'), lte(runs.readyAt, now)),
        sql`not exists (select 1 from notifications n where n.order_id = ${orders.id} and n.kind = 'ready')`));
    let n = 0;
    for (const b of batches) n += await this.fulfilment.sendReady(b.id);
    return n;
  }

  // ---------- 8. Reminder when the window closes ----------

  async reminders(): Promise<number> {
    const now = this.clock.now();
    const due = await this.db.select().from(runs).where(and(isNull(runs.reminderSentAt), lte(runs.windowEndAt, now), inArray(runs.status, ['locked', 'dispatched', 'at_handover']), ne(runs.lane, 'L3')));
    for (const run of due) {
      await this.db.transaction(async (tx) => {
        const waiting = await tx.select({ id: orders.id, userId: orders.userId, bagCode: orders.bagCode, point: handoverPoints.name }).from(orders)
          .innerJoin(deliveryBatches, eq(deliveryBatches.id, orders.batchId)).innerJoin(handoverPoints, eq(handoverPoints.id, deliveryBatches.handoverPointId))
          .where(and(eq(orders.runId, run.id), eq(orders.status, 'at_handover')));
        await this.notify.enqueue(tx, waiting.map((o) => ({
          userId: o.userId, orderId: o.id, runId: run.id, kind: 'reminder' as const,
          body: `Bag ${o.bagCode} is still at ${o.point}. Collect by ${istClock(run.lastBiteAt)}; after that it goes to Last-Bite.`,
        })));
        await tx.update(runs).set({ reminderSentAt: now }).where(eq(runs.id, run.id));
      });
    }
    return due.length;
  }

  // ---------- 9. Last-Bite at T+30, close the run ----------

  async lastBite(): Promise<number> {
    const now = this.clock.now();
    const due = await this.db.select().from(runs).where(and(lte(runs.lastBiteAt, now), inArray(runs.status, ['locked', 'dispatched', 'at_handover'])));
    for (const run of due) await this.closeRun(run);
    // Unsold Last-Bite bags leave the shelf (counted as waste): after an hour at a canteen shelf or
    // counter; on night runs once the food is 60 minutes from packing (SYS-043), with at least a
    // 10-minute shelf so the half-price offer can actually be seen.
    await this.db.execute(sql`
      update last_bite_listings l set status = 'expired'
      from orders o join batch_kitchens bk on bk.id = o.batch_kitchen_id
      where l.order_id = o.id and l.status = 'listed'
        and (l.listed_at <= ${addMin(now, -LAST_BITE_SHELF_MIN).toISOString()}::timestamptz
          or (o.lane = 'L2' and bk.packed_at is not null
              and greatest(l.listed_at + interval '10 minutes', bk.packed_at + make_interval(mins => ${FOOD_AGE_MAX_MIN})) <= ${now.toISOString()}::timestamptz))`);
    return due.length;
  }

  /** Closes one run: unclaimed bags go to Last-Bite, undelivered ones are refunded. */
  async closeRun(run: typeof runs.$inferSelect) {
    const now = this.clock.now();
    await this.db.transaction(async (tx) => {
      const waiting = await tx.select({ o: orders, pointId: deliveryBatches.handoverPointId }).from(orders)
        .innerJoin(deliveryBatches, eq(deliveryBatches.id, orders.batchId))
        .where(and(eq(orders.runId, run.id), eq(orders.status, 'at_handover')));
      for (const { o, pointId } of waiting) {
        await tx.update(orders).set({ status: 'last_bite' }).where(eq(orders.id, o.id));
        await tx.update(packages).set({ status: 'last_bite' }).where(eq(packages.orderId, o.id));
        await tx.insert(lastBiteListings).values({ orderId: o.id, handoverPointId: pointId, pricePaise: Math.round(o.foodPaise / 200) * 100, listedAt: now }).onConflictDoNothing();
        await recordScan(tx, { type: 'last_bite_listed', at: now, runId: run.id, orderId: o.id, handoverPointId: pointId });
      }
      // Food that never reached the pickup point is Bell's failure: refund in full.
      const stuck = await tx.select().from(orders).where(and(eq(orders.runId, run.id), inArray(orders.status, ['locked', 'packed', 'in_transit'])));
      for (const o of stuck) {
        if (run.lane === 'L3' && !o.leavingAt) continue; // L3 guest may still come; handled at day end
        const [pay] = await tx.select().from(payments).where(and(eq(payments.orderId, o.id), eq(payments.status, 'captured')));
        if (pay) await this.payments.queueRefund(tx, pay.id, pay.amountPaise, 'Food did not reach the pickup point', now);
        if (o.creditUsedPaise > 0) await tx.insert(creditEntries).values({ userId: o.userId, orderId: o.id, amountPaise: o.creditUsedPaise, reason: 'missing_bag', note: 'Credit returned', createdAt: now }).onConflictDoNothing();
        await tx.update(orders).set({ status: 'refunded' }).where(eq(orders.id, o.id));
        await this.notify.enqueue(tx, { userId: o.userId, orderId: o.id, runId: run.id, kind: 'credit', body: `Sorry: bag ${o.bagCode} did not reach the pickup point. You get a full refund.` });
      }
      await tx.update(runs).set({ status: 'closed' }).where(eq(runs.id, run.id));
    });
  }

  // ---------- 10. Outbox (refunds) ----------

  async processOutbox(limit = 50): Promise<number> {
    const pending = await this.db.select().from(outboxEvents).where(and(eq(outboxEvents.status, 'pending'), lt(outboxEvents.attempts, 5))).orderBy(asc(outboxEvents.createdAt)).limit(limit);
    for (const ev of pending) {
      try {
        if (ev.eventType === 'refund.process') await this.payments.processRefund((ev.payload as { refundId: string }).refundId);
        await this.db.update(outboxEvents).set({ status: 'done', processedAt: this.clock.now(), attempts: ev.attempts + 1 }).where(eq(outboxEvents.id, ev.id));
      } catch (e) {
        const attempts = ev.attempts + 1;
        await this.db.update(outboxEvents).set({ attempts, lastError: (e as Error).message, status: attempts >= 5 ? 'failed' : 'pending' }).where(eq(outboxEvents.id, ev.id));
      }
    }
    return pending.length;
  }
}
