import { Body, Controller, ForbiddenException, Get, Inject, Param, Post } from '@nestjs/common';
import { and, asc, desc, eq, gt, inArray, notInArray, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Auth, Me, type Principal } from '../common/auth';
import { isDevelopment } from '../common/env';
import { conflict, notFound } from '../common/errors';
import { CLOCK, Clock, DB } from '../common/tokens';
import type { Db } from '../db/client';
import { zUuid, parse } from '../common/validate';
import { plateMode } from '../domain/plate';
import { messMenuBetween } from '../services/mess-menu';
import { batchKitchens, campuses, deliveryBatches, handoverPoints, kitchens, menuItems, notifications, orders, packages, runMenuItems, runs, runSchedules, shareLinks, staffRoles, users, vehicleAssignments } from '../db/schema';
import { DispatchService } from '../integration/dispatch.service';
import { CatalogService } from '../services/catalog.service';
import { FulfilmentService } from '../services/fulfilment.service';
import { OrdersService } from '../services/orders.service';
import { PaymentsService } from '../services/payments.service';
import { addDays, addMin, isoWeekday, istDate } from '../domain/time';
import { EXTRA_AT, SchedulerService } from '../services/scheduler.service';
import { NotifyService } from '../services/notify.service';
import { McpOAuthProvider } from '../mcp/oauth';

/**
 * Development only: walks one of the signed-in student's paid orders through the rest of a run
 * without waiting for the clock, for demos and judging. Every step runs the real code path:
 * the scheduler's lock, the kitchen's pack, Swiggy's signed dispatch events (assigned, picked
 * up, delivered with photo) and the Ready push. Collecting stays with the student (scan the QR).
 */
const PARTNER = 'Murugan';
const addDays7 = () => new Date(Date.now() - 7 * 86_400_000);
type Step = { done: string; next: string | null };

@Controller('integration/v1/dev/demo')
@Auth()
export class DemoController {
  constructor(
    @Inject(DB) private db: Db, @Inject(CLOCK) private clock: Clock, private scheduler: SchedulerService,
    private fulfilment: FulfilmentService, private dispatch: DispatchService, private oauth: McpOAuthProvider,
    private catalog: CatalogService, private ordersSvc: OrdersService, private payments: PaymentsService, private notify: NotifyService,
  ) {}

  /** A short-lived MCP token for the signed-in student, so the preview can show Bell's MCP server answering. */
  @Post('mcp-token')
  async mcpToken(@Me() p: Principal) {
    this.guard();
    return { token: await this.oauth.mintAccessToken(p.id, 'bell-demo', 900), endpoint: '/mcp' };
  }

