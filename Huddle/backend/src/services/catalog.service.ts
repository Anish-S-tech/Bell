import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gt, gte, inArray, isNull, lte, ne, notInArray, or, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import {
  campuses, campusBlocks, handoverPoints, kitchens, laneSwitches, menuItems, orderItems, orders, pricingRules,
  runMenuItems, runs, campusCalendar,
} from '../db/schema';
import { CLOCK, Clock, DB } from '../common/tokens';
import { notFound } from '../common/errors';
import { DEFAULT_RULES, FeeRule } from '../domain/pricing';
import { addMin, istAt, istDate, openAt } from '../domain/time';
import { planVehicles, rideTemperatureOk } from '../domain/vehicles';

type Lane = 'L1' | 'L2' | 'L3';

/** Statuses that hold a place on a run. */
export const LIVE_ORDER = ['pending_payment', 'open', 'locked', 'packed', 'in_transit', 'at_handover', 'collected', 'last_bite'] as const;

/** Which handover point types serve each lane. */
export const LANE_POINT_TYPES: Record<Lane, string[]> = {
  L1: ['N1_canteen_shelf', 'N4_inside_outlet'],
  L2: ['N2_drop_desk'],
  L3: ['N3_restaurant_counter'],
};

@Injectable()
export class CatalogService {
  constructor(@Inject(DB) private db: Db, @Inject(CLOCK) private clock: Clock) {}

  /**
   * Colleges that have joined Bell, and how a student proves they belong: college email
   * (the domains are shown as a hint), the college code, or nothing yet (open).
   */
  async listCampuses() {
    const rows = await this.db.select({ id: campuses.id, code: campuses.code, name: campuses.name, city: campuses.city, emailDomains: campuses.emailDomains, joinCode: campuses.joinCode })
      .from(campuses).where(eq(campuses.active, true)).orderBy(campuses.name);
    return rows.map(({ joinCode, ...c }) => ({ ...c, joinWith: c.emailDomains.length ? 'email' as const : joinCode ? 'code' as const : 'open' as const }));
  }

  /** What a user sees after choosing a college: lanes, pickup points and kitchens. */
  async campusProfile(campusId: string) {
    const campus = await this.db.query.campuses.findFirst({ where: eq(campuses.id, campusId) });
    if (!campus) throw notFound('Campus');
    const [lanes, blocks, points, ks, calendar] = await Promise.all([
      this.db.select().from(laneSwitches).where(eq(laneSwitches.campusId, campusId)),
      this.db.select().from(campusBlocks).where(eq(campusBlocks.campusId, campusId)),
      this.db.select().from(handoverPoints).where(and(eq(handoverPoints.campusId, campusId), eq(handoverPoints.active, true))).orderBy(handoverPoints.name),
      this.db.select({ id: kitchens.id, name: kitchens.name, type: kitchens.type, opensAt: kitchens.opensAt, closesAt: kitchens.closesAt })
        .from(kitchens).where(and(eq(kitchens.campusId, campusId), eq(kitchens.active, true), eq(kitchens.whitelisted, true))),
      this.db.select().from(campusCalendar).where(and(eq(campusCalendar.campusId, campusId), gte(campusCalendar.endDate, istDate(this.clock.now())))),
    ]);
    const blockName = new Map(blocks.map((b) => [b.id, b.name]));
    const curfew = new Map(blocks.map((b) => [b.id, b.curfew?.slice(0, 5) ?? null]));
    return {
      id: campus.id, code: campus.code, name: campus.name, city: campus.city, mode: campus.mode, language: campus.language,
      requireStudentRewards: campus.requireStudentRewards,
      lanes: (['L1', 'L2', 'L3'] as Lane[]).map((l) => ({ lane: l, enabled: lanes.find((x) => x.lane === l)?.enabled ?? false })),
      pickupPoints: points.map((p) => ({
        id: p.id, name: p.name, type: p.type, lane: p.lane, block: p.blockId ? blockName.get(p.blockId) : null,
        hasFreezer: p.hasFreezer, womenOnly: p.womenOnly, gateClosesAt: p.blockId ? curfew.get(p.blockId) ?? null : null,
      })),
      kitchens: ks,
      upcoming: calendar.map((c) => ({ kind: c.kind, label: c.label, startDate: c.startDate, endDate: c.endDate })),
    };
  }

