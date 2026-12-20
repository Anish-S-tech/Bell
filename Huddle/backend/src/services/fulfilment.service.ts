import { Inject, Injectable } from '@nestjs/common';
import { getTableColumns, and, asc, desc, eq, inArray, isNull, notExists, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import {
  batchKitchens, creditEntries, deliveryBatches, handoverPoints, kitchens, lastBiteListings,
  menuItems, notifications, orderItems, orders, packages, runMenuItems, runs, runSheetLines, runSheets, vehicleAssignments,
} from '../db/schema';
import { CLOCK, Clock, DB } from '../common/tokens';
import { bad, conflict, forbidden, notFound } from '../common/errors';
import { grantsFor, isOps, Principal } from '../common/auth';
import { recordScan, recordScans, ScanInput } from '../common/ledger';
import { secretMatches } from '../domain/codes';
import { istClock } from '../domain/time';
import { FOOD_AGE_CREDIT_PAISE, FOOD_AGE_READY_MIN, foodAgeMinutes } from '../domain/vehicles';
import { NotifyService } from './notify.service';

/** Who moved a delivery job along: a signed-in person, or Swiggy's dispatch (no Bell user). */
type Actor = { id: string | null };

@Injectable()
export class FulfilmentService {
  constructor(@Inject(DB) private db: Db, @Inject(CLOCK) private clock: Clock, private notify: NotifyService) {}

  // ---------- Kitchen ----------

  private kitchenIds(p: Principal): string[] | 'all' {
    if (isOps(p)) return 'all';
    return grantsFor(p, 'kitchen_staff').map((g) => g.kitchenId!).filter(Boolean);
  }

  /** Run sheets for the kitchen user's kitchens on a date (IF-03). */
  async kitchenSheets(p: Principal, date: string) {
    const ks = this.kitchenIds(p);
    const rows = await this.db.select({ bk: batchKitchens, sheet: runSheets, run: runs, point: handoverPoints.name, kitchen: kitchens.name })
      .from(batchKitchens).innerJoin(deliveryBatches, eq(deliveryBatches.id, batchKitchens.batchId))
      .innerJoin(runs, eq(runs.id, deliveryBatches.runId)).innerJoin(handoverPoints, eq(handoverPoints.id, deliveryBatches.handoverPointId))
      .innerJoin(kitchens, eq(kitchens.id, batchKitchens.kitchenId))
      .leftJoin(runSheets, eq(runSheets.batchKitchenId, batchKitchens.id))
      .where(and(eq(runs.serviceDate, date), ks === 'all' ? sql`true` : ks.length ? inArray(batchKitchens.kitchenId, ks) : sql`false`))
      .orderBy(asc(runs.readyAt));
    const lines = rows.filter((r) => r.sheet).length
      ? await this.db.select({ ...getTableColumns(runSheetLines), holdMinutes: menuItems.holdMinutes }).from(runSheetLines).innerJoin(menuItems, eq(menuItems.id, runSheetLines.menuItemId)).where(inArray(runSheetLines.runSheetId, rows.filter((r) => r.sheet).map((r) => r.sheet!.id)))
      : [];
    // What goes into each bag: the packer needs the dishes and the code, never a name or a price.
    const inBags = rows.length
      ? await this.db.select({ batchKitchenId: packages.batchKitchenId, bagCode: orders.bagCode, sealed: sql<boolean>`bool_and(${packages.status} <> 'created')`, slotAt: orders.slotAt, leavingAt: orders.leavingAt, arrivesAt: orders.expectedArrivalAt, item: orderItems.nameSnapshot, quantity: orderItems.quantity })
        .from(packages).innerJoin(orders, eq(orders.id, packages.orderId)).innerJoin(batchKitchens, eq(batchKitchens.id, packages.batchKitchenId))
        .innerJoin(orderItems, and(eq(orderItems.orderId, orders.id), eq(orderItems.kitchenId, batchKitchens.kitchenId)))
        // A cancelled order is not a bag.
        .where(and(inArray(packages.batchKitchenId, rows.map((r) => r.bk.id)), inArray(orders.status, ['locked', 'packed', 'in_transit', 'at_handover', 'collected', 'last_bite'])))
        // An order can be a hot and a cold package in one bag: each dish is still listed once.
        .groupBy(packages.batchKitchenId, orders.bagCode, orders.slotAt, orders.leavingAt, orders.expectedArrivalAt, orderItems.id, orderItems.nameSnapshot, orderItems.quantity).orderBy(asc(orders.slotAt), asc(orders.bagCode), asc(orderItems.nameSnapshot))
      : [];
    const bagsOf = (id: string, leftOnly = false) => {
      const bags = new Map<string, { bagCode: string; sealed: boolean; slotAt: Date | null; leavingAt: Date | null; arrivesAt: Date | null; items: { item: string; quantity: number }[] }>();
      for (const x of inBags.filter((b) => b.batchKitchenId === id && (!leftOnly || b.leavingAt))) {
        const bag = bags.get(x.bagCode) ?? { bagCode: x.bagCode, sealed: true, slotAt: x.slotAt, leavingAt: x.leavingAt, arrivesAt: x.arrivesAt, items: [] };
        bag.sealed &&= x.sealed;
        bag.items.push({ item: x.item, quantity: x.quantity });
        bags.set(x.bagCode, bag);
      }
      return [...bags.values()];
    };
    return rows.map((r) => ({
      batchKitchenId: r.bk.id, runId: r.run.id, kitchen: r.kitchen, run: r.run.name, lane: r.run.lane, pickupPoint: r.point, status: r.bk.status,
      lockAt: r.run.lockAt, packBy: r.run.packBy, readyAt: r.run.readyAt,
      sheet: r.sheet ? {
        version: r.sheet.version, lockedAt: r.sheet.lockedAt, orderCount: r.sheet.orderCount, bagCodes: r.sheet.bagCodes,
        lines: lines.filter((l) => l.runSheetId === r.sheet!.id).map((l) => ({ item: l.name, temperature: l.temperature, quantity: l.totalQuantity, holdMinutes: l.holdMinutes })),
        bags: bagsOf(r.bk.id),
      } : null,
      // L3: each guest who tapped "I'm leaving" is cooked for then, whether or not ordering has closed.
      guests: r.run.lane !== 'L3' ? [] : bagsOf(r.bk.id, true).map(({ slotAt: _, ...g }) => g).sort((a, b) => a.arrivesAt!.getTime() - b.arrivesAt!.getTime()),
    }));
  }

  /**
   * Kitchen packs a locked batch. Each order is sealed in the restaurant's own packaging with
   * the bag code on its order sticker; no Bell crates or boxes. L2: the bags wait for the Swiggy
   * delivery partner(s). L1/L3: bags go straight onto the shelf or counter.
   */
  async pack(p: Principal, batchKitchenId: string, input: { bagCodes?: string[] } = {}) {
    const now = this.clock.now();
    return this.db.transaction(async (tx) => {
      const [bk] = await tx.select().from(batchKitchens).where(eq(batchKitchens.id, batchKitchenId)).for('update');
      if (!bk) throw notFound('Batch');
      const ks = this.kitchenIds(p);
      if (ks !== 'all' && !ks.includes(bk.kitchenId)) throw forbidden('Not your kitchen');
      const batch = await tx.query.deliveryBatches.findFirst({ where: eq(deliveryBatches.id, bk.batchId) });
      const run = await tx.query.runs.findFirst({ where: eq(runs.id, batch!.runId) });
      // L1 shelves and L3 counters may hand over in several goes (L3 guests leave at different times).
      const packable = run!.lane === 'L2' ? ['sheet_sent', 'late'] : ['sheet_sent', 'late', 'at_desk'];
      // A named L3 guest who has left is cooked for at once, even while others can still order.
      const guest = run!.lane === 'L3' && !!input.bagCodes?.length && !['locked', 'dispatched', 'at_handover'].includes(run!.status);
      if (!guest && !packable.includes(bk.status)) throw conflict('bad_state', `Batch is ${bk.status}; it can be packed only after its run sheet is sent`);
      if (input.bagCodes?.length && run!.lane === 'L2') throw bad('whole_batch', 'Night runs are packed as a whole batch');
      const pkgs = await tx.select({ pkg: packages }).from(packages).innerJoin(orders, eq(orders.id, packages.orderId))
        .where(and(eq(packages.batchKitchenId, bk.id), eq(packages.status, 'created'), inArray(orders.status, ['locked']),
          input.bagCodes?.length ? inArray(orders.bagCode, input.bagCodes.map((c) => c.toUpperCase())) : sql`true`));
      if (!pkgs.length) throw conflict('nothing_to_pack', 'No locked orders to pack');
      const scans: ScanInput[] = [];

      if (run!.lane === 'L2') {
        await tx.update(packages).set({ status: 'packed', packedAt: now }).where(inArray(packages.id, pkgs.map((x) => x.pkg.id)));
        pkgs.forEach((x) => scans.push({ type: 'package_packed', at: now, actorUserId: p.id, runId: run!.id, orderId: x.pkg.orderId, packageId: x.pkg.id, batchKitchenId: bk.id }));
        await tx.update(batchKitchens).set({ status: 'packed', packedAt: now }).where(eq(batchKitchens.id, bk.id));
        await this.advanceOrders(tx, pkgs.map((x) => x.pkg.orderId), 'packed');
      } else {
        // Canteen shelf (L1) or restaurant counter (L3): packed means it is at the handover point.
        await tx.update(packages).set({ status: 'at_handover', packedAt: now }).where(inArray(packages.id, pkgs.map((x) => x.pkg.id)));
        pkgs.forEach((x) => scans.push({ type: 'package_packed', at: now, actorUserId: p.id, runId: run!.id, orderId: x.pkg.orderId, packageId: x.pkg.id, batchKitchenId: bk.id, handoverPointId: batch!.handoverPointId }));
        if (!guest) await tx.update(batchKitchens).set({ status: 'at_desk', packedAt: now, pickedUpAt: now }).where(eq(batchKitchens.id, bk.id));
        await tx.update(deliveryBatches).set({ arrivedAt: now }).where(and(eq(deliveryBatches.id, batch!.id), isNull(deliveryBatches.arrivedAt)));
        await this.advanceOrders(tx, pkgs.map((x) => x.pkg.orderId), 'at_handover');
      }
      await recordScans(tx, scans);
      const late = now > new Date(run!.packBy.getTime() + 10 * 60_000);
      return { batchKitchenId: bk.id, packages: pkgs.length, packedAt: now, late };
    });
  }

  /** Moves orders forward once every one of their packages has reached the state. */
  private async advanceOrders(tx: Tx, orderIds: string[], to: 'packed' | 'in_transit' | 'at_handover') {
    const ids = [...new Set(orderIds)];
    if (!ids.length) return;
    const need: Record<typeof to, string[]> = {
      packed: ['packed', 'in_transit', 'at_handover'],
      in_transit: ['in_transit', 'at_handover'],
      at_handover: ['at_handover'],
    };
    const from: Record<typeof to, string[]> = { packed: ['locked'], in_transit: ['locked', 'packed'], at_handover: ['locked', 'packed', 'in_transit'] };
    const pending = await tx.select({ orderId: packages.orderId }).from(packages)
      .where(and(inArray(packages.orderId, ids), sql`${packages.status} not in (${sql.join(need[to].map((s) => sql`${s}`), sql`, `)})`));
    const blocked = new Set(pending.map((r) => r.orderId));
    const ready = ids.filter((i) => !blocked.has(i));
    if (ready.length) await tx.update(orders).set({ status: to }).where(and(inArray(orders.id, ready), inArray(orders.status, from[to] as any)));
  }

  /** Today's run menus for the kitchen user's dishes, with the sold-out switch state. */
  async kitchenDay(p: Principal, date: string) {
    const ks = this.kitchenIds(p), mine = ks === 'all' ? sql`true` : ks.length ? inArray(orders.kitchenId, ks) : sql`false`;
    const sells = ks === 'all' ? sql`true` : ks.length ? inArray(menuItems.kitchenId, ks) : sql`false`;
    const paid = inArray(orders.status, ['open', 'locked', 'packed', 'in_transit', 'at_handover', 'collected', 'last_bite']);
    const list = await this.db.selectDistinct({ id: runs.id, name: runs.name, kind: runs.kind, lane: runs.lane, status: runs.status, scheduleId: runs.scheduleId, lockAt: runs.lockAt, packBy: runs.packBy, readyAt: runs.readyAt })
      .from(runs).innerJoin(runMenuItems, eq(runMenuItems.runId, runs.id)).innerJoin(menuItems, eq(menuItems.id, runMenuItems.menuItemId))
      .where(and(eq(runs.serviceDate, date), eq(runMenuItems.available, true), inArray(runs.status, ['scheduled', 'open', 'locked', 'dispatched', 'at_handover', 'closed']), sells)).orderBy(asc(runs.readyAt));
    const now = list.length ? await this.db.select({ runId: orders.runId, bags: sql<number>`count(*)::int`, foodPaise: sql<number>`sum(${orders.foodPaise})::int` }).from(orders).where(and(inArray(orders.runId, list.map((r) => r.id)), mine, paid)).groupBy(orders.runId) : [];
    // What this counter usually packs on the same batch: the last four times it ran.
    const schedules = [...new Set(list.map((r) => r.scheduleId).filter((x): x is string => !!x))];
    const past = schedules.length ? await this.db.select({ scheduleId: runs.scheduleId, date: runs.serviceDate, bags: sql<number>`count(*)::int` }).from(orders).innerJoin(runs, eq(runs.id, orders.runId))
      .where(and(inArray(runs.scheduleId, schedules), sql`${runs.serviceDate} < ${date}`, mine, paid)).groupBy(runs.scheduleId, runs.serviceDate).orderBy(desc(runs.serviceDate)) : [];
    const batches = list.map(({ scheduleId, ...r }) => {
      const n = now.find((x) => x.runId === r.id), before = past.filter((x) => x.scheduleId === scheduleId).slice(0, 4);
      return { ...r, bags: n?.bags ?? 0, foodPaise: n?.foodPaise ?? 0, usual: before.length ? Math.round(before.reduce((a, b) => a + b.bags, 0) / before.length) : null };
    });
    return { batches, bags: batches.reduce((a, b) => a + b.bags, 0), foodPaise: batches.reduce((a, b) => a + b.foodPaise, 0) };
  }

  async kitchenMenus(p: Principal, date: string) {
    const ks = this.kitchenIds(p);
    const rows = await this.db.select({ runId: runs.id, run: runs.name, lockAt: runs.lockAt, status: runs.status, menuItemId: menuItems.id, item: menuItems.name, kitchen: kitchens.name, soldOut: runMenuItems.soldOut,
      /** Paid for so far on this run: the count the kitchen can plan by before orders close. */
      ordered: sql<number>`coalesce((select sum(oi.quantity)::int from order_items oi join orders o on o.id = oi.order_id where o.run_id = ${runs.id} and oi.menu_item_id = ${menuItems.id} and o.status in ('open', 'locked')), 0)` })
      .from(runMenuItems).innerJoin(runs, eq(runs.id, runMenuItems.runId)).innerJoin(menuItems, eq(menuItems.id, runMenuItems.menuItemId))
      .innerJoin(kitchens, eq(kitchens.id, menuItems.kitchenId))
      .where(and(eq(runs.serviceDate, date), eq(runMenuItems.available, true), inArray(runs.status, ['scheduled', 'open']),
        ks === 'all' ? sql`true` : ks.length ? inArray(menuItems.kitchenId, ks) : sql`false`))
      .orderBy(asc(runs.readyAt), asc(menuItems.name));
    return rows;
  }

  /** Kitchen marks a dish sold out (or back) for one run. Orders already paid are kept. */
  async setSoldOut(p: Principal, runId: string, menuItemId: string, soldOut: boolean) {
    const item = await this.db.query.menuItems.findFirst({ where: eq(menuItems.id, menuItemId) });
    if (!item) throw notFound('Dish');
    const ks = this.kitchenIds(p);
    if (ks !== 'all' && !ks.includes(item.kitchenId)) throw forbidden('Not your kitchen');
    const now = this.clock.now();
    return this.db.transaction(async (tx) => {
      const [row] = await tx.update(runMenuItems).set({ soldOut }).where(and(eq(runMenuItems.runId, runId), eq(runMenuItems.menuItemId, menuItemId))).returning();
      if (!row) throw notFound('Dish on this run');
      await recordScan(tx, { type: 'item_sold_out', at: now, actorUserId: p.id, runId, meta: { menuItemId, soldOut } });
      return { runId, menuItemId, name: item.name, soldOut };
    });
  }

  // ---------- Delivery partner (Swiggy's fleet) ----------

  /**
   * Today's pickup jobs. On Swiggy's fleet these live in Swiggy's delivery app; this list is the
   * development stand-in for a seeded rider, and the ops view of every job.
   */
  async riderAssignments(p: Principal, date: string) {
    const rows = await this.db.select({ va: vehicleAssignments, run: runs, kitchen: kitchens, point: handoverPoints, bk: batchKitchens })
      .from(vehicleAssignments).innerJoin(batchKitchens, eq(batchKitchens.id, vehicleAssignments.batchKitchenId))
      .innerJoin(deliveryBatches, eq(deliveryBatches.id, batchKitchens.batchId)).innerJoin(runs, eq(runs.id, deliveryBatches.runId))
      .innerJoin(kitchens, eq(kitchens.id, batchKitchens.kitchenId)).innerJoin(handoverPoints, eq(handoverPoints.id, deliveryBatches.handoverPointId))
      .where(and(eq(runs.serviceDate, date), isOps(p) ? sql`true` : eq(vehicleAssignments.riderUserId, p.id)))
      .orderBy(asc(runs.readyAt));
    return rows.map((r) => ({
      assignmentId: r.va.id, run: r.run.name, vehicleType: 'bike' as const, orderCount: r.va.orderCount, bagCodes: r.va.bagCodes,
      kitchen: { name: r.kitchen.name, rideMinutes: r.kitchen.rideMinutes }, deliverTo: r.point.name, batchId: r.bk.batchId,
      pickUpBy: r.run.packBy, atDeskBy: new Date(r.run.readyAt.getTime() - 10 * 60_000), batchStatus: r.bk.status,
      dispatch: { ref: r.va.dispatchRef, sentAt: r.va.dispatchSentAt, riderName: r.va.riderName },
      departedAt: r.va.departedAt, arrivedAt: r.va.arrivedAt, deliveredPhotoUrl: r.va.deliveredPhotoUrl,
    }));
  }

  /** Rider (development stand-in) or ops: picked up at the kitchen. */
  async pickup(p: Principal, assignmentId: string) {
    const va = await this.db.query.vehicleAssignments.findFirst({ where: eq(vehicleAssignments.id, assignmentId) });
    if (!va) throw notFound('Assignment');
    if (!isOps(p) && va.riderUserId !== p.id) throw forbidden('Not your assignment');
    return this.markPickedUp({ id: p.id }, assignmentId);
  }

  /**
   * The delivery partner takes this job's sealed bags from the kitchen (IF-06), in their own
   * insulated bag. Called by the rider screen (development) or Swiggy's dispatch event.
   */
  async markPickedUp(actor: Actor, assignmentId: string, riderName?: string) {
    const now = this.clock.now();
    return this.db.transaction(async (tx) => {
      const [va] = await tx.select().from(vehicleAssignments).where(eq(vehicleAssignments.id, assignmentId)).for('update');
      if (!va) throw notFound('Assignment');
      if (va.departedAt) return { alreadyDeparted: true, departedAt: va.departedAt, packages: 0 };
      const bk = await tx.query.batchKitchens.findFirst({ where: eq(batchKitchens.id, va.batchKitchenId) });
      if (!['packed', 'picked_up', 'at_desk'].includes(bk!.status)) throw conflict('not_packed', 'The kitchen has not packed this batch yet');
      const batch = await tx.query.deliveryBatches.findFirst({ where: eq(deliveryBatches.id, bk!.batchId) });
      await tx.update(vehicleAssignments).set({ departedAt: now, ...(riderName ? { riderName } : {}) }).where(eq(vehicleAssignments.id, va.id));
      if (bk!.status === 'packed') await tx.update(batchKitchens).set({ status: 'picked_up', pickedUpAt: now }).where(eq(batchKitchens.id, bk!.id));
      const moved = await tx.update(packages).set({ status: 'in_transit' })
        .where(and(eq(packages.batchKitchenId, bk!.id), eq(packages.status, 'packed'), this.onJob(va)))
        .returning({ orderId: packages.orderId });
      await this.advanceOrders(tx, moved.map((m) => m.orderId), 'in_transit');
      await tx.update(runs).set({ status: 'dispatched' }).where(and(eq(runs.id, batch!.runId), eq(runs.status, 'locked')));
      await recordScan(tx, { type: 'picked_up', at: now, actorUserId: actor.id, runId: batch!.runId, batchKitchenId: bk!.id, meta: { assignmentId: va.id, bags: va.bagCodes, dispatchRef: va.dispatchRef } });
      // In-app "on the way" with an arrival estimate: departure plus the kitchen's ride time.
      const kitchen = await tx.query.kitchens.findFirst({ where: eq(kitchens.id, bk!.kitchenId) });
      const point = await tx.query.handoverPoints.findFirst({ where: eq(handoverPoints.id, batch!.handoverPointId) });
      const arrive = new Date(now.getTime() + (kitchen?.rideMinutes ?? 0) * 60_000);
      const run = await tx.query.runs.findFirst({ where: eq(runs.id, batch!.runId) });
      const eta = istClock(run && arrive < run.readyAt ? run.readyAt : arrive);
      const riding = moved.length
        ? await tx.selectDistinct({ id: orders.id, userId: orders.userId, bagCode: orders.bagCode }).from(orders)
          .where(and(inArray(orders.id, [...new Set(moved.map((m) => m.orderId))]), eq(orders.status, 'in_transit')))
        : [];
      const who = riderName ?? va.riderName;
      await this.notify.enqueue(tx, riding.map((o) => ({
        userId: o.userId, orderId: o.id, runId: batch!.runId, kind: 'general' as const,
        body: `On the way: ${who ? `${who} picked up` : 'a Swiggy partner picked up'} bag ${o.bagCode} from ${kitchen?.name ?? 'the kitchen'}. Ready at ${point?.name ?? 'your desk'} from about ${eta}.`,
      })));
      return { alreadyDeparted: false, departedAt: now, packages: moved.length };
    });
  }

  /** Only this job's bags (each bag rides exactly one job). Old jobs without a list carry the whole batch. */
  private onJob(va: typeof vehicleAssignments.$inferSelect) {
    if (!va.bagCodes.length) return sql`true`;
    return inArray(packages.orderId, this.db.select({ id: orders.id }).from(orders).where(inArray(orders.bagCode, va.bagCodes)));
  }

  /** Rider (development stand-in): bags left at the desk, with an optional photo as proof. */
  async riderDelivered(p: Principal, assignmentId: string, photoUrl?: string) {
    const va = await this.db.query.vehicleAssignments.findFirst({ where: eq(vehicleAssignments.id, assignmentId) });
    if (!va) throw notFound('Assignment');
    if (!isOps(p) && va.riderUserId !== p.id) throw forbidden('Not your assignment');
    return this.markDelivered({ id: p.id }, assignmentId, photoUrl);
  }

  /** Rider is done at the desk (kept for the Ledger: minutes at the desk). */
  async leaveDesk(p: Principal, assignmentId: string) {
    const now = this.clock.now();
    const va = await this.db.query.vehicleAssignments.findFirst({ where: eq(vehicleAssignments.id, assignmentId) });
    if (!va) throw notFound('Assignment');
    if (!isOps(p) && va.riderUserId !== p.id) throw forbidden('Not your assignment');
    if (!va.arrivedAt) throw conflict('not_arrived', 'These bags have not been dropped at the desk yet');
    await this.db.transaction(async (tx) => {
      await tx.update(vehicleAssignments).set({ leftDeskAt: now }).where(eq(vehicleAssignments.id, va.id));
      await recordScan(tx, { type: 'rider_left_desk', at: now, actorUserId: p.id, batchKitchenId: va.batchKitchenId, meta: { minutesAtDesk: Math.round((+now - +va.arrivedAt!) / 60000) } });
    });
    return { leftDeskAt: now, minutesAtDesk: Math.round((+now - +va.arrivedAt!) / 60000) };
  }

  // ---------- Desk ----------

  private pointIds(p: Principal): string[] | 'all' {
    if (isOps(p)) return 'all';
    return grantsFor(p, 'attendant').map((g) => g.handoverPointId!).filter(Boolean);
  }

  async deskBatches(p: Principal, date: string) {
    const pts = this.pointIds(p);
    const rows = await this.db.select({ batch: deliveryBatches, run: runs, point: handoverPoints.name })
      .from(deliveryBatches).innerJoin(runs, eq(runs.id, deliveryBatches.runId)).innerJoin(handoverPoints, eq(handoverPoints.id, deliveryBatches.handoverPointId))
      .where(and(eq(runs.serviceDate, date), pts === 'all' ? sql`true` : pts.length ? inArray(deliveryBatches.handoverPointId, pts) : sql`false`))
      .orderBy(asc(runs.readyAt));
    const jobs = rows.length ? await this.db.select({ va: vehicleAssignments, batchId: batchKitchens.batchId, kitchen: kitchens.name })
      .from(vehicleAssignments).innerJoin(batchKitchens, eq(batchKitchens.id, vehicleAssignments.batchKitchenId))
      .innerJoin(kitchens, eq(kitchens.id, batchKitchens.kitchenId))
      .where(inArray(batchKitchens.batchId, rows.map((r) => r.batch.id))) : [];
    return rows.map((r) => ({
      batchId: r.batch.id, run: r.run.name, lane: r.run.lane, pickupPoint: r.point, readyAt: r.run.readyAt, windowEndAt: r.run.windowEndAt,
      arrivedAt: r.batch.arrivedAt, readySentAt: r.batch.readySentAt,
      deliveries: jobs.filter((j) => j.batchId === r.batch.id).map((j) => ({
        assignmentId: j.va.id, kitchen: j.kitchen, bags: j.va.orderCount, riderName: j.va.riderName,
        departedAt: j.va.departedAt, arrivedAt: j.va.arrivedAt,
      })),
    }));
  }

  /** Bags at the desk: bag codes and status only. No prices, items or names (SYS-053). */
  async deskBags(p: Principal, batchId: string) {
    const batch = await this.db.query.deliveryBatches.findFirst({ where: eq(deliveryBatches.id, batchId) });
    if (!batch) throw notFound('Batch');
    const pts = this.pointIds(p);
    if (pts !== 'all' && !pts.includes(batch.handoverPointId)) throw forbidden('Not your desk');
    const rows = await this.db.select({ bagCode: orders.bagCode, status: orders.status }).from(orders)
      .where(and(eq(orders.batchId, batchId), inArray(orders.status, ['locked', 'packed', 'in_transit', 'at_handover', 'collected', 'last_bite']))).orderBy(orders.bagCode);
    return { bags: rows, counts: rows.reduce<Record<string, number>>((m, r) => ({ ...m, [r.status]: (m[r.status] ?? 0) + 1 }), {}) };
  }

  /**
   * The desk confirms a drop (development, or when the partner's app is offline). Desk staff
   * of that desk, the job's rider, or ops.
   */
  async deskArrival(p: Principal, batchId: string, input: { vehicleAssignmentId: string; photoUrl?: string }) {
    const batch = await this.db.query.deliveryBatches.findFirst({ where: eq(deliveryBatches.id, batchId) });
    if (!batch) throw notFound('Batch');
    const va = await this.db.query.vehicleAssignments.findFirst({ where: eq(vehicleAssignments.id, input.vehicleAssignmentId) });
    if (!va) throw notFound('Delivery');
    const pts = this.pointIds(p);
    if (pts !== 'all' && !pts.includes(batch.handoverPointId) && va.riderUserId !== p.id) throw forbidden('Not your desk');
    const bk = await this.db.query.batchKitchens.findFirst({ where: eq(batchKitchens.id, va.batchKitchenId) });
    if (bk!.batchId !== batch.id) throw bad('wrong_desk', 'This delivery is not for this desk');
    return this.markDelivered({ id: p.id }, va.id, input.photoUrl);
  }

  /**
   * One job's bags reach the drop point (IF-07): from Swiggy's "delivered" event (with the
   * partner's photo), the rider screen or the desk. Food age replaces the probe: bags reaching
   * the desk more than 45 minutes after packing earn their owners a credit, automatically.
   * "Ready" goes out on this event, never by the clock (Principle 6), and not before T.
   */
  async markDelivered(actor: Actor, assignmentId: string, photoUrl?: string) {
    const now = this.clock.now();
    const result = await this.db.transaction(async (tx) => {
      const [va] = await tx.select().from(vehicleAssignments).where(eq(vehicleAssignments.id, assignmentId)).for('update');
      if (!va) throw notFound('Delivery');
      const bk = await tx.query.batchKitchens.findFirst({ where: eq(batchKitchens.id, va.batchKitchenId) });
      const batch = (await tx.query.deliveryBatches.findFirst({ where: eq(deliveryBatches.id, bk!.batchId) }))!;
      if (va.arrivedAt) return { batchId: batch.id, alreadyArrived: true, foodAgeMinutes: null as number | null, credited: 0, packages: 0 };
      if (!va.departedAt) throw conflict('not_departed', 'The delivery partner has not picked up from the kitchen');

      await tx.update(vehicleAssignments).set({ arrivedAt: now, deliveredPhotoUrl: photoUrl ?? null }).where(eq(vehicleAssignments.id, va.id));
      await tx.update(deliveryBatches).set({ arrivedAt: now }).where(and(eq(deliveryBatches.id, batch.id), isNull(deliveryBatches.arrivedAt)));
      const moved = await tx.update(packages).set({ status: 'at_handover' })
        .where(and(eq(packages.batchKitchenId, bk!.id), eq(packages.status, 'in_transit'), this.onJob(va)))
        .returning({ orderId: packages.orderId });
      await this.advanceOrders(tx, moved.map((m) => m.orderId), 'at_handover');
      const others = await tx.select({ id: vehicleAssignments.id }).from(vehicleAssignments)
        .where(and(eq(vehicleAssignments.batchKitchenId, bk!.id), isNull(vehicleAssignments.arrivedAt), sql`${vehicleAssignments.id} <> ${va.id}`));
      if (!others.length) await tx.update(batchKitchens).set({ status: 'at_desk' }).where(eq(batchKitchens.id, bk!.id));

      // Food age (SYS-043 without probes).
      const age = bk!.packedAt ? foodAgeMinutes(bk!.packedAt, now) : null;
      let credited = 0;
      if (age !== null && age > FOOD_AGE_READY_MIN && moved.length) {
        const affected = await tx.selectDistinct({ id: orders.id, userId: orders.userId, bagCode: orders.bagCode }).from(orders)
          .where(inArray(orders.id, [...new Set(moved.map((m) => m.orderId))]));
        for (const o of affected) {
          const ins = await tx.insert(creditEntries).values({ userId: o.userId, orderId: o.id, amountPaise: FOOD_AGE_CREDIT_PAISE, reason: 'food_age', createdAt: now })
            .onConflictDoNothing().returning();
          if (ins.length) {
            credited++;
            await this.notify.enqueue(tx, { userId: o.userId, orderId: o.id, runId: batch.runId, kind: 'credit', body: `Bag ${o.bagCode} took ${age} minutes from the kitchen to the desk, longer than our 45-minute promise. ₹${FOOD_AGE_CREDIT_PAISE / 100} credit added.` });
          }
        }
      }
      await recordScan(tx, {
        type: 'desk_arrival', at: now, actorUserId: actor.id, runId: batch.runId, batchKitchenId: bk!.id, handoverPointId: batch.handoverPointId,
        meta: { assignmentId: va.id, bags: moved.length, foodAgeMinutes: age, photo: !!photoUrl, dispatchRef: va.dispatchRef },
      });
      return { batchId: batch.id, alreadyArrived: false, foodAgeMinutes: age, credited, packages: moved.length };
    });
    const readySent = await this.sendReady(result.batchId);
    return { ...result, readySent };
  }

  /**
   * Sends "Ready" for every bag at the handover point whose window has started (L3: as soon
   * as it is at the counter). Safe to call repeatedly.
   */
  async sendReady(batchId: string, opts: { ignoreClock?: boolean } = {}): Promise<number> {
    const now = this.clock.now();
    return this.db.transaction(async (tx) => {
      const batch = await tx.query.deliveryBatches.findFirst({ where: eq(deliveryBatches.id, batchId) });
      const run = await tx.query.runs.findFirst({ where: eq(runs.id, batch!.runId) });
      // ignoreClock: the development demo only (it skips the clock to show the whole journey).
      if (run!.lane !== 'L3' && now < run!.readyAt && !opts.ignoreClock) return 0;
      const point = await tx.query.handoverPoints.findFirst({ where: eq(handoverPoints.id, batch!.handoverPointId) });
      const due = await tx.select({ id: orders.id, userId: orders.userId, bagCode: orders.bagCode }).from(orders)
        .where(and(eq(orders.batchId, batchId), eq(orders.status, 'at_handover'),
          notExists(tx.select({ x: sql`1` }).from(notifications).where(and(eq(notifications.orderId, orders.id), eq(notifications.kind, 'ready'))))));
      if (!due.length) return 0;
      const collectBy = run!.lane === 'L3' ? null : istClock(run!.windowEndAt);
      await this.notify.enqueue(tx, due.map((o) => ({
        userId: o.userId, orderId: o.id, runId: run!.id, kind: 'ready' as const,
        body: `Ready: bag ${o.bagCode} at ${point!.name}.${collectBy ? ` Collect by ${collectBy}.` : ''} Scan the QR on your bag's sticker to take it.`,
      })));
      await recordScans(tx, [
        ...due.map((o) => ({ type: 'ready_sent' as const, at: now, runId: run!.id, orderId: o.id, handoverPointId: point!.id })),
      ]);
      await tx.update(deliveryBatches).set({ readySentAt: now }).where(and(eq(deliveryBatches.id, batchId), isNull(deliveryBatches.readySentAt)));
      await tx.update(runs).set({ status: 'at_handover' }).where(and(eq(runs.id, run!.id), inArray(runs.status, ['locked', 'dispatched'])));
      return due.length;
    });
  }

  // ---------- Collection ----------

  /**
   * Scan-to-take (SYS-052): the person scans the bag's QR. Allowed for the owner, a holder
   * of the owner's one-time delegate code, or the Last-Bite buyer.
   */
  async collect(actorId: string, bagCode: string, delegateCode?: string) {
    const r = await this.collectTx(actorId, bagCode, delegateCode);
    if ('wrongCodeFor' in r) {
      // Count the failed attempt outside the rolled-back path, then refuse.
      await this.db.update(orders).set({ delegateAttempts: sql`${orders.delegateAttempts} + 1` }).where(eq(orders.id, r.wrongCodeFor));
      throw forbidden('Wrong delegate code');
    }
    return r;
  }

  private async collectTx(actorId: string, bagCode: string, delegateCode?: string): Promise<{ wrongCodeFor: string } | { bagCode: string; collectedAt: Date; how: string }> {
    const now = this.clock.now();
    return this.db.transaction(async (tx) => {
      const [order] = await tx.select().from(orders).where(eq(orders.bagCode, bagCode.toUpperCase())).for('update');
      if (!order) throw notFound('Bag');
      const batch = await tx.query.deliveryBatches.findFirst({ where: eq(deliveryBatches.id, order.batchId) });
      let how: 'owner' | 'delegate' | 'last_bite';
      if (order.status === 'last_bite') {
        const listing = await tx.query.lastBiteListings.findFirst({ where: eq(lastBiteListings.orderId, order.id) });
        if (listing?.status !== 'sold' || listing.buyerUserId !== actorId) throw forbidden('This bag is on the Last-Bite shelf; buy it first');
        if (order.collectedAt) throw conflict('already_collected', 'Already collected');
        how = 'last_bite';
      } else {
        if (order.status === 'collected') throw conflict('already_collected', 'This bag has already been collected', { collectedAt: order.collectedAt });
        if (order.status !== 'at_handover') throw conflict('not_ready', 'This bag is not at the pickup point yet', { status: order.status });
        if (order.userId === actorId) how = 'owner';
        else if (delegateCode) {
          if (!order.delegateCodeHash || !order.delegateExpiresAt || now > order.delegateExpiresAt) throw forbidden('No valid delegate code for this bag');
          if (order.delegateAttempts >= 5) throw forbidden('Too many wrong codes; ask the owner for a new one');
          if (!secretMatches(delegateCode, order.delegateCodeHash)) return { wrongCodeFor: order.id };
          how = 'delegate';
        } else throw forbidden('Only the owner, or a friend with the owner\'s delegate code, can collect this bag', 'not_your_bag');
      }
      const pending = await tx.select({ id: packages.id }).from(packages)
        .where(and(eq(packages.orderId, order.id), sql`${packages.status} not in ('at_handover', 'last_bite')`));
      if (pending.length) throw conflict('incomplete', 'Part of this order has not reached the pickup point yet');
      await tx.update(orders).set({
        status: how === 'last_bite' ? 'last_bite' : 'collected', collectedAt: now, collectedByUserId: actorId, delegateCodeHash: null,
      }).where(eq(orders.id, order.id));
      await tx.update(packages).set({ status: 'handed_over' }).where(eq(packages.orderId, order.id));
      await recordScan(tx, { type: 'collected', at: now, actorUserId: actorId, runId: order.runId, orderId: order.id, handoverPointId: batch!.handoverPointId, meta: { how } });
      return { bagCode: order.bagCode, collectedAt: now, how };
    });
  }

  /**
   * One person collects several bags: their own, and friends' bags with each friend's
   * delegate code. Being in the same group is not enough (a forwarded group code must not
   * let a stranger take everyone's food).
   */
  async collectMany(actorId: string, bags: { bagCode: string; delegateCode?: string }[]) {
    const results = [];
    for (const { bagCode: code, delegateCode } of bags) {
      try { results.push({ ok: true, ...(await this.collect(actorId, code, delegateCode)) }); }
      catch (e: any) { results.push({ bagCode: code, ok: false, error: e?.response?.message ?? e.message }); }
    }
    return { results };
  }

  /** Last-Bite shelf at a pickup point: unclaimed bags at 50% off, item names only. */
  async lastBiteShelf(handoverPointId: string) {
    const rows = await this.db.select({ l: lastBiteListings, orderId: orders.id }).from(lastBiteListings)
      .innerJoin(orders, eq(orders.id, lastBiteListings.orderId))
      .where(and(eq(lastBiteListings.handoverPointId, handoverPointId), eq(lastBiteListings.status, 'listed')));
    const items = rows.length ? await this.db.select().from(orderItems).where(inArray(orderItems.orderId, rows.map((r) => r.orderId))) : [];
    return rows.map((r) => ({
      id: r.l.id, pricePaise: r.l.pricePaise, listedAt: r.l.listedAt,
      items: items.filter((i) => i.orderId === r.orderId).map((i) => `${i.quantity} × ${i.nameSnapshot}`),
    }));
  }
}