  /**
   * A run the student can order from right now, on any of the three lanes. A prototype should
   * never say "come back later": if none is open, the next scheduled one opens now through the
   * scheduler's own path. The timetable is the schedule's own, not the moment the demo opened it.
   */
  @Post('open-run')
  async openRun(@Me() p: Principal, @Body() body: unknown) {
    this.guard();
    const { lane, runId, fresh, weekday } = parse(z.object({ lane: z.enum(['L1', 'L2', 'L3']).default('L2'), runId: z.string().uuid().optional(), fresh: z.boolean().optional(), weekday: z.number().int().min(1).max(7).optional() }), body ?? {});
    const [u] = await this.db.select({ campusId: users.campusId }).from(users).where(eq(users.id, p.id));
    if (!u?.campusId) throw notFound('Campus');
    // Switched off by the college: opening it would cancel the run, so leave it alone.
    if (!(await this.catalog.laneEnabled(this.db, u.campusId, lane))) return { lane, enabled: false, runId: null, opened: false, timetable: null, trigger: null, plate: null };
    // The run asked for, if it can still be ordered from; else the next one.
    // A weekday asked for (the mess menu changes by day): schedule the week ahead and use that day's run.
    let found = weekday ? await this.findRun(u.campusId, lane, undefined, weekday) : (runId ? await this.findRun(u.campusId, lane, runId) : null) ?? (await this.findRun(u.campusId, lane));
    // Later weeks: for that weekday, or for a prototype that has already played through this one.
    for (let from = 0; !found && from < 26 * 7; from += 7) { await this.scheduler.materialiseRuns(from + 7, from); found = await this.findRun(u.campusId, lane, undefined, weekday); }
    if (!found) throw conflict('no_run', 'No run is scheduled on this lane. Reseed the demo data.');
    const { run, openOffset } = found;
    // "Start over": dishes the last viewer marked sold out are back on the menu.
    if (fresh) await this.db.update(runMenuItems).set({ soldOut: false }).where(eq(runMenuItems.runId, run.id));
    const opened = run.status === 'scheduled';
    if (opened) {
      await this.db.update(runs).set({ opensAt: this.clock.now() }).where(eq(runs.id, run.id));
      await this.scheduler.openRuns();
    }
    const note = await this.db.query.notifications.findFirst({ where: and(eq(notifications.runId, run.id), eq(notifications.kind, 'run_open')) });
    // One message a day per student, so a second run opened on the same day has none sent: show what it would say.
    const said = note?.body ?? (await this.scheduler.composeTrigger(this.db, run))?.body ?? null;
    const plate = await this.scheduler.plate(this.db, run);
    return {
      lane, enabled: true, runId: run.id, opened, trigger: said,
      plate: plate && { mode: plate.mode, served: plate.served, menuFactor: plate.menuFactor, hidden: plate.hidden.map(({ name, why }) => ({ name, why })), weekday: isoWeekday(run.serviceDate) },
      timetable: { opens: openOffset === null ? addMin(run.lockAt, -20) : addMin(run.readyAt, -openOffset), lock: run.lockAt, sealed: run.packBy, desk: addMin(run.readyAt, -10), ready: run.readyAt, end: run.windowEndAt, lastBite: run.lastBiteAt },
    };
  }

  /** The college's dinners for the next seven days and what each does to the run: for the person showing the prototype, never for students. */
  @Get('mess-week')
  async messWeek(@Me() p: Principal) {
    this.guard();
    const [u] = await this.db.select({ campusId: users.campusId, vending: campuses.vendingItems }).from(users).innerJoin(campuses, eq(campuses.id, users.campusId)).where(eq(users.id, p.id));
    const today = istDate(this.clock.now());
    const days = (await messMenuBetween(this.db, u.campusId!, today, addDays(today, 6))).filter((d) => d.meal === 'dinner');
    return { vending: u.vending, days: days.map((d) => ({ weekday: isoWeekday(d.menuDate), dishes: d.dishes, menuFactor: d.menuFactor, mode: plateMode(d.menuFactor) })).sort((a, b) => a.weekday - b.weekday) };
  }

  /**
   * The next run that can be ordered from, whatever the hour or the day it is shown on. Unless one was
   * asked for, it is the lane's ordinary one, with room: the canteen's break, and a night with dinners on it.
   */
  private async findRun(campusId: string, lane: 'L1' | 'L2' | 'L3', runId?: string, weekday?: number) {
    const rows = await this.db.select({ run: runs, openOffset: runSchedules.openOffsetMin }).from(runs).leftJoin(runSchedules, eq(runSchedules.id, runs.scheduleId))
      // One asked for by name can be any batch. Otherwise: the night's main one, on a night whose batches can all still be ordered from.
      .where(and(eq(runs.campusId, campusId), eq(runs.lane, lane), eq(runs.womenOnly, false), runId ? undefined : and(eq(runSchedules.examOnly, false), eq(runs.kind, 'fixed')), gt(runs.lockAt, this.clock.now()), inArray(runs.status, ['open', 'scheduled']), runId ? eq(runs.id, runId) : undefined, weekday ? sql`extract(isodow from ${runs.serviceDate}) = ${weekday}` : undefined,
        runId ? undefined : sql`(select count(*) from ${orders} o where o.run_id = ${runs.id}) <= ${runs.capacity} - 10`,
        runId || lane !== 'L1' ? undefined : sql`exists (select 1 from ${runMenuItems} r join ${menuItems} m on m.id = r.menu_item_id join ${kitchens} k on k.id = m.kitchen_id where r.run_id = ${runs.id} and k.type = 'canteen')`,
        runId || lane !== 'L2' ? undefined : sql`not exists (select 1 from runs e where e.campus_id = ${runs.campusId} and e.service_date = ${runs.serviceDate} and e.lane = 'L2' and not e.women_only and e.kind in ('fixed', 'menu') and (e.lock_at <= now() or e.status not in ('open', 'scheduled')))`))
      .orderBy(asc(runs.serviceDate), lane === 'L2' ? desc(runs.readyAt) : asc(runs.lockAt)).limit(runId || weekday || lane !== 'L2' ? 1 : 16);
    if (runId || weekday || lane !== 'L2') return rows[0] ?? null;
    for (const r of rows) if ((await this.scheduler.plate(this.db, r.run))?.mode !== 'alongside') return r;
    return null;
  }