  async laneEnabled(tx: Tx, campusId: string, lane: Lane): Promise<boolean> {
    const [row] = await tx.select().from(laneSwitches).where(and(eq(laneSwitches.campusId, campusId), eq(laneSwitches.lane, lane)));
    return row?.enabled ?? false; // Principle 14: unknown permission equals off.
  }

  async isExamDay(tx: Tx, campusId: string, date: string): Promise<boolean> {
    const [row] = await tx.select({ id: campusCalendar.id }).from(campusCalendar)
      .where(and(eq(campusCalendar.campusId, campusId), eq(campusCalendar.kind, 'exam'), lte(campusCalendar.startDate, date), gte(campusCalendar.endDate, date)))
      .limit(1);
    return !!row;
  }

  async placesTaken(tx: Tx, runId: string): Promise<number> {
    const [r] = await tx.select({ n: sql<number>`count(*)::int` }).from(orders)
      .where(and(eq(orders.runId, runId), inArray(orders.status, [...LIVE_ORDER])));
    return r.n;
  }

  /** Runs a user can order on now, with places left. */
  async listRuns(campusId: string, opts: { date?: string; lane?: Lane }) {
    const now = this.clock.now();
    // A group's own bike is theirs: it is never offered to anyone else.
    const conds = [eq(runs.campusId, campusId), ne(runs.kind, 'group')];
    if (opts.lane) conds.push(eq(runs.lane, opts.lane));
    if (opts.date) conds.push(eq(runs.serviceDate, opts.date));
    else conds.push(gt(runs.windowEndAt, now));
    const list = await this.db.select().from(runs).where(and(...conds)).orderBy(asc(runs.readyAt)).limit(50);
    const taken = list.length
      ? await this.db.select({ runId: orders.runId, n: sql<number>`count(*)::int` }).from(orders)
        .where(and(inArray(orders.runId, list.map((r) => r.id)), inArray(orders.status, [...LIVE_ORDER]))).groupBy(orders.runId)
      : [];
    const takenBy = new Map(taken.map((t) => [t.runId, t.n]));
    return list.map((r) => this.runView(r, takenBy.get(r.id) ?? 0, now));
  }

  runView(r: typeof runs.$inferSelect, taken: number, now: Date) {
    return {
      id: r.id, name: r.name, kind: r.kind, lane: r.lane, serviceDate: r.serviceDate, status: r.status,
      opensAt: r.opensAt, orderBy: r.lockAt, readyAt: r.readyAt, windowEndAt: r.windowEndAt, womenOnly: r.womenOnly,
      placesLeft: Math.max(0, r.capacity - taken), canOrder: r.status === 'open' && now < r.lockAt && taken < r.capacity,
    };
  }

  /**
   * Why a dish on a run's menu cannot be ordered, or null. Sold-out and closed-kitchen dishes
   * stay on the menu, greyed out, so students know what to expect next time.
   */
  unavailableReason(i: { soldOut: boolean; opensAt: string | null; closesAt: string | null; kitchenType: string }, run: typeof runs.$inferSelect): 'sold_out' | 'kitchen_closed' | null {
    if (i.soldOut) return 'sold_out';
    // The kitchen must be open when it packs the food (T-25); Instamart is always open.
    if (i.kitchenType !== 'instamart' && !openAt(i.opensAt, i.closesAt, run.packBy)) return 'kitchen_closed';
    return null;
  }

