import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, isNull, notExists, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import {
  batchKitchens, containerLoads, containers, creditEntries, deliveryBatches, handoverPoints, kitchens, lastBiteListings,
  menuItems, notifications, orderItems, orders, packages, probeReadings, runMenuItems, runs, runSheetLines, runSheets, vehicleAssignments, users,
} from '../db/schema';
import { CLOCK, Clock, DB } from '../common/tokens';
import { bad, conflict, forbidden, notFound } from '../common/errors';
import { grantsFor, isOps, Principal } from '../common/auth';
import { recordScan, recordScans, ScanInput } from '../common/ledger';
import { secretMatches } from '../domain/codes';
import { istAt, istClock, addDays } from '../domain/time';
import { NotifyService } from './notify.service';

/** Probe targets (Section 11). */
export const HOT_MIN_C = 60;
export const COLD_MAX_C = 5;
export const PROBE_CREDIT_PAISE = 2000;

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
      ? await this.db.select().from(runSheetLines).where(inArray(runSheetLines.runSheetId, rows.filter((r) => r.sheet).map((r) => r.sheet!.id)))
      : [];
    return rows.map((r) => ({
      batchKitchenId: r.bk.id, kitchen: r.kitchen, run: r.run.name, lane: r.run.lane, pickupPoint: r.point, status: r.bk.status,
      lockAt: r.run.lockAt, packBy: r.run.packBy, readyAt: r.run.readyAt,
      sheet: r.sheet ? {
        version: r.sheet.version, lockedAt: r.sheet.lockedAt, orderCount: r.sheet.orderCount, bagCodes: r.sheet.bagCodes,
        lines: lines.filter((l) => l.runSheetId === r.sheet!.id).map((l) => ({ item: l.name, temperature: l.temperature, quantity: l.totalQuantity })),
      } : null,
    }));
  }

  /**
   * Kitchen packs a locked batch. L2: hot packages go in the hot crates, cold in the cold
   * boxes, sealed per drop point. L1/L3: bags go straight onto the shelf or counter.
   */
  async pack(p: Principal, batchKitchenId: string, input: { hotContainerCodes?: string[]; coldContainerCodes?: string[]; bagCodes?: string[] }) {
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
      if (!packable.includes(bk.status)) throw conflict('bad_state', `Batch is ${bk.status}; it can be packed only after its run sheet is sent`);
      if (input.bagCodes?.length && run!.lane === 'L2') throw bad('whole_batch', 'Night runs are packed as a whole batch');
      const pkgs = await tx.select({ pkg: packages }).from(packages).innerJoin(orders, eq(orders.id, packages.orderId))
        .where(and(eq(packages.batchKitchenId, bk.id), eq(packages.status, 'created'), inArray(orders.status, ['locked']),
          input.bagCodes?.length ? inArray(orders.bagCode, input.bagCodes.map((c) => c.toUpperCase())) : sql`true`));
      if (!pkgs.length) throw conflict('nothing_to_pack', 'No locked orders to pack');
      const scans: ScanInput[] = [];

      if (run!.lane === 'L2') {
        const hot = pkgs.filter((x) => x.pkg.temperature === 'hot');
        const cold = pkgs.filter((x) => x.pkg.temperature !== 'hot');
        const loadInto = async (codes: string[] | undefined, type: 'hot_crate' | 'cold_box', list: typeof pkgs) => {
          if (!list.length) return;
          if (!codes?.length) throw bad('container_needed', `${list.length} ${type === 'hot_crate' ? 'hot' : 'cold'} bags need a ${type.replace('_', ' ')}`);
          const cs = await tx.select().from(containers).where(and(inArray(containers.code, codes), eq(containers.campusId, run!.campusId), eq(containers.active, true)));
          if (cs.length !== codes.length) throw bad('unknown_container', 'A container code is not registered on this campus');
          const wrong = cs.find((c) => c.type !== type);
          // SYS-040: hot and cold never share a box.
          if (wrong) throw bad('wrong_container', `${wrong.code} is a ${wrong.type.replace('_', ' ')}`);
          const loads = [];
          for (const c of cs) {
            const [l] = await tx.insert(containerLoads).values({ containerId: c.id, batchKitchenId: bk.id, temperature: type === 'hot_crate' ? 'hot' : 'cold', sealedAt: now })
              .returning().catch(() => { throw conflict('container_in_use', `${c.code} is still out on another run`); });
            loads.push(l);
            scans.push({ type: 'container_sealed', at: now, actorUserId: p.id, runId: run!.id, batchKitchenId: bk.id, containerLoadId: l.id, meta: { code: c.code } });
          }
          for (let i = 0; i < list.length; i++) {
            const load = loads[i % loads.length];
            await tx.update(packages).set({ containerLoadId: load.id, status: 'packed', packedAt: now }).where(eq(packages.id, list[i].pkg.id));
            scans.push({ type: 'package_packed', at: now, actorUserId: p.id, runId: run!.id, orderId: list[i].pkg.orderId, packageId: list[i].pkg.id, batchKitchenId: bk.id, containerLoadId: load.id });
          }
        };
        await loadInto(input.hotContainerCodes, 'hot_crate', hot);
        await loadInto(input.coldContainerCodes, 'cold_box', cold);
        await tx.update(batchKitchens).set({ status: 'packed', packedAt: now }).where(eq(batchKitchens.id, bk.id));
        await this.advanceOrders(tx, pkgs.map((x) => x.pkg.orderId), 'packed');
      } else {
        // Canteen shelf (L1) or restaurant counter (L3): packed means it is at the handover point.
        await tx.update(packages).set({ status: 'at_handover', packedAt: now }).where(inArray(packages.id, pkgs.map((x) => x.pkg.id)));
        pkgs.forEach((x) => scans.push({ type: 'package_packed', at: now, actorUserId: p.id, runId: run!.id, orderId: x.pkg.orderId, packageId: x.pkg.id, batchKitchenId: bk.id, handoverPointId: batch!.handoverPointId }));
        await tx.update(batchKitchens).set({ status: 'at_desk', packedAt: now, pickedUpAt: now }).where(eq(batchKitchens.id, bk.id));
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
  async kitchenMenus(p: Principal, date: string) {
    const ks = this.kitchenIds(p);
    const rows = await this.db.select({ runId: runs.id, run: runs.name, lockAt: runs.lockAt, status: runs.status, menuItemId: menuItems.id, item: menuItems.name, kitchen: kitchens.name, soldOut: runMenuItems.soldOut })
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

  // ---------- Rider ----------

  async riderAssignments(p: Principal, date: string) {
    const rows = await this.db.select({ va: vehicleAssignments, run: runs, kitchen: kitchens, point: handoverPoints, bk: batchKitchens })
      .from(vehicleAssignments).innerJoin(batchKitchens, eq(batchKitchens.id, vehicleAssignments.batchKitchenId))
      .innerJoin(deliveryBatches, eq(deliveryBatches.id, batchKitchens.batchId)).innerJoin(runs, eq(runs.id, deliveryBatches.runId))
      .innerJoin(kitchens, eq(kitchens.id, batchKitchens.kitchenId)).innerJoin(handoverPoints, eq(handoverPoints.id, deliveryBatches.handoverPointId))
      .where(and(eq(runs.serviceDate, date), isOps(p) ? sql`true` : eq(vehicleAssignments.riderUserId, p.id)))
      .orderBy(asc(runs.readyAt));
    const loads = rows.length ? await this.db.select({ l: containerLoads, code: containers.code }).from(containerLoads)
      .innerJoin(containers, eq(containers.id, containerLoads.containerId))
      .where(inArray(containerLoads.batchKitchenId, rows.map((r) => r.bk.id))) : [];
    return rows.map((r) => ({
      assignmentId: r.va.id, run: r.run.name, vehicleType: r.va.vehicleType, orderCount: r.va.orderCount,
      kitchen: { name: r.kitchen.name, rideMinutes: r.kitchen.rideMinutes }, deliverTo: r.point.name,
      pickUpBy: r.run.packBy, atDeskBy: new Date(r.run.readyAt.getTime() - 10 * 60_000), batchStatus: r.bk.status,
      containers: loads.filter((l) => l.l.batchKitchenId === r.bk.id).map((l) => ({ code: l.code, temperature: l.l.temperature })),
      departedAt: r.va.departedAt, arrivedAt: r.va.arrivedAt,
    }));
  }

  /** Rider takes the sealed crates from the kitchen (IF-06). One kitchen per vehicle. */
  async pickup(p: Principal, assignmentId: string) {
    const now = this.clock.now();
    return this.db.transaction(async (tx) => {
      const va = await tx.query.vehicleAssignments.findFirst({ where: eq(vehicleAssignments.id, assignmentId) });
      if (!va) throw notFound('Assignment');
      if (!isOps(p) && va.riderUserId !== p.id) throw forbidden('Not your assignment');
      if (va.departedAt) return { alreadyDeparted: true, departedAt: va.departedAt };
      const bk = await tx.query.batchKitchens.findFirst({ where: eq(batchKitchens.id, va.batchKitchenId) });
      if (bk!.status !== 'packed' && bk!.status !== 'picked_up') throw conflict('not_packed', 'The kitchen has not packed this batch yet');
      const batch = await tx.query.deliveryBatches.findFirst({ where: eq(deliveryBatches.id, bk!.batchId) });
      await tx.update(vehicleAssignments).set({ departedAt: now }).where(eq(vehicleAssignments.id, va.id));
      await tx.update(containerLoads).set({ vehicleAssignmentId: va.id }).where(and(eq(containerLoads.batchKitchenId, bk!.id), isNull(containerLoads.vehicleAssignmentId)));
      await tx.update(batchKitchens).set({ status: 'picked_up', pickedUpAt: now }).where(eq(batchKitchens.id, bk!.id));
      const moved = await tx.update(packages).set({ status: 'in_transit' }).where(and(eq(packages.batchKitchenId, bk!.id), eq(packages.status, 'packed'))).returning({ orderId: packages.orderId });
      await this.advanceOrders(tx, moved.map((m) => m.orderId), 'in_transit');
      await tx.update(runs).set({ status: 'dispatched' }).where(and(eq(runs.id, batch!.runId), eq(runs.status, 'locked')));
      await recordScan(tx, { type: 'picked_up', at: now, actorUserId: p.id, runId: batch!.runId, batchKitchenId: bk!.id, meta: { assignmentId: va.id } });
      // In-app "on the way" with an arrival estimate: departure plus the kitchen's ride time.
      const kitchen = await tx.query.kitchens.findFirst({ where: eq(kitchens.id, bk!.kitchenId) });
      const point = await tx.query.handoverPoints.findFirst({ where: eq(handoverPoints.id, batch!.handoverPointId) });
      const arrive = new Date(now.getTime() + (kitchen?.rideMinutes ?? 0) * 60_000);
      const run = await tx.query.runs.findFirst({ where: eq(runs.id, batch!.runId) });
      const eta = istClock(run && arrive < run.readyAt ? run.readyAt : arrive);
      const riding = await tx.selectDistinct({ id: orders.id, userId: orders.userId, bagCode: orders.bagCode }).from(orders)
        .where(and(eq(orders.batchKitchenId, bk!.id), eq(orders.status, 'in_transit')));
      await this.notify.enqueue(tx, riding.map((o) => ({
        userId: o.userId, orderId: o.id, runId: batch!.runId, kind: 'general' as const,
        body: `On the way: bag ${o.bagCode} left ${kitchen?.name ?? 'the kitchen'}. Ready to collect at ${point?.name ?? 'your desk'} from about ${eta}.`,
      })));
      return { departedAt: now, packages: moved.length };
    });
  }

  /** Rider swaps full crates for empties and leaves within 3 minutes. */
  async leaveDesk(p: Principal, assignmentId: string) {
    const now = this.clock.now();
    const va = await this.db.query.vehicleAssignments.findFirst({ where: eq(vehicleAssignments.id, assignmentId) });
    if (!va) throw notFound('Assignment');
    if (!isOps(p) && va.riderUserId !== p.id) throw forbidden('Not your assignment');
    if (!va.arrivedAt) throw conflict('not_arrived', 'The desk has not scanned this delivery in');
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
    return rows.map((r) => ({ batchId: r.batch.id, run: r.run.name, pickupPoint: r.point, readyAt: r.run.readyAt, windowEndAt: r.run.windowEndAt, arrivedAt: r.batch.arrivedAt, readySentAt: r.batch.readySentAt }));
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
   * One desk scan when the rider arrives (IF-07): crates in, probe readings, food at the
   * handover point. "Ready" goes out on this scan, never by the clock (Principle 6), and
   * not before T.
   */
  async deskArrival(p: Principal, batchId: string, input: { vehicleAssignmentId: string; probes: { containerCode: string; temperatureC: number }[] }) {
    const now = this.clock.now();
    const result = await this.db.transaction(async (tx) => {
      const batch = await tx.query.deliveryBatches.findFirst({ where: eq(deliveryBatches.id, batchId) });
      if (!batch) throw notFound('Batch');
      const pts = this.pointIds(p);
      if (pts !== 'all' && !pts.includes(batch.handoverPointId)) throw forbidden('Not your desk');
      const va = await tx.query.vehicleAssignments.findFirst({ where: eq(vehicleAssignments.id, input.vehicleAssignmentId) });
      if (!va) throw notFound('Vehicle assignment');
      const bk = await tx.query.batchKitchens.findFirst({ where: eq(batchKitchens.id, va.batchKitchenId) });
      if (bk!.batchId !== batch.id) throw bad('wrong_desk', 'This vehicle is not delivering to this desk');
      if (va.arrivedAt) return { alreadyArrived: true, outOfRange: 0, credited: 0 };
      if (!va.departedAt) throw conflict('not_departed', 'The rider has not picked up from the kitchen');

      const loads = await tx.select({ l: containerLoads, code: containers.code }).from(containerLoads)
        .innerJoin(containers, eq(containers.id, containerLoads.containerId)).where(eq(containerLoads.vehicleAssignmentId, va.id));
      const missing = loads.filter((l) => !input.probes.some((pr) => pr.containerCode === l.code));
      if (missing.length) throw bad('probe_missing', `Probe one item in every container: missing ${missing.map((m) => m.code).join(', ')}`);

      let outOfRange = 0;
      let credited = 0;
      for (const l of loads) {
        const reading = input.probes.find((pr) => pr.containerCode === l.code)!;
        const inRange = l.l.temperature === 'hot' ? reading.temperatureC >= HOT_MIN_C : reading.temperatureC <= COLD_MAX_C;
        await tx.insert(probeReadings).values({ containerLoadId: l.l.id, temperatureC: reading.temperatureC.toFixed(1), inRange, recordedBy: p.id, recordedAt: now });
        await recordScan(tx, { type: 'probe', at: now, actorUserId: p.id, runId: batch.runId, containerLoadId: l.l.id, handoverPointId: batch.handoverPointId, meta: { temperatureC: reading.temperatureC, inRange } });
        if (!inRange) {
          outOfRange++;
          // Out-of-range readings are logged and that container's people are credited.
          const affected = await tx.selectDistinct({ orderId: packages.orderId, userId: orders.userId }).from(packages)
            .innerJoin(orders, eq(orders.id, packages.orderId)).where(eq(packages.containerLoadId, l.l.id));
          for (const a of affected) {
            const ins = await tx.insert(creditEntries).values({ userId: a.userId, orderId: a.orderId, amountPaise: PROBE_CREDIT_PAISE, reason: 'probe_out_of_range', createdAt: now })
              .onConflictDoNothing().returning();
            if (ins.length) {
              credited++;
              await this.notify.enqueue(tx, { userId: a.userId, orderId: a.orderId, runId: batch.runId, kind: 'credit', body: `Your food was outside the safe temperature at the desk. ₹${PROBE_CREDIT_PAISE / 100} credit added.` });
            }
          }
        }
      }
      await tx.update(vehicleAssignments).set({ arrivedAt: now }).where(eq(vehicleAssignments.id, va.id));
      await tx.update(batchKitchens).set({ status: 'at_desk' }).where(eq(batchKitchens.id, bk!.id));
      await tx.update(deliveryBatches).set({ arrivedAt: now }).where(and(eq(deliveryBatches.id, batch.id), isNull(deliveryBatches.arrivedAt)));
      const moved = await tx.update(packages).set({ status: 'at_handover' })
        .where(and(eq(packages.batchKitchenId, bk!.id), eq(packages.status, 'in_transit'))).returning({ orderId: packages.orderId });
      await this.advanceOrders(tx, moved.map((m) => m.orderId), 'at_handover');
      await recordScan(tx, { type: 'desk_arrival', at: now, actorUserId: p.id, runId: batch.runId, batchKitchenId: bk!.id, handoverPointId: batch.handoverPointId, meta: { assignmentId: va.id, containers: loads.length } });
      return { alreadyArrived: false, outOfRange, credited, packages: moved.length };
    });
    const ready = await this.sendReady(batchId);
    return { ...result, readySent: ready };
  }

  /**
   * Sends "Ready" for every bag at the handover point whose window has started (L3: as soon
   * as it is at the counter). Opens the drop point's containers. Safe to call repeatedly.
   */
  async sendReady(batchId: string): Promise<number> {
    const now = this.clock.now();
    return this.db.transaction(async (tx) => {
      const batch = await tx.query.deliveryBatches.findFirst({ where: eq(deliveryBatches.id, batchId) });
      const run = await tx.query.runs.findFirst({ where: eq(runs.id, batch!.runId) });
      if (run!.lane !== 'L3' && now < run!.readyAt) return 0;
      const point = await tx.query.handoverPoints.findFirst({ where: eq(handoverPoints.id, batch!.handoverPointId) });
      const due = await tx.select({ id: orders.id, userId: orders.userId, bagCode: orders.bagCode }).from(orders)
        .where(and(eq(orders.batchId, batchId), eq(orders.status, 'at_handover'),
          notExists(tx.select({ x: sql`1` }).from(notifications).where(and(eq(notifications.orderId, orders.id), eq(notifications.kind, 'ready'))))));
      if (!due.length) return 0;
      const opened = await tx.update(containerLoads).set({ openedAt: now })
        .where(and(isNull(containerLoads.openedAt), inArray(containerLoads.batchKitchenId,
          tx.select({ id: batchKitchens.id }).from(batchKitchens).where(and(eq(batchKitchens.batchId, batchId), eq(batchKitchens.status, 'at_desk'))))))
        .returning({ id: containerLoads.id });
      const collectBy = run!.lane === 'L3' ? null : istClock(run!.windowEndAt);
      await this.notify.enqueue(tx, due.map((o) => ({
        userId: o.userId, orderId: o.id, runId: run!.id, kind: 'ready' as const,
        body: `Ready: bag ${o.bagCode} at ${point!.name}.${collectBy ? ` Collect by ${collectBy}.` : ''} Scan the bag's QR to take it.`,
      })));
      await recordScans(tx, [
        ...opened.map((l) => ({ type: 'container_opened' as const, at: now, runId: run!.id, containerLoadId: l.id, handoverPointId: point!.id })),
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