  /**
   * Other students join: seeded hostel-mates place and pay for real orders of their own, on a
   * friend's group link or just on the same run. One bike carries eight bags, so the demo stops there.
   */
  @Post('join')
  async join(@Me() p: Principal, @Body() body: unknown) {
    this.guard();
    const b = parse(z.object({ runId: zUuid, kitchenId: zUuid, code: z.string().max(12).optional(), count: z.number().int().min(1).max(8).default(1), fillTo: z.number().int().min(1).max(8).optional(), spendPaise: z.number().int().min(100).max(200_000).optional() }), body ?? {});
    const meRow = (await this.db.query.users.findFirst({ where: eq(users.id, p.id) }))!;
    const detail = await this.catalog.runDetail(b.runId);
    const link = b.code ? await this.db.query.shareLinks.findFirst({ where: eq(shareLinks.code, b.code.toUpperCase()) }) : undefined;
    if (b.code && link?.hostUserId !== p.id) throw notFound('Group link');
    const pointId = link?.handoverPointId ?? detail.pickupPoints.find((x) => x.id === meRow.defaultHandoverPointId)?.id
      ?? detail.pickupPoints.find((x) => x.kitchenId === b.kitchenId)?.id ?? detail.pickupPoints[0]?.id;
    const menu = detail.menu.filter((m) => m.kitchenId === b.kitchenId && !m.unavailable);
    // Nothing under ₹40 rides alone, so a small sweet is bought in twos.
    const enough = (paise: number) => Math.min(10, detail.lane === 'L2' ? Math.max(1, Math.ceil((b.spendPaise ?? 4000) / paise)) : 1);
    // Someone ordering for a party picks mains, not ten sweets.
    const picks = b.spendPaise ? [...menu].sort((x, y) => y.pricePaise - x.pricePaise).slice(0, 2) : menu;
    if (!menu.length || !pointId) throw conflict('nothing_to_order', 'This kitchen has nothing to order on this run');
    // "Fill to 8": only as many as the run still needs, so replays never overfill the bike.
    const [on] = await this.db.select({ n: sql<number>`count(*)::int` }).from(orders)
      .where(and(eq(orders.runId, b.runId), eq(orders.kitchenId, b.kitchenId), notInArray(orders.status, ['pending_payment', 'expired', 'refunded'])));
    const want = b.fillTo ? Math.max(0, b.fillTo - on.n) : b.count;
    if (!want) return { joined: [] };
    const mates = await this.db.select({ id: users.id, name: users.name, phone: users.phone }).from(users)
      .where(and(eq(users.campusId, meRow.campusId!), eq(users.defaultHandoverPointId, meRow.defaultHandoverPointId!), sql`${users.id} <> ${p.id}`,
        notInArray(users.id, this.db.select({ id: orders.userId }).from(orders).where(eq(orders.runId, b.runId)))))
      .orderBy(users.phone).limit(want);
    const joined: { name: string | null; dish: string }[] = [];
    for (const [i, m] of mates.entries()) {
      const dish = picks[(detail.placesLeft + i) % picks.length];
      const o = await this.ordersSvc.create(m.id, { runId: b.runId, handoverPointId: pointId, shareLinkCode: b.code, items: [{ menuItemId: dish.id, quantity: enough(dish.pricePaise) }] });
      await this.payments.capture(o.payment.providerOrderId, { payerPhone: m.phone ?? undefined });
      joined.push({ name: m.name, dish: dish.name });
    }
    return { joined };
  }