  /**
   * The day's batches on this run's lane, for choosing a time: fixed ones, ones added for tonight's
   * menu, and extra ones opened because another filled. Counts only, never names.
   * With `all`, also the ones whose orders have closed: the college's view of the whole day.
   */
  async batches(runId: string, all = false) {
    const now = this.clock.now();
    const run = await this.db.query.runs.findFirst({ where: eq(runs.id, runId) });
    if (!run) throw notFound('Run');
    const list = await this.db.select().from(runs).where(and(eq(runs.campusId, run.campusId), eq(runs.lane, run.lane), eq(runs.serviceDate, run.serviceDate), eq(runs.womenOnly, run.womenOnly),
      all ? ne(runs.status, 'cancelled') : and(inArray(runs.status, ['scheduled', 'open']), gt(runs.lockAt, now)), or(ne(runs.kind, 'group'), eq(runs.id, run.id)))).orderBy(asc(runs.readyAt));
    if (!list.length) return [];
    const bags = await this.db.select({ runId: orders.runId, bk: orders.batchKitchenId, n: sql<number>`count(*)::int` }).from(orders)
      .where(and(inArray(orders.runId, list.map((r) => r.id)), inArray(orders.status, [...LIVE_ORDER]))).groupBy(orders.runId, orders.batchKitchenId);
    return list.map((r) => {
      const mine = bags.filter((b) => b.runId === r.id), ordered = mine.reduce((a, b) => a + b.n, 0);
      return { id: r.id, name: r.name, kind: r.kind, readyAt: r.readyAt, orderBy: r.lockAt, ordered, capacity: r.capacity, full: ordered >= r.capacity, bikes: r.lane === 'L2' ? mine.reduce((a, b) => a + planVehicles(b.n).length, 0) : 0 };
    });
  }

  /** Run detail with its Run Menu. */
  async runDetail(runId: string) {
    const run = await this.db.query.runs.findFirst({ where: eq(runs.id, runId) });
    if (!run) throw notFound('Run');
    const rows = await this.db.select({
      id: menuItems.id, name: menuItems.name, category: menuItems.category, pricePaise: menuItems.pricePaise, mrpPaise: menuItems.mrpPaise,
      temperature: menuItems.temperature, isLight: menuItems.isLight, featured: runMenuItems.featured,
      kitchenId: kitchens.id, kitchenName: kitchens.name, kitchenType: kitchens.type,
      soldOut: runMenuItems.soldOut, opensAt: kitchens.opensAt, closesAt: kitchens.closesAt,
    }).from(runMenuItems)
      .innerJoin(menuItems, eq(menuItems.id, runMenuItems.menuItemId))
      .innerJoin(kitchens, eq(kitchens.id, menuItems.kitchenId))
      .where(and(eq(runMenuItems.runId, runId), eq(runMenuItems.available, true), eq(menuItems.active, true),
        eq(menuItems.whitelisted, true), eq(kitchens.whitelisted, true), eq(kitchens.active, true)))
      .orderBy(desc(runMenuItems.featured), asc(menuItems.pricePaise));
    // Night runs ride a Swiggy bag: nothing that needs a cold chain (Instamart's chilled drinks excepted).
    const items = rows.filter((i) => rideTemperatureOk(run.lane, i.temperature, i.kitchenType)).map(({ soldOut, opensAt, closesAt, ...i }) => ({
      ...i, unavailable: this.unavailableReason({ soldOut, opensAt, closesAt, kitchenType: i.kitchenType }, run),
      kitchenHours: opensAt && closesAt ? { opensAt: opensAt.slice(0, 5), closesAt: closesAt.slice(0, 5) } : null,
    }));
    const points = await this.db.select({ id: handoverPoints.id, name: handoverPoints.name, type: handoverPoints.type, hasFreezer: handoverPoints.hasFreezer, womenOnly: handoverPoints.womenOnly, kitchenId: handoverPoints.kitchenId })
      .from(handoverPoints)
      .where(and(eq(handoverPoints.campusId, run.campusId), eq(handoverPoints.active, true), inArray(handoverPoints.type, LANE_POINT_TYPES[run.lane] as any)));
    const taken = await this.placesTaken(this.db, runId);
    // Who cooks, and where: inside the college (which block), or outside (how far from the hostels).
    const at = await this.db.select({ id: kitchens.id, name: kitchens.name, type: kitchens.type, lat: kitchens.lat, lng: kitchens.lng, block: campusBlocks.name }).from(kitchens)
      .leftJoin(handoverPoints, and(eq(handoverPoints.kitchenId, kitchens.id), eq(handoverPoints.active, true))).leftJoin(campusBlocks, eq(campusBlocks.id, handoverPoints.blockId))
      .where(inArray(kitchens.id, [...new Set(items.map((i) => i.kitchenId)), '00000000-0000-0000-0000-000000000000']));
    const [home] = await this.db.select({ lat: handoverPoints.lat, lng: handoverPoints.lng }).from(handoverPoints)
      .where(and(eq(handoverPoints.campusId, run.campusId), eq(handoverPoints.lane, 'L2'), eq(handoverPoints.active, true))).orderBy(asc(handoverPoints.name)).limit(1);
    const places = [...new Map(at.map((k) => [k.id, k])).values()].map((k) => {
      const inside = ['canteen', 'inside_outlet'].includes(k.type);
      const km = !inside && k.lat && k.lng && home?.lat && home.lng ? Math.hypot((+k.lat - +home.lat) * 111, (+k.lng - +home.lng) * 108) : null;
      return { id: k.id, name: k.name, type: k.type, inside, block: inside ? k.block : null, km: km === null ? null : +km.toFixed(1) };
    });
    return {
      ...this.runView(run, taken, this.clock.now()),
      slots: await this.slots(this.db, run),
      menu: items,
      places,
      pickupPoints: points.filter((p) => !run.womenOnly || p.womenOnly),
    };
  }

