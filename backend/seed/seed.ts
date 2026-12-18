/**
 * Seeds Swiggy Bell with reference data, then replays the last SEED_DAYS days (default 14)
 * through the real services on a manual clock: orders, group links, UPI payments, locks,
 * run sheets, packing, riders, desk scans with probe readings, "Ready", collection,
 * delegates, Last-Bite, late kitchens and credits. Today is replayed up to the current time,
 * so later runs today are open and taking orders.
 *
 * Usage: npm run db:reset   (drops, migrates and seeds)
 *        npm run db:seed    (on an empty, migrated database)
 */
import { PlatformClient } from '../src/integration/platform';
import { PlatformSyncService } from '../src/integration/platform-sync.service';
import 'reflect-metadata';
import 'dotenv/config';
import { and, eq, inArray, sql, asc } from 'drizzle-orm';
import { createDb, createPool, Db } from '../src/db/client';
import * as s from '../src/db/schema';
import { ManualClock, SystemClock } from '../src/common/tokens';
import { MockGateway } from '../src/common/gateway';
import type { Principal, RoleGrant } from '../src/common/auth';
import { NotifyService } from '../src/services/notify.service';
import { CatalogService } from '../src/services/catalog.service';
import { PaymentsService } from '../src/services/payments.service';
import { OrdersService } from '../src/services/orders.service';
import { FulfilmentService } from '../src/services/fulfilment.service';
import { SchedulerService } from '../src/services/scheduler.service';
import { ShareService } from '../src/services/share.service';
import { addDays, addMin, istAt, istDate, isoWeekday } from '../src/domain/time';
import { CAMPUSES, CampusSeed, FIRST_NAMES_F, FIRST_NAMES_M, INITIALS } from './data';