  /** A busy night, for real: hostel-mates order until this batch is 80% full, and the scheduler answers with another one. */
  @Post('rush')
  async rush(@Me() p: Principal, @Body() body: unknown) {
    this.guard();
    const { runId } = parse(z.object({ runId: zUuid }), body);
    const [u] = await this.db.select({ campusId: users.campusId }).from(users).where(eq(users.id, p.id));
    const run = await this.db.query.runs.findFirst({ where: eq(runs.id, runId) });
    if (!run || run.campusId !== u.campusId || run.lane !== 'L2') throw notFound('Batch');
    const detail = await this.catalog.runDetail(runId), shops = [...new Set(detail.menu.filter((m) => m.kitchenType !== 'instamart' && !m.unavailable).map((m) => m.kitchenId))];
    const want = Math.ceil(run.capacity * EXTRA_AT) - (await this.catalog.placesTaken(this.db, runId));
    const desks = detail.pickupPoints.filter((x) => !x.womenOnly).map((x) => x.id);
    const mates = want > 0 ? await this.db.select({ id: users.id, phone: users.phone, desk: users.defaultHandoverPointId }).from(users)
      .where(and(eq(users.campusId, run.campusId), inArray(users.defaultHandoverPointId, desks), sql`${users.id} <> ${p.id}`, notInArray(users.id, this.db.select({ id: orders.userId }).from(orders).where(eq(orders.runId, runId))))).orderBy(users.phone).limit(want) : [];
    for (const [i, m] of mates.entries()) {
      const menu = detail.menu.filter((x) => x.kitchenId === shops[i % shops.length] && !x.unavailable), dish = menu[i % menu.length];
      const o = await this.ordersSvc.create(m.id, { runId, handoverPointId: m.desk!, items: [{ menuItemId: dish.id, quantity: Math.max(1, Math.ceil(4000 / dish.pricePaise)) }] });
      await this.payments.capture(o.payment.providerOrderId, { payerPhone: m.phone ?? undefined });
    }
    return { joined: mates.length, extra: await this.scheduler.extraBatches() };
  }

  /** The partner's week and what is coming next, for their own screen between trips. */
  @Get('rider-week')
  async riderWeek(@Me() p: Principal) {
    this.guard();
    const [u] = await this.db.select({ campusId: users.campusId }).from(users).where(eq(users.id, p.id));
    const [w] = await this.db.select({ trips: sql<number>`count(*)::int`, bags: sql<number>`coalesce(sum(${vehicleAssignments.orderCount}), 0)::int`, minutes: sql<number>`coalesce(avg(extract(epoch from ${vehicleAssignments.arrivedAt} - ${vehicleAssignments.departedAt}) / 60), 0)::int` })
      .from(vehicleAssignments).innerJoin(users, eq(users.id, vehicleAssignments.riderUserId))
      .where(and(eq(users.campusId, u.campusId!), sql`${users.name} like ${`${PARTNER}%`}`, sql`${vehicleAssignments.arrivedAt} is not null`, gt(vehicleAssignments.bookedAt, addDays7())));
    return w;
  }

  /** Who holds the other phones in this order's run, to open their own screens (development sessions). */
  @Get('orders/:id/cast')
  async cast(@Me() p: Principal, @Param('id') id: string) {
    this.guard();
    const { order, run } = await this.load(p, id);
    const staff = await this.db.select({ role: staffRoles.role, kitchenId: staffRoles.kitchenId, phone: users.phone, name: users.name })
      .from(staffRoles).innerJoin(users, eq(users.id, staffRoles.userId)).where(eq(staffRoles.campusId, run.campusId));
    const cook = staff.find((s) => s.role === 'kitchen_staff' && s.kitchenId === order.kitchenId);
    return { kitchenId: order.kitchenId, kitchen: cook ? { phone: cook.phone, name: cook.name } : null, serviceDate: run.serviceDate, runName: run.name, bags: await this.bagsWith(order) };
  }

  /** Bags from the same kitchen in the same batch as this order. */
  private async bagsWith(order: { batchId: string | null; kitchenId: string }) {
    if (!order.batchId) return 1;
    const [r] = await this.db.select({ n: sql<number>`count(*)::int` }).from(orders)
      .where(and(eq(orders.batchId, order.batchId), eq(orders.kitchenId, order.kitchenId), notInArray(orders.status, ['pending_payment', 'expired', 'refunded'])));
    return r.n;
  }