  /**
   * L1 pickup slots (SYS-056): [T, window end) in steps of slotMinutes, each capped at slotCap.
   * Null when the run has no slots.
   */
  async slots(tx: Tx, run: typeof runs.$inferSelect) {
    if (!run.slotMinutes || !run.slotCap) return null;
    const taken = await tx.select({ at: orders.slotAt, n: sql<number>`count(*)::int` }).from(orders)
      .where(and(eq(orders.runId, run.id), inArray(orders.status, [...LIVE_ORDER]))).groupBy(orders.slotAt);
    const list: { at: Date; endsAt: Date; cap: number; left: number }[] = [];
    for (let at = run.readyAt; at < run.windowEndAt; at = addMin(at, run.slotMinutes)) {
      const n = taken.find((t) => t.at && +t.at === +at)?.n ?? 0;
      list.push({ at, endsAt: addMin(at, run.slotMinutes), cap: run.slotCap, left: Math.max(0, run.slotCap - n) });
    }
    return list;
  }

  /**
   * Time-snap (SS-2): put a chosen time on the nearest run with space; if that one is full,
   * the next later run with space. The alternative is normal Swiggy, now.
   */
  async snap(campusId: string, lane: Lane, preferred: Date, tx: Tx = this.db) {
    const now = this.clock.now();
    const candidates = await tx.select().from(runs)
      .where(and(eq(runs.campusId, campusId), eq(runs.lane, lane), ne(runs.kind, 'group'), inArray(runs.status, ['scheduled', 'open']), gt(runs.lockAt, now)))
      .orderBy(asc(runs.readyAt)).limit(20);
    const withSpace: { run: typeof runs.$inferSelect; taken: number }[] = [];
    for (const run of candidates) {
      const taken = await this.placesTaken(tx, run.id);
      withSpace.push({ run, taken });
    }
    const nearest = [...withSpace].sort((a, b) => Math.abs(+a.run.readyAt - +preferred) - Math.abs(+b.run.readyAt - +preferred))[0];
    let chosen = nearest && nearest.taken < nearest.run.capacity ? nearest : undefined;
    if (!chosen && nearest) chosen = withSpace.find((x) => x.run.readyAt > nearest.run.readyAt && x.taken < x.run.capacity);
    return {
      run: chosen ? this.runView(chosen.run, chosen.taken, now) : null,
      alternative: 'Order on normal Swiggy now',
      snappedFrom: preferred,
    };
  }