// ---------- Deterministic randomness ----------
let seedState = Number(process.env.SEED_RANDOM ?? 20261210);
function rand(): number {
  seedState |= 0; seedState = (seedState + 0x6d2b79f5) | 0;
  let t = Math.imul(seedState ^ (seedState >>> 15), 1 | seedState);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const chance = (p: number) => rand() < p;
const between = (a: number, b: number) => a + rand() * (b - a);
const int = (a: number, b: number) => Math.floor(between(a, b + 1));
const pick = <T>(xs: T[]): T => xs[Math.floor(rand() * xs.length)];
function sample<T>(xs: T[], n: number): T[] {
  const copy = [...xs];
  for (let i = copy.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [copy[i], copy[j]] = [copy[j], copy[i]]; }
  return copy.slice(0, n);
}

// ---------- Event queue on a manual clock ----------
type Ev = { at: number; seq: number; fn: () => Promise<void> };
class Sim {
  private q: Ev[] = [];
  private seq = 0;
  constructor(private clock: ManualClock) {}
  at(when: Date, fn: () => Promise<void>) {
    const ev = { at: when.getTime(), seq: this.seq++, fn };
    let i = this.q.length;
    while (i > 0 && (this.q[i - 1].at > ev.at || (this.q[i - 1].at === ev.at && this.q[i - 1].seq > ev.seq))) i--;
    this.q.splice(i, 0, ev);
  }
  async runUntil(limit: Date) {
    while (this.q.length && this.q[0].at <= limit.getTime()) {
      const ev = this.q.shift()!;
      this.clock.set(new Date(ev.at));
      await ev.fn();
    }
  }
}

const stats: Record<string, number> = {};
const bump = (k: string, n = 1) => { stats[k] = (stats[k] ?? 0) + n; };
async function attempt(label: string, fn: () => Promise<unknown>) {
  try { const r = await fn(); bump(`${label}.ok`); return r; }
  catch (e: any) { bump(`${label}.rejected:${e?.response?.code ?? e?.message?.slice(0, 40)}`); return null; }
}

// ---------- Static data ----------
interface CampusCtx {
  seed: CampusSeed; id: string;
  kitchens: Map<string, typeof s.kitchens.$inferSelect>;
  items: Map<string, typeof s.menuItems.$inferSelect>; // "kitchenKey:name"
  points: Map<string, typeof s.handoverPoints.$inferSelect>;
  users: { id: string; name: string; phone: string; point: string; type: 'student' | 'staff' | 'visitor'; female: boolean }[];
  hotCrates: string[]; coldBoxes: string[];
}

/** Seeded people joined well before the replayed history, so "new this week" counts only real sign-ups. */
const SEEDED_JOIN = new Date(new SystemClock().now().getTime() - 45 * 86_400_000);

async function insertStatic(db: Db, today: string) {
  await db.insert(s.pricingRules).values([
    { lane: 'L1', percentBp: 500, minFeePaise: 100, maxFeePaise: 500, smallItemPricePaise: 0, smallItemMinBasketPaise: 0, effectiveFrom: '2026-01-01' },
    { lane: 'L2', percentBp: 800, minFeePaise: 400, maxFeePaise: 1500, effectiveFrom: '2026-01-01' },
    { lane: 'L3', percentBp: 0, minFeePaise: 0, maxFeePaise: 0, smallItemPricePaise: 0, smallItemMinBasketPaise: 0, effectiveFrom: '2026-01-01' },
  ]);

  const [ops] = await db.insert(s.users).values({ phone: '9000099999', name: 'Bell Ops', type: 'staff' }).returning();
  await db.insert(s.staffRoles).values({ userId: ops.id, role: 'ops_admin' });

  const ctxs: CampusCtx[] = [];
  let campusNo = 0;
  for (const cs of CAMPUSES) {
    campusNo++;
    const [campus] = await db.insert(s.campuses).values({ code: cs.code, joinCode: cs.joinCode ?? null, emailDomains: cs.emailDomains ?? [], name: cs.name, city: cs.city, mode: cs.mode, language: cs.language }).returning();
    await db.insert(s.laneSwitches).values((['L1', 'L2', 'L3'] as const).map((lane) => ({ campusId: campus.id, lane, enabled: cs.lanes[lane], changedBy: ops.id })));
    const blocks = await db.insert(s.campusBlocks).values(cs.blocks.map((b) => ({ campusId: campus.id, name: b.name, kind: b.kind, curfew: b.curfew ?? null }))).returning();
    const blockId = new Map(blocks.map((b) => [b.name, b.id]));

    const kitchens = new Map<string, typeof s.kitchens.$inferSelect>();
    const items = new Map<string, typeof s.menuItems.$inferSelect>();
    for (const k of cs.kitchens) {
      const [row] = await db.insert(s.kitchens).values({
        campusId: campus.id, name: k.name, type: k.type, onSwiggy: k.onSwiggy ?? true, swiggyRestaurantId: k.swiggyId ?? null, whatsappPhone: k.whatsappPhone ?? null,
        rideMinutes: k.rideMinutes, maxBatch: k.maxBatch, opensAt: k.opensAt ?? null, closesAt: k.closesAt ?? null, commissionBp: k.commissionBp ?? 2000,
      }).returning();
      kitchens.set(k.key, row);
      const rows = await db.insert(s.menuItems).values(k.items.map((i) => ({
        kitchenId: row.id, name: i.name, category: i.category, pricePaise: i.price * 100, temperature: i.temperature, holdMinutes: i.hold ?? 60, isLight: i.light ?? false,
      }))).returning();
      rows.forEach((r) => items.set(`${k.key}:${r.name}`, r));
    }

    const points = new Map<string, typeof s.handoverPoints.$inferSelect>();
    for (const p of cs.points) {
      const [row] = await db.insert(s.handoverPoints).values({
        campusId: campus.id, name: p.name, type: p.type, lane: p.lane, blockId: p.block ? blockId.get(p.block)! : null,
        kitchenId: p.kitchen ? kitchens.get(p.kitchen)!.id : null, hasFreezer: p.hasFreezer ?? false, womenOnly: p.womenOnly ?? false,
        lat: p.lat.toFixed(6), lng: p.lng.toFixed(6),
      }).returning();
      points.set(p.key, row);
    }

    for (const sc of cs.schedules) {
      const [row] = await db.insert(s.runSchedules).values({
        campusId: campus.id, name: sc.name, lane: sc.lane, readyTime: sc.readyTime, readyDayOffset: sc.readyDayOffset ?? 0,
        lockOffsetMin: sc.lockOffsetMin, windowMin: sc.windowMin, openOffsetMin: sc.openOffsetMin, daysOfWeek: sc.days,
        examOnly: sc.examOnly ?? false, womenOnly: sc.womenOnly ?? false, capacity: sc.capacity,
      }).returning();
      await db.insert(s.scheduleMenuItems).values(sc.menu.map((m) => {
        const it = items.get(m);
        if (!it) throw new Error(`Seed menu item not found: ${m}`);
        return { scheduleId: row.id, menuItemId: it.id };
      }));
    }

    const prefix = cs.code.split('-')[0];
    const hot = Array.from({ length: cs.containers.hot }, (_, i) => `${prefix}-HC-${String(i + 1).padStart(2, '0')}`);
    const cold = Array.from({ length: cs.containers.cold }, (_, i) => `${prefix}-CB-${String(i + 1).padStart(2, '0')}`);
    await db.insert(s.containers).values([
      ...hot.map((code) => ({ campusId: campus.id, code, type: 'hot_crate' as const })),
      ...cold.map((code) => ({ campusId: campus.id, code, type: 'cold_box' as const })),
    ]);

    // Mess menu: 3 weeks back to 2 weeks ahead, from the weekly cycle. Entered by hand in real life.
    const mess: (typeof s.messMenuDays.$inferInsert)[] = [];
    for (let d = -21; d <= 14; d++) {
      const date = addDays(today, d);
      const [bf, dinner, factor] = cs.messWeek[isoWeekday(date) - 1];
      mess.push({ campusId: campus.id, menuDate: date, meal: 'breakfast', dishes: bf, menuFactor: '1.00' });
      mess.push({ campusId: campus.id, menuDate: date, meal: 'dinner', dishes: dinner, menuFactor: factor.toFixed(2) });
    }
    await db.insert(s.messMenuDays).values(mess);

    // Exams: the week around today on the Chennai campus (so the 12:15 AM run appears); a fest next month.
    if (cs.code === 'KIT-CHN') {
      await db.insert(s.campusCalendar).values([
        { campusId: campus.id, kind: 'exam', label: 'End-semester exams', startDate: addDays(today, -4), endDate: addDays(today, 3) },
        { campusId: campus.id, kind: 'fest', label: 'Kaveri Fest', startDate: addDays(today, 24), endDate: addDays(today, 26) },
      ]);
    }

    // People. Phones: 90000<campus><seq>; staff 90001<campus><seq>.
    const users: CampusCtx['users'] = [];
    let n = 0;
    const addUser = async (point: string, type: 'student' | 'staff' | 'visitor', female: boolean) => {
      n++;
      const name = `${pick(female ? FIRST_NAMES_F : FIRST_NAMES_M)} ${pick(INITIALS.split(''))}`;
      const phone = `90000${campusNo}${String(n).padStart(4, '0')}`;
      // Seeded people count as members already; visitors did not say what they are.
      const [u] = await db.insert(s.users).values({ phone, name, type: type === 'visitor' ? null : type, campusId: campus.id, defaultHandoverPointId: points.get(point)!.id, verifiedVia: 'seed', verifiedAt: SEEDED_JOIN, createdAt: SEEDED_JOIN }).returning();
      users.push({ id: u.id, name, phone, point, type, female });
    };
    for (const g of cs.people.students) for (let i = 0; i < g.count; i++) await addUser(g.point, 'student', !!points.get(g.point)!.womenOnly || (cs.code === 'TCE-PDK' && chance(0.3)));
    for (const g of cs.people.staff) for (let i = 0; i < g.count; i++) await addUser(g.point, 'staff', chance(0.4));
    for (let i = 0; i < cs.people.visitors; i++) await addUser(cs.people.staff[0]?.point ?? cs.points[0].key, 'visitor', chance(0.5));

    let st = 0;
    for (const r of cs.staffRoles) {
      st++;
      const [u] = await db.insert(s.users).values({ phone: `90001${campusNo}${String(st).padStart(4, '0')}`, name: r.name, type: 'staff', campusId: campus.id, verifiedVia: 'seed', verifiedAt: SEEDED_JOIN, createdAt: SEEDED_JOIN }).returning();
      await db.insert(s.staffRoles).values({
        userId: u.id, role: r.role, campusId: campus.id,
        kitchenId: r.kitchen ? kitchens.get(r.kitchen)!.id : null, handoverPointId: r.point ? points.get(r.point)!.id : null,
      });
    }
    ctxs.push({ seed: cs, id: campus.id, kitchens, items, points, users, hotCrates: hot, coldBoxes: cold });
  }
  return { ctxs, opsId: ops.id };
}

// ---------- Simulation ----------
async function main() {
  const pool = createPool();
  const db = createDb(pool);
  const [existing] = await db.select({ n: sql<number>`count(*)::int` }).from(s.campuses);
  if (existing.n > 0) {
    console.error('Database already has data. Run "npm run db:reset" to start fresh.');
    process.exit(1);
  }

  const realNow = new SystemClock().now(); // honours BELL_CLOCK_SHIFT_MIN in development
  const today = istDate(realNow);
  const days = Number(process.env.SEED_DAYS ?? 14);
  const t0 = Date.now();
  console.log(`Seeding: reference data, then ${days} days of history up to ${realNow.toISOString()} ...`);
  const { ctxs, opsId } = await insertStatic(db, today);

  const clock = new ManualClock(istAt(addDays(today, -days), '00:00'));
  const platform = new PlatformClient(); platform.silent = true;
  const notify = new NotifyService(db, clock, platform); notify.silent = true;
  const catalog = new CatalogService(db, clock);
  const gateway = new MockGateway();
  const payments = new PaymentsService(db, clock, gateway, notify);
  const orders = new OrdersService(db, clock, gateway, catalog, payments, notify);
  const fulfilment = new FulfilmentService(db, clock, notify);
  const scheduler = new SchedulerService(db, clock, catalog, notify, payments, orders, fulfilment, new PlatformSyncService(db, clock, platform));
  const share = new ShareService(db, clock, catalog, orders);
  const sim = new Sim(clock);

  const principals = new Map<string, Principal>();
  async function principal(userId: string): Promise<Principal> {
    if (principals.has(userId)) return principals.get(userId)!;
    const u = (await db.query.users.findFirst({ where: eq(s.users.id, userId) }))!;
    const roles = await db.select().from(s.staffRoles).where(eq(s.staffRoles.userId, userId));
    const p: Principal = { id: u.id, swiggyUserId: u.swiggyUserId, phone: u.phone, name: u.name, campusId: u.campusId, roles: roles.map((r) => ({ role: r.role, campusId: r.campusId, kitchenId: r.kitchenId, handoverPointId: r.handoverPointId }) as RoleGrant) };
    principals.set(userId, p);
    return p;
  }
  const ops = await principal(opsId);
  async function kitchenActor(kitchenId: string): Promise<Principal> {
    const [r] = await db.select().from(s.staffRoles).where(and(eq(s.staffRoles.role, 'kitchen_staff'), eq(s.staffRoles.kitchenId, kitchenId)));
    return r ? principal(r.userId) : ops; // Hotels on WhatsApp have no app login; ops records for them.
  }
  async function deskActor(pointId: string): Promise<Principal> {
    const [r] = await db.select().from(s.staffRoles).where(and(eq(s.staffRoles.role, 'attendant'), eq(s.staffRoles.handoverPointId, pointId)));
    return r ? principal(r.userId) : ops;
  }

  const steps = async () => {
    await scheduler.openRuns(); await scheduler.expireUnpaid(); await scheduler.overflow(); await scheduler.lockDueRuns();
    await scheduler.lateKitchens(); await scheduler.readyDue(); await scheduler.reminders(); await scheduler.lastBite();
    await scheduler.processOutbox(); await notify.dispatch(1000);
  };

  // Which crates are free: a container is busy from sealing until its load is opened at the desk.
  async function freeContainers(campusId: string, type: 'hot_crate' | 'cold_box', n: number): Promise<string[]> {
    const rows = await db.select({ code: s.containers.code }).from(s.containers)
      .where(and(eq(s.containers.campusId, campusId), eq(s.containers.type, type),
        sql`not exists (select 1 from container_loads cl where cl.container_id = ${s.containers.id} and cl.opened_at is null)`))
      .orderBy(asc(s.containers.code));
    return rows.slice(0, n).map((r) => r.code);
  }

  const userBalance = async (userId: string) => orders.creditBalance(db, userId);

  // ---- Place one order (and maybe pay for it) ----
  async function placeOrder(ctx: CampusCtx, run: typeof s.runs.$inferSelect, user: CampusCtx['users'][number], pointKey: string, kitchenKey: string, shareLinkCode?: string) {
    const runItems = await db.select({ item: s.menuItems }).from(s.runMenuItems).innerJoin(s.menuItems, eq(s.menuItems.id, s.runMenuItems.menuItemId))
      .where(and(eq(s.runMenuItems.runId, run.id), eq(s.runMenuItems.available, true)));
    const point = ctx.points.get(pointKey)!;
    const kitchenId = ctx.kitchens.get(kitchenKey)!.id;
    const fromKitchen = runItems.map((r) => r.item).filter((i) => i.kitchenId === kitchenId && (i.temperature !== 'frozen' || point.hasFreezer));
    if (!fromKitchen.length) return;
    const chosen = sample(fromKitchen, Math.min(fromKitchen.length, chance(0.55) ? 1 : chance(0.7) ? 2 : 3));
    const lines = chosen.map((i) => ({ menuItemId: i.id, quantity: i.pricePaise < 4000 ? int(1, 3) : chance(0.85) ? 1 : 2 }));
    const insta = ctx.kitchens.get('instamart');
    if (run.lane === 'L2' && insta && chance(0.18)) {
      const extra = runItems.map((r) => r.item).filter((i) => i.kitchenId === insta.id);
      if (extra.length) lines.push({ menuItemId: pick(extra).id, quantity: 1 });
    }
    const useCredits = (await userBalance(user.id)) >= 1000 && chance(0.6);
    const res: any = await attempt('order', () => orders.create(user.id, {
      runId: run.id, handoverPointId: shareLinkCode ? undefined : point.id, shareLinkCode, items: lines, useCredits,
    }));
    if (!res) return;
    if (res.payment.provider === 'credit') return;
    if (chance(0.05)) { bump('order.abandoned'); return; } // never pays: the place is released
    const payAt = addMin(clock.now(), between(0.3, 3));
    sim.at(payAt < run.lockAt ? payAt : addMin(run.lockAt, -0.2), async () => {
      await attempt('payment', () => payments.capture(res.payment.providerOrderId, {
        payerVpa: `${user.name.split(' ')[0].toLowerCase()}${user.phone.slice(-3)}@ok${pick(['axis', 'hdfc', 'sbi', 'icici'])}`, payerPhone: user.phone,
      }));
    });
  }

  // ---- Plan a whole run's life ----
  async function planRun(ctx: CampusCtx, run: typeof s.runs.$inferSelect) {
    const name = run.name;
    const menuFactor = Number((await db.select().from(s.messMenuDays).where(and(eq(s.messMenuDays.campusId, ctx.id), eq(s.messMenuDays.menuDate, run.serviceDate), eq(s.messMenuDays.meal, 'dinner'))))[0]?.menuFactor ?? 1);
    const wk = isoWeekday(run.serviceDate);
    const rural = ctx.seed.code === 'TCE-PDK';

    // Who can order, where, from which kitchens, and how many.
    type Plan = { pool: CampusCtx['users']; point: (u: CampusCtx['users'][number]) => string; kitchens: [string, number][]; count: number };
    let plan: Plan;
    if (run.lane === 'L1' && name.startsWith('Tea')) {
      plan = { pool: ctx.users, point: () => 'shelf', kitchens: [['canteen', 1]], count: Math.round((rural ? 12 : 22) * (wk === 6 ? 0.5 : 1) * between(0.75, 1.2)) };
    } else if (run.lane === 'L1') {
      plan = { pool: ctx.users, point: () => 'juicebar', kitchens: [['juice', 1]], count: Math.round(12 * between(0.7, 1.3)) };
    } else if (run.womenOnly) {
      plan = { pool: ctx.users.filter((u) => u.point === 'tamira'), point: () => 'tamira', kitchens: [['bowls', 0.65], ['kulfi', 0.35]], count: Math.round(9 * menuFactor * between(0.7, 1.25)) };
    } else if (run.lane === 'L2' && name.startsWith('Exam')) {
      plan = { pool: ctx.users.filter((u) => u.point !== 'tamira'), point: (u) => u.point, kitchens: [['wraps', 0.75], ['kulfi', 0.25]], count: Math.round(14 * between(0.75, 1.25)) };
    } else if (run.lane === 'L2') {
      const pool = ctx.users.filter((u) => u.point !== 'tamira');
      const ks: [string, number][] = rural ? [['amutha', 1]] : [['bowls', 0.45], ['wraps', 0.35], ['kulfi', 0.2]];
      const dom = Number(run.serviceDate.slice(8, 10));
      plan = { pool, point: (u) => u.point, kitchens: ks, count: Math.round((rural ? 14 : 34) * menuFactor * (dom >= 25 ? 0.85 : 1) * between(0.8, 1.2)) };
    } else {
      plan = { pool: ctx.users.filter((u) => u.type === 'student' && !u.female), point: () => 'kumaran', kitchens: [['biryani', 1]], count: int(4, 9) };
    }
    const kitchenFor = () => { let r = rand(); for (const [k, w] of plan.kitchens) { if ((r -= w) <= 0) return k; } return plan.kitchens[0][0]; };
    const buyers = sample(plan.pool, Math.min(plan.pool.length, plan.count));
    const span = (+run.lockAt - +run.opensAt) / 60000;

    sim.at(run.opensAt, steps);

    // Group links on night runs: a host and 2-6 friends from the same desk.
    const used = new Set<string>();
    if (run.lane === 'L2' && !run.womenOnly && !name.startsWith('Exam')) {
      const groups = int(1, rural ? 1 : 3);
      for (let g = 0; g < groups; g++) {
        const deskKey = rural ? 'gate' : pick(['cauvery', 'vaigai']);
        const members = sample(ctx.users.filter((u) => u.point === deskKey && !used.has(u.id)), int(3, 7));
        if (members.length < 2) continue;
        members.forEach((m) => used.add(m.id));
        const kitchenKey = rural ? 'amutha' : pick(['bowls', 'wraps']);
        const hostFirst = chance(0.5);
        const createAt = addMin(run.opensAt, between(5, span * 0.4));
        sim.at(createAt, async () => {
          const link: any = await attempt('share_link', () => share.create(members[0].id, { runId: run.id, kitchenId: ctx.kitchens.get(kitchenKey)!.id, handoverPointId: ctx.points.get(deskKey)!.id }));
          if (!link) return;
          const order = hostFirst ? members : [...members.slice(1), members[0]];
          order.forEach((m, i) => sim.at(addMin(clock.now(), 2 + i * between(3, 9)), () => placeOrder(ctx, run, m, deskKey, kitchenKey, link.code)));
        });
      }
    }
    for (const u of buyers) {
      if (used.has(u.id)) continue;
      const at = addMin(run.opensAt, between(1, Math.max(2, span - 3)));
      sim.at(at, () => placeOrder(ctx, run, u, plan.point(u), kitchenFor()));
    }

    // Lock at T-75, then pack, ride, desk, ready, collect.
    sim.at(run.lockAt, async () => {
      await steps();
      const bks = await db.select({ bk: s.batchKitchens, pointId: s.deliveryBatches.handoverPointId }).from(s.batchKitchens)
        .innerJoin(s.deliveryBatches, eq(s.deliveryBatches.id, s.batchKitchens.batchId))
        .where(and(eq(s.deliveryBatches.runId, run.id), eq(s.batchKitchens.status, 'sheet_sent')));
      for (const { bk, pointId } of bks) {
        const kitchen = [...ctx.kitchens.values()].find((k) => k.id === bk.kitchenId)!;
        if (run.lane === 'L1') {
          sim.at(addMin(run.readyAt, -between(4, 12)), async () => { await attempt('pack', async () => fulfilment.pack(await kitchenActor(kitchen.id), bk.id, {})); });
          continue;
        }
        if (run.lane === 'L3') {
          const guests = await db.select().from(s.orders).where(and(eq(s.orders.batchKitchenId, bk.id), eq(s.orders.status, 'locked')));
          for (const o of guests) {
            if (chance(0.08)) continue; // never turns up
            sim.at(addMin(run.readyAt, between(0, 100)), async () => {
              const r: any = await attempt('leaving_now', () => orders.leavingNow(o.userId, o.id, chance(0.5) ? 'walk' : 'bike'));
              if (!r) return;
              sim.at(addMin(r.expectedArrivalAt, -between(2, 6)), async () => { await attempt('pack', async () => fulfilment.pack(await kitchenActor(kitchen.id), bk.id, { bagCodes: [o.bagCode] })); });
              sim.at(addMin(r.expectedArrivalAt, between(0, 4)), async () => { await steps(); await attempt('collect', () => fulfilment.collect(o.userId, o.bagCode)); });
            });
          }
          continue;
        }
        // L2: most kitchens pack on time; about 1 in 8 runs late (past T-15 triggers the late notice).
        const late = chance(0.12);
        const packAt = late ? addMin(run.packBy, between(11, 22)) : addMin(run.packBy, -between(0, 15));
        sim.at(packAt, async () => {
          const pkgs = await db.select({ t: s.packages.temperature }).from(s.packages).where(eq(s.packages.batchKitchenId, bk.id));
          const hotN = pkgs.filter((p) => p.t === 'hot').length; const coldN = pkgs.length - hotN;
          const hot = hotN ? await freeContainers(ctx.id, 'hot_crate', Math.ceil(hotN / 12)) : [];
          const cold = coldN ? await freeContainers(ctx.id, 'cold_box', Math.ceil(coldN / 10)) : [];
          const packed = await attempt('pack', async () => fulfilment.pack(await kitchenActor(kitchen.id), bk.id, { hotContainerCodes: hot, coldContainerCodes: cold }));
          if (!packed) return;
          const vas = await db.select().from(s.vehicleAssignments).where(eq(s.vehicleAssignments.batchKitchenId, bk.id));
          for (const va of vas) {
            const pickAt = addMin(clock.now(), between(1, 4));
            sim.at(pickAt, async () => {
              const rider = va.riderUserId ? await principal(va.riderUserId) : ops;
              if (!(await attempt('pickup', () => fulfilment.pickup(rider, va.id)))) return;
              const arriveAt = addMin(clock.now(), kitchen.rideMinutes + between(0, late ? 3 : 5));
              sim.at(arriveAt, async () => {
                const loads = await db.select({ code: s.containers.code, temperature: s.containerLoads.temperature }).from(s.containerLoads)
                  .innerJoin(s.containers, eq(s.containers.id, s.containerLoads.containerId)).where(eq(s.containerLoads.vehicleAssignmentId, va.id));
                const probes = loads.map((l) => ({
                  containerCode: l.code,
                  temperatureC: Math.round((l.temperature === 'hot' ? (chance(0.06) ? between(54, 59.5) : between(61, 71)) : (chance(0.05) ? between(6, 8.5) : between(1.5, 4.8))) * 10) / 10,
                }));
                const [batch] = await db.select().from(s.deliveryBatches).where(eq(s.deliveryBatches.id, bk.batchId));
                await attempt('desk_arrival', async () => fulfilment.deskArrival(await deskActor(batch.handoverPointId), batch.id, { vehicleAssignmentId: va.id, probes }));
                sim.at(addMin(clock.now(), between(1.5, 3)), async () => { await attempt('leave_desk', () => fulfilment.leaveDesk(rider, va.id)); });
              });
            });
          }
        });
      }
    });
    if (run.lane === 'L2') sim.at(addMin(run.packBy, 10.5), steps);

    // At T: "Ready" for what is already at the point, then people come to collect.
    const collectWave = async () => {
      await steps();
      const waiting = await db.select().from(s.orders).where(and(eq(s.orders.runId, run.id), eq(s.orders.status, 'at_handover')));
      for (const o of waiting) {
        if (scheduledCollect.has(o.id)) continue;
        scheduledCollect.add(o.id);
        const roll = rand();
        const base = clock.now() > run.readyAt ? clock.now() : run.readyAt;
        if (roll < 0.09) { bump('sim.no_show'); continue; }
        if (roll < 0.13) {
          // A friend collects with a one-time delegate code.
          sim.at(addMin(base, between(1, run.lane === 'L1' ? 4 : 12)), async () => {
            const code: any = await attempt('delegate_code', () => orders.issueDelegateCode(o.userId, o.id));
            const friend = pick(ctx.users.filter((u) => u.id !== o.userId));
            if (code) await attempt('collect_delegate', () => fulfilment.collect(friend.id, o.bagCode, code.delegateCode));
          });
          continue;
        }
        if (o.shareLinkId && roll < 0.5) {
          // One friend collects for the group: each other member gives them a delegate code.
          const groupBags = waiting.filter((w) => w.shareLinkId === o.shareLinkId && (w.id === o.id || !scheduledCollect.has(w.id)));
          groupBags.forEach((g) => scheduledCollect.add(g.id));
          const collector = pick(groupBags);
          sim.at(addMin(base, between(1, 9)), async () => {
            const bags: { bagCode: string; delegateCode?: string }[] = [];
            for (const g of groupBags) {
              if (g.userId === collector.userId) { bags.push({ bagCode: g.bagCode }); continue; }
              const code: any = await attempt('delegate_code', () => orders.issueDelegateCode(g.userId, g.id));
              if (code) bags.push({ bagCode: g.bagCode, delegateCode: code.delegateCode });
            }
            await attempt('collect_group', () => fulfilment.collectMany(collector.userId, bags));
          });
          continue;
        }
        const window = (+run.windowEndAt - +run.readyAt) / 60000;
        sim.at(addMin(base, between(0.3, window + (chance(0.15) ? 12 : 0))), async () => { await attempt('collect', () => fulfilment.collect(o.userId, o.bagCode)); });
      }
    };
    const scheduledCollect = new Set<string>();
    if (run.lane !== 'L3') {
      sim.at(addMin(run.readyAt, 0.1), collectWave);
      for (const m of [6, 14, 22]) sim.at(addMin(run.readyAt, m), collectWave); // late kitchens arrive after T
      sim.at(run.windowEndAt, steps);
    }
    sim.at(run.lastBiteAt, async () => {
      await steps();
      const listings = await db.select().from(s.lastBiteListings).innerJoin(s.orders, eq(s.orders.id, s.lastBiteListings.orderId))
        .where(and(eq(s.orders.runId, run.id), eq(s.lastBiteListings.status, 'listed')));
      for (const { last_bite_listings: l } of listings) {
        if (!chance(0.45)) continue;
        const buyer = pick(ctx.users);
        sim.at(addMin(clock.now(), between(2, 40)), async () => {
          const r: any = await attempt('last_bite_buy', () => payments.buyLastBite(buyer.id, l.id));
          if (!r) return;
          await attempt('last_bite_pay', () => payments.capture(r.payment.providerOrderId, { payerPhone: buyer.phone }));
          const order = await db.query.orders.findFirst({ where: eq(s.orders.id, l.orderId) });
          await attempt('last_bite_collect', () => fulfilment.collect(buyer.id, order!.bagCode));
        });
      }
    });
    sim.at(addMin(run.lastBiteAt, 61), steps);
  }

  // ---- Day by day ----
  for (let d = -days; d <= 0; d++) {
    const date = addDays(today, d);
    sim.at(istAt(date, '00:01'), async () => {
      await scheduler.materialiseRuns(0);
      const list = await db.select().from(s.runs).where(eq(s.runs.serviceDate, date));
      for (const run of list) await planRun(ctxs.find((c) => c.id === run.campusId)!, run);
    });
  }
  let lastLog = 0;
  for (let d = -days; d <= 0; d++) {
    const until = d === 0 ? realNow : istAt(addDays(today, d + 1), '00:00');
    await sim.runUntil(until);
    if (Date.now() - lastLog > 5000 || d === 0) { console.log(`  ... replayed ${addDays(today, d)}`); lastLog = Date.now(); }
  }

  // Back to real time: create the next two days of runs and open anything due.
  clock.set(realNow);
  await scheduler.materialiseRuns(2);
  await steps();

  const counts = await db.execute(sql`
    select (select count(*) from users)::int as users, (select count(*) from runs)::int as runs,
           (select count(*) from orders)::int as orders, (select count(*) from orders where status = 'collected')::int as collected,
           (select count(*) from orders where status = 'last_bite')::int as last_bite, (select count(*) from payments where status in ('captured','refunded'))::int as payments,
           (select count(*) from scan_events)::int as ledger_scans, (select count(*) from credit_entries where amount_paise > 0)::int as credits,
           (select count(*) from refunds)::int as refunds, (select count(*) from share_links)::int as group_links,
           (select count(*) from notifications)::int as notifications`);
  console.log('\nSeeded:', counts.rows[0]);
  console.log('\nSimulation outcomes (rejections are business rules doing their job):');
  for (const [k, v] of Object.entries(stats).sort()) console.log(`  ${k.padEnd(48)} ${v}`);
  console.log(`\nDone in ${Math.round((Date.now() - t0) / 1000)}s.`);
  console.log('\nLog in with any seeded phone; the development OTP is 123456.');
  console.log('  Ops admin: 9000099999   Chennai campus lead: 9000110001   Dean: 9000110002');
  console.log('  Students: 9000010001 onwards (Chennai), 9000020001 onwards (Pudukkottai)');
  await pool.end();
}

main().catch((e) => { console.error(e); process.exit(1); });