  /** The packer at one kitchen, before any order exists (to open the kitchen's own screen). */
  @Get('kitchens/:id/phone')
  async kitchenPhone(@Param('id') id: string) {
    this.guard();
    const [s] = await this.db.select({ phone: users.phone }).from(staffRoles).innerJoin(users, eq(users.id, staffRoles.userId))
      .where(and(eq(staffRoles.role, 'kitchen_staff'), eq(staffRoles.kitchenId, parse(zUuid, id)))).limit(1);
    if (!s) throw notFound('Kitchen staff');
    return { phone: s.phone };
  }

  /** A friend turns up with the one-time code and collects the bag. */
  @Post('orders/:id/friend-collects')
  async friend(@Me() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    this.guard();
    const { code } = parse(z.object({ code: z.string().regex(/^\d{6}$/) }), body);
    const { order } = await this.load(p, id);
    const meRow = (await this.db.query.users.findFirst({ where: eq(users.id, p.id) }))!;
    const [mate] = await this.db.select({ id: users.id, name: users.name }).from(users)
      .where(and(eq(users.campusId, meRow.campusId!), eq(users.defaultHandoverPointId, meRow.defaultHandoverPointId!), sql`${users.id} <> ${p.id}`)).orderBy(users.phone).limit(1);
    await this.fulfilment.collect(mate.id, order.bagCode, code);
    return { name: mate.name };
  }

  /** The college's own screen: the campus lead, who holds the lane switches. */
  @Get('college')
  async college(@Me() p: Principal) {
    this.guard();
    const [u] = await this.db.select({ campusId: users.campusId }).from(users).where(eq(users.id, p.id));
    const [lead] = await this.db.select({ phone: users.phone, name: users.name }).from(staffRoles).innerJoin(users, eq(users.id, staffRoles.userId))
      .where(and(eq(staffRoles.campusId, u.campusId!), eq(staffRoles.role, 'campus_admin'))).limit(1);
    return { campusId: u.campusId, phone: lead.phone, name: lead.name };
  }

  /** The kitchen says it is running late: the scheduler's own late notice, with the credit. */
  @Post('orders/:id/late')
  async late(@Me() p: Principal, @Param('id') id: string) {
    this.guard();
    const { order, run } = await this.load(p, id);
    const bk = order.batchKitchenId ? await this.db.query.batchKitchens.findFirst({ where: eq(batchKitchens.id, order.batchKitchenId) }) : null;
    if (run.lane !== 'L2' || order.status !== 'locked' || bk?.status !== 'sheet_sent') throw conflict('not_cooking', 'Only a kitchen that is cooking a hostel run can report late');
    await this.scheduler.noticeLate(bk, run);
    return { done: 'Everyone in the batch was told and credited.' };
  }

  /** T+30: everyone else collects but one, the run closes, and that bag goes to Last-Bite. */
  @Post('orders/:id/close-run')
  async close(@Me() p: Principal, @Param('id') id: string) {
    this.guard();
    const { order, run } = await this.load(p, id);
    if (order.status !== 'collected') throw conflict('collect_first', 'Collect your own bag first');
    const rest = await this.db.select({ userId: orders.userId, bagCode: orders.bagCode }).from(orders)
      .where(and(eq(orders.batchId, order.batchId), eq(orders.status, 'at_handover'))).orderBy(asc(orders.createdAt));
    for (const o of rest.slice(0, -1)) await this.fulfilment.collect(o.userId, o.bagCode);
    await this.scheduler.closeRun(run);
    return { pickupPointId: (await this.db.query.deliveryBatches.findFirst({ where: eq(deliveryBatches.id, order.batchId) }))!.handoverPointId, lastBite: rest.length ? 1 : 0 };
  }

  private guard() { if (!isDevelopment()) throw new ForbiddenException({ code: 'forbidden', message: 'Development only' }); }