  /** Fee rule for a campus and lane on a date: campus override first, then the default. */
  async feeRule(tx: Tx, campusId: string, lane: Lane, date: string): Promise<FeeRule> {
    const rows = await tx.select().from(pricingRules)
      .where(and(eq(pricingRules.lane, lane), or(eq(pricingRules.campusId, campusId), isNull(pricingRules.campusId)),
        lte(pricingRules.effectiveFrom, date), or(isNull(pricingRules.effectiveTo), gte(pricingRules.effectiveTo, date))));
    const best = rows.find((r) => r.campusId === campusId) ?? rows.find((r) => r.campusId === null);
    if (!best) return DEFAULT_RULES[lane];
    return {
      lane, percentBp: best.percentBp, minFeePaise: best.minFeePaise, maxFeePaise: best.maxFeePaise,
      hostFreeMinMembers: best.hostFreeMinMembers, smallItemPricePaise: best.smallItemPricePaise,
      smallItemMinBasketPaise: best.smallItemMinBasketPaise, onDemandFeePaise: best.onDemandFeePaise,
    };
  }

  /**
   * Activity at a pickup point for a run: counts and the top dish, never names (SYS-072).
   */
  async pointActivity(runId: string, handoverPointId: string) {
    const rows = await this.db.select({ name: orderItems.nameSnapshot, qty: sql<number>`sum(${orderItems.quantity})::int`, n: sql<number>`count(distinct ${orders.id})::int` })
      .from(orders).innerJoin(orderItems, eq(orderItems.orderId, orders.id))
      .innerJoin(runs, eq(runs.id, orders.runId))
      .where(and(eq(orders.runId, runId), notInArray(orders.status, ['pending_payment', 'expired', 'refunded']),
        sql`${orders.batchId} in (select id from delivery_batches where run_id = ${runId} and handover_point_id = ${handoverPointId})`))
      .groupBy(orderItems.nameSnapshot).orderBy(desc(sql`sum(${orderItems.quantity})`));
    const [count] = await this.db.select({ n: sql<number>`count(*)::int` }).from(orders)
      .where(and(eq(orders.runId, runId), notInArray(orders.status, ['pending_payment', 'expired', 'refunded']),
        sql`${orders.batchId} in (select id from delivery_batches where run_id = ${runId} and handover_point_id = ${handoverPointId})`));
    return { ordersAtYourPoint: count.n, topDish: rows[0]?.name ?? null };
  }

  /** Is the campus canteen open at this instant? Used for SYS-061 (outside food never competes). */
  async canteenCategoriesOpenAt(tx: Tx, campusId: string, at: Date): Promise<Set<string>> {
    const canteens = await tx.select().from(kitchens).where(and(eq(kitchens.campusId, campusId), eq(kitchens.type, 'canteen'), eq(kitchens.active, true)));
    const cats = new Set<string>();
    const date = istDate(at);
    for (const c of canteens) {
      if (!c.opensAt || !c.closesAt) continue;
      if (at >= istAt(date, c.opensAt) && at < istAt(date, c.closesAt)) {
        const items = await tx.selectDistinct({ category: menuItems.category }).from(menuItems).where(and(eq(menuItems.kitchenId, c.id), eq(menuItems.active, true)));
        items.forEach((i) => cats.add(i.category));
      }
    }
    return cats;
  }
}
