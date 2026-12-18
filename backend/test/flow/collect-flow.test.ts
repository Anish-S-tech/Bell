/**
 * End-to-end flow on a simulated clock: order, pay, cut-off, pack, ride, desk scan, collect.
 * Proves the collection rule agreed on 13 Dec 2026: only the owner, or a friend holding the
 * owner's one-time delegate code, can take a bag. Being in the same group is not enough.
 * Also checks the "On the way" alert and the arrival estimate along the way.
 *
 * Talks to the database directly (no API server), so run it against a seeded test database
 * with nothing else connected (PGlite takes one connection at a time). It moves the database's
 * runs forward through tomorrow, so run it LAST, after the API tests, then reseed:
 *   DATABASE_URL=postgres://postgres:postgres@localhost:5544/postgres npx vitest run test/flow
 */
import { PlatformClient } from '../../src/integration/platform';
import { PlatformSyncService } from '../../src/integration/platform-sync.service';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import * as s from '../../src/db/schema';
import { createDb } from '../../src/db/client';
import { Pool } from 'pg';
import { ManualClock } from '../../src/common/tokens';
import type { Principal } from '../../src/common/auth';
import { MockGateway } from '../../src/common/gateway';
import { addDays, addMin, istDate } from '../../src/domain/time';
import { CatalogService } from '../../src/services/catalog.service';
import { FulfilmentService } from '../../src/services/fulfilment.service';
import { NotifyService } from '../../src/services/notify.service';
import { OrdersService } from '../../src/services/orders.service';
import { PaymentsService } from '../../src/services/payments.service';
import { SchedulerService } from '../../src/services/scheduler.service';
import { ShareService } from '../../src/services/share.service';

const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
const db = createDb(pool);
afterAll(() => pool.end());

let clock: ManualClock;
let orders: OrdersService;
let fulfilment: FulfilmentService;
let scheduler: SchedulerService;
let share: ShareService;
let payments: PaymentsService;
let ops: Principal;
let run: typeof s.runs.$inferSelect;

const newUser = async (name: string, campusId: string, pointId: string) => {
  const phone = `96${String(Date.now()).slice(-5)}${String(Math.floor(Math.random() * 1000)).padStart(3, '0')}`;
  const [u] = await db.insert(s.users).values({ phone, name, campusId, defaultHandoverPointId: pointId }).returning();
  return u;
};

beforeAll(async () => {
  // Tomorrow's Night run in Chennai, so nothing else is touching it.
  const [campus] = await db.select().from(s.campuses).where(eq(s.campuses.code, 'KIT-CHN'));
  const tomorrow = addDays(istDate(), 1);
  [run] = await db.select().from(s.runs).where(and(eq(s.runs.campusId, campus.id), eq(s.runs.serviceDate, tomorrow), eq(s.runs.name, 'Night run')));
  if (!run) throw new Error(`No Night run for ${tomorrow}: seed the test database first`);
  clock = new ManualClock(addMin(run.opensAt, 1));
  const platform = new PlatformClient(); platform.silent = true;
  const notify = new NotifyService(db, clock, platform); notify.silent = true;
  const catalog = new CatalogService(db, clock);
  const gateway = new MockGateway();
  payments = new PaymentsService(db, clock, gateway, notify);
  orders = new OrdersService(db, clock, gateway, catalog, payments, notify);
  fulfilment = new FulfilmentService(db, clock, notify);
  scheduler = new SchedulerService(db, clock, catalog, notify, payments, orders, fulfilment, new PlatformSyncService(db, clock, platform));
  share = new ShareService(db, clock, catalog, orders);
  const [opsUser] = await db.select().from(s.users).where(eq(s.users.phone, '9000099999'));
  ops = { id: opsUser.id, phone: opsUser.phone, name: opsUser.name, campusId: null, roles: [{ role: 'ops_admin', campusId: null, kitchenId: null, handoverPointId: null }] } as any;
  await scheduler.tick(); // opens the run
}, 60_000);