  private async load(p: Principal, id: string) {
    const order = await this.db.query.orders.findFirst({ where: eq(orders.id, parse(zUuid, id)) });
    if (!order || order.userId !== p.id) throw notFound('Order');
    const run = (await this.db.query.runs.findFirst({ where: eq(runs.id, order.runId) }))!;
    const ready = await this.db.select({ n: sql<number>`count(*)::int` }).from(notifications)
      .where(and(eq(notifications.orderId, order.id), eq(notifications.kind, 'ready')));
    return { order, run, readySent: ready[0].n > 0 };
  }

  private nextLabel(status: string, lane: string, readySent: boolean): string | null {
    switch (status) {
      case 'pending_payment': return 'Pay for the order first';
      case 'open': return 'Cut-off: lock the run and send the run sheet';
      case 'locked': return 'Kitchen packs and seals the bags';
      case 'packed': return lane === 'L2' ? `Swiggy partner ${PARTNER} picks up` : null;
      case 'in_transit': return `${PARTNER} rides to the desk (live location), then drops with a photo`;
      case 'at_handover': return readySent ? 'Collect: scan the QR on the bag in Bell' : 'Send "Ready" to everyone in the batch';
      default: return null;
    }
  }

  @Get('orders/:id')
  async state(@Me() p: Principal, @Param('id') id: string) {
    this.guard();
    const { order, run, readySent } = await this.load(p, id);
    return { status: order.status, runId: run.id, lane: run.lane, bagCode: order.bagCode, bags: await this.bagsWith(order), readySent, next: this.nextLabel(order.status, run.lane, readySent) };
  }

  @Post('orders/:id/advance')
  async advance(@Me() p: Principal, @Param('id') id: string) {
    this.guard();
    const { order, run, readySent } = await this.load(p, id);
    let step: Step;
    switch (order.status) {
      case 'open':
        await this.scheduler.lockRun(run.id);
        // The scheduler books Swiggy bike jobs on its next tick; do it now.
        if (run.lane === 'L2') await this.dispatch.requestJobs(50);
        step = { done: run.lane === 'L2' ? 'Run locked. Run sheet sent to the kitchen and a Swiggy bike job booked.' : 'Run locked. Run sheet sent to the kitchen.', next: null };
        break;
      case 'locked': {
        // "Leaving now" before the cut-off is one guest's bag; everything else needs its run sheet first.
        if (run.status === 'open' && run.lane !== 'L3') await this.scheduler.lockRun(run.id);
        const bks = await this.db.selectDistinct({ id: packages.batchKitchenId, status: batchKitchens.status }).from(packages)
          .innerJoin(batchKitchens, eq(batchKitchens.id, packages.batchKitchenId)).where(eq(packages.orderId, order.id));
        const ops = await this.opsPrincipal();
        for (const bk of bks) {
          if (run.lane === 'L3') await this.fulfilment.pack(ops, bk.id, { bagCodes: [order.bagCode] });
          else if (['sheet_sent', 'late'].includes(bk.status)) await this.fulfilment.pack(ops, bk.id);
        }
        step = { done: run.lane === 'L2' ? 'Kitchen packed and sealed the bags with their bag-code stickers.' : run.lane === 'L1' ? 'Canteen packed the bags onto the express shelf.' : 'Restaurant finished the food and put it at the counter.', next: null };
        break;
      }
      case 'packed': {
        // A dish and something from Instamart are two bags from two counters, to the same desk in the same window (SYS-040).
        for (const va of await this.jobs(order.bagCode)) {
          await this.dispatch.event({ eventId: randomUUID(), type: 'job.assigned', bellJobId: va.id, dispatchRef: va.dispatchRef ?? undefined, riderName: PARTNER });
          await this.dispatch.event({ eventId: randomUUID(), type: 'job.picked_up', bellJobId: va.id, riderName: PARTNER });
          const route = await this.route(va.batchKitchenId, order.batchId);
          if (route) await this.dispatch.event({ eventId: randomUUID(), type: 'job.location', bellJobId: va.id, ...route(0.04) });
        }
        step = { done: `Swiggy assigned ${PARTNER}, who picked up the bags at the kitchen (signed dispatch events).`, next: null };
        break;
      }
      case 'in_transit': {
        // Ride in two live-location hops (as Swiggy's job.location events), then drop.
        let hopped: number | null = null;
        const vas = await this.jobs(order.bagCode);
        for (const va of vas) {
          const route = await this.route(va.batchKitchenId, order.batchId);
          if (!route) continue;
          const near = (f: number) => va.riderLat && Math.abs(Number(va.riderLat) - route(f).lat) < 1e-5 && Math.abs(Number(va.riderLng) - route(f).lng) < 1e-5;
          const hop = near(0.04) || !va.riderLat ? 0.4 : near(0.4) ? 0.78 : null;
          if (hop === null) continue;
          await this.dispatch.event({ eventId: randomUUID(), type: 'job.location', bellJobId: va.id, ...route(hop) });
          hopped = hop;
        }
        if (hopped !== null) { step = { done: `${PARTNER} is ${Math.round(hopped * 100)}% of the way to the desk (Swiggy's live location).`, next: null }; break; }
        for (const va of vas) await this.dispatch.event({ eventId: randomUUID(), type: 'job.delivered', bellJobId: va.id, photoUrl: `http://localhost:3901/__proof/${va.id}.svg` });
        step = { done: `${PARTNER} dropped the bags at the desk with a photo. Food age checked.`, next: null };
        break;
      }
      case 'at_handover':
        if (readySent) throw conflict('collect_in_bell', 'Ready was sent. Collect the bag in Bell by scanning its QR.');
        await this.fulfilment.sendReady(order.batchId, { ignoreClock: true });
        step = { done: '"Ready" sent to everyone in the batch.', next: null };
        break;
      case 'pending_payment':
        throw conflict('not_paid', 'Pay for the order first');
      default:
        throw conflict('finished', `The order is ${order.status.replace('_', ' ')}.`);
    }
    const after = await this.load(p, id);
    return { ...step, status: after.order.status, readySent: after.readySent, next: this.nextLabel(after.order.status, after.run.lane, after.readySent) };
  }

  /** The Swiggy partner's side of this order: the counters to pick up from, the bags at each, and one desk. */
  @Get('orders/:id/trip')
  async trip(@Me() p: Principal, @Param('id') id: string) {
    this.guard();
    const { order } = await this.load(p, id);
    const pt = (h: { name: string; lat: string | null; lng: string | null }) => ({ name: h.name, lat: Number(h.lat), lng: Number(h.lng) });
    const list = await this.db.select({ va: vehicleAssignments, kitchen: kitchens, desk: handoverPoints, bk: batchKitchens }).from(vehicleAssignments)
      .innerJoin(batchKitchens, eq(batchKitchens.id, vehicleAssignments.batchKitchenId)).innerJoin(kitchens, eq(kitchens.id, batchKitchens.kitchenId))
      .innerJoin(deliveryBatches, eq(deliveryBatches.id, batchKitchens.batchId)).innerJoin(handoverPoints, eq(handoverPoints.id, deliveryBatches.handoverPointId))
      .where(sql`${order.bagCode} = any(${vehicleAssignments.bagCodes})`);
    // The restaurant first, then Instamart's counter.
    list.sort((a, b) => Number(b.va.batchKitchenId === order.batchKitchenId) - Number(a.va.batchKitchenId === order.batchKitchenId));
    return {
      status: order.status, desk: list[0] ? pt(list[0].desk) : null,
      stops: list.map((x) => ({ jobId: x.va.id, ref: x.va.dispatchRef, kitchen: pt(x.kitchen), bagCodes: x.va.bagCodes, rider: x.va.riderName, packed: ['packed', 'picked_up', 'at_desk'].includes(x.bk.status), pickedUp: !!x.va.departedAt, dropped: !!x.va.arrivedAt, photoUrl: x.va.deliveredPhotoUrl })),
    };
  }