describe('collecting a bag at the desk', () => {
  it('owner collects; a group member without a code is refused; with the owner\'s code a friend collects', async () => {
    const [cauvery] = await db.select().from(s.handoverPoints).where(eq(s.handoverPoints.name, 'Cauvery Hostel desk'));
    const menu = await db.select({ id: s.menuItems.id, kitchenId: s.menuItems.kitchenId, name: s.menuItems.name }).from(s.runMenuItems)
      .innerJoin(s.menuItems, eq(s.menuItems.id, s.runMenuItems.menuItemId)).where(eq(s.runMenuItems.runId, run.id));
    const dish = menu.find((m) => m.name === 'Egg bhurji bowl')!;
    expect(dish).toBeTruthy();

    // Three friends in one Bell Share group, each paying for their own bag.
    const host = await newUser('Flow Host', run.campusId, cauvery.id);
    const friend = await newUser('Flow Friend', run.campusId, cauvery.id);
    const stranger = await newUser('Flow Stranger', run.campusId, cauvery.id);
    const link = await share.create(host.id, { runId: run.id, kitchenId: dish.kitchenId, handoverPointId: cauvery.id });
    const place = async (userId: string) => {
      const r = await orders.create(userId, { runId: run.id, shareLinkCode: link.code, items: [{ menuItemId: dish.id, quantity: 2 }] });
      await payments.capture(r.payment.providerOrderId, {});
      return r.order;
    };
    const hostOrder = await place(host.id);
    const friendOrder = await place(friend.id);
    await place(stranger.id); // a stranger who got the forwarded group code

    // Cut-off: the run locks, sheets go to the kitchen and a rider is booked.
    clock.set(addMin(run.lockAt, 1));
    await scheduler.tick();
    const [bk] = await db.select().from(s.batchKitchens).where(eq(s.batchKitchens.id, (await db.query.orders.findFirst({ where: eq(s.orders.id, hostOrder.id) }))!.batchKitchenId!));
    expect(bk.status).toBe('sheet_sent');

    // Kitchen packs into a hot crate.
    clock.set(addMin(run.packBy, -5));
    const crates = await db.select().from(s.containers).where(and(eq(s.containers.campusId, run.campusId), eq(s.containers.type, 'hot_crate'), eq(s.containers.active, true)));
    let packed = false;
    for (const c of crates) {
      try { await fulfilment.pack(ops, bk.id, { hotContainerCodes: [c.code] }); packed = true; break; } catch (e: any) { if (e?.response?.code !== 'container_in_use') throw e; }
    }
    expect(packed).toBe(true);

    // Rider picks up: everyone gets "On the way" with an arrival estimate.
    const [va] = await db.select().from(s.vehicleAssignments).where(eq(s.vehicleAssignments.batchKitchenId, bk.id));
    await fulfilment.pickup(ops, va.id);
    const view = await orders.orderView(hostOrder.id, host.id);
    expect(view.status).toBe('in_transit');
    expect(view.arrival.basis).toBe('rider');
    const onTheWay = await db.select().from(s.notifications).where(and(eq(s.notifications.orderId, hostOrder.id), eq(s.notifications.kind, 'general')));
    expect(onTheWay.some((n) => n.body.startsWith('On the way'))).toBe(true);

    // Desk scans the crate in at the ready time; "Ready" goes out.
    clock.set(run.readyAt);
    const loads = await db.select({ code: s.containers.code }).from(s.containerLoads).innerJoin(s.containers, eq(s.containers.id, s.containerLoads.containerId))
      .where(eq(s.containerLoads.vehicleAssignmentId, va.id));
    const batchId = (await db.query.orders.findFirst({ where: eq(s.orders.id, hostOrder.id) }))!.batchId;
    await fulfilment.deskArrival(ops, batchId, { vehicleAssignmentId: va.id, probes: loads.map((l) => ({ containerCode: l.code, temperatureC: 68 })) });
    const ready = await db.select().from(s.notifications).where(and(inArray(s.notifications.orderId, [hostOrder.id, friendOrder.id]), eq(s.notifications.kind, 'ready')));
    expect(ready.length).toBe(2);

    // The stranger is in the same group and has paid, but it is not their bag.
    await expect(fulfilment.collect(stranger.id, hostOrder.bagCode)).rejects.toMatchObject({ response: { code: 'not_your_bag' } });
    // Nor can the friend take the host's bag without a code.
    await expect(fulfilment.collect(friend.id, hostOrder.bagCode)).rejects.toMatchObject({ response: { code: 'not_your_bag' } });
    // With the host's one-time delegate code, the friend can.
    const code = await orders.issueDelegateCode(host.id, hostOrder.id);
    const r = await fulfilment.collect(friend.id, hostOrder.bagCode, code.delegateCode);
    expect(r.how).toBe('delegate');
    // The friend collects their own bag as the owner.
    expect((await fulfilment.collect(friend.id, friendOrder.bagCode)).how).toBe('owner');
    const after = await orders.orderView(hostOrder.id, host.id);
    expect(after.status).toBe('collected');
    expect(after.collectedBySomeoneElse).toBe(true);
  }, 120_000);
});