  /** The partner's own taps, sent as the signed job events Swiggy's delivery app would send. */
  @Post('orders/:id/trip')
  async ride(@Me() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    this.guard();
    const { step, at } = parse(z.object({ step: z.enum(['accept', 'decline', 'pickup', 'move', 'drop', 'gate']), at: z.number().min(0).max(1).optional() }), body);
    const { order } = await this.load(p, id);
    const list = await this.jobs(order.bagCode);
    for (const va of list) {
      const send = (type: 'job.assigned' | 'job.cancelled' | 'job.picked_up' | 'job.location' | 'job.delivered', extra = {}) => this.dispatch.event({ eventId: randomUUID(), type, bellJobId: va.id, ...extra });
      if (step === 'accept') await send('job.assigned', { riderName: PARTNER, dispatchRef: va.dispatchRef ?? undefined });
      if (step === 'decline') await send('job.cancelled');
      if (step === 'pickup') await send('job.picked_up', { riderName: PARTNER });
      if (step === 'pickup' || step === 'move') {
        const route = await this.route(va.batchKitchenId, order.batchId);
        if (route && va.arrivedAt === null) await send('job.location', route(step === 'pickup' ? 0.04 : at ?? 0.4));
      }
      if (step === 'drop') await send('job.delivered', { photoUrl: `http://localhost:3901/__proof/${va.id}.svg` });
    }
    // Held up at the gate: everyone whose bag is on this bike hears it, so nobody stands waiting.
    if (step === 'gate') {
      const codes = [...new Set(list.flatMap((v) => v.bagCodes))];
      const on = await this.db.select({ id: orders.id, userId: orders.userId, runId: orders.runId, bagCode: orders.bagCode }).from(orders).where(inArray(orders.bagCode, codes));
      await this.notify.enqueue(this.db, on.map((o) => ({ userId: o.userId, orderId: o.id, runId: o.runId, kind: 'general' as const, body: `${PARTNER} is at your gate with bag ${o.bagCode}. The desk is letting them in.` })));
    }
    // Declined: Swiggy is asked again at once, and the trip goes back out to partners.
    if (step === 'decline') await this.dispatch.requestJobs(50);
    return this.trip(p, id);
  }

  /** Kitchen to desk along two streets (an L), as a function of progress 0..1. */
  private async route(batchKitchenId: string, batchId: string) {
    const [r] = await this.db.select({ klat: kitchens.lat, klng: kitchens.lng, plat: handoverPoints.lat, plng: handoverPoints.lng })
      .from(batchKitchens).innerJoin(kitchens, eq(kitchens.id, batchKitchens.kitchenId))
      .innerJoin(deliveryBatches, eq(deliveryBatches.id, batchId)).innerJoin(handoverPoints, eq(handoverPoints.id, deliveryBatches.handoverPointId))
      .where(eq(batchKitchens.id, batchKitchenId));
    if (!r?.klat || !r.klng || !r.plat || !r.plng) return null;
    const [a, b, c] = [{ lat: +r.klat, lng: +r.klng }, { lat: +r.klat, lng: +r.plng }, { lat: +r.plat, lng: +r.plng }];
    const l1 = Math.abs(b.lng - a.lng), l2 = Math.abs(c.lat - b.lat), total = l1 + l2 || 1;
    return (f: number) => {
      const d = f * total;
      const p = d <= l1 ? { lat: a.lat, lng: a.lng + (b.lng - a.lng) * (l1 ? d / l1 : 0) } : { lat: b.lat + (c.lat - b.lat) * ((d - l1) / (l2 || 1)), lng: b.lng };
      return { lat: +p.lat.toFixed(6), lng: +p.lng.toFixed(6) };
    };
  }

  private async jobs(bagCode: string) {
    const list = await this.db.select().from(vehicleAssignments).where(sql`${bagCode} = any(${vehicleAssignments.bagCodes})`);
    if (!list.length) throw notFound('Swiggy job for this bag');
    return list;
  }

  /** The demo acts as Bell ops for the kitchen step (kitchens pack in the partner console). */
  private async opsPrincipal(): Promise<Principal> {
    const [u] = await this.db.select({ id: users.id, phone: users.phone }).from(users).innerJoin(staffRoles, eq(staffRoles.userId, users.id)).where(eq(staffRoles.role, 'ops_admin')).limit(1);
    if (!u) throw notFound('Ops account');
    return { id: u.id, swiggyUserId: null, phone: u.phone, name: 'Bell ops (demo)', campusId: null, roles: [{ role: 'ops_admin', campusId: null, kitchenId: null, handoverPointId: null }] };
  }
}
