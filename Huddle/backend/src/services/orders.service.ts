import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import {
  batchKitchens, creditEntries, deliveryBatches, handoverPoints, kitchens, menuItems, orderItems, orders, packages,
  payments, refunds, runMenuItems, runs, shareLinks, users, runWaitlist, notifications, campusBlocks, vehicleAssignments, campuses,
} from '../db/schema';
import { CLOCK, Clock, DB, GATEWAY } from '../common/tokens';
import { bad, conflict, forbidden, notFound } from '../common/errors';
import { PaymentGateway } from '../common/gateway';
import { recordScan } from '../common/ledger';
import { bagCode as newBagCode, digits, hashSecret } from '../domain/codes';
import { quoteFee, smallItemViolation } from '../domain/pricing';
import { addMin, istAt, istClock, istDate } from '../domain/time';
import { rideTemperatureOk } from '../domain/vehicles';
import { NotifyService } from './notify.service';
import { CatalogService, LANE_POINT_TYPES, LIVE_ORDER } from './catalog.service';
import { PaymentsService } from './payments.service';

export interface OrderInput {
  runId: string;
  handoverPointId?: string;
  shareLinkCode?: string;
  items: { menuItemId: string; quantity: number }[];
  useCredits?: boolean;
  /** L1 runs with pickup slots: the slot start the student picked; omitted, the earliest with space. */
  slotAt?: string;
}

/** How long an unpaid order holds its place. */
export const PAYMENT_HOLD_MIN = 10;
/** Delegate codes last until the end of the run's Last-Bite time. */
const DELEGATE_ATTEMPTS = 5;
/** Average travel minutes to an outside restaurant, by mode. */
const TRAVEL_MIN = { walk: 15, bike: 7 } as const;

type Prepared = Awaited<ReturnType<OrdersService['prepare']>>;

@Injectable()
export class OrdersService {
  constructor(
    @Inject(DB) private db: Db,
    @Inject(CLOCK) private clock: Clock,
    @Inject(GATEWAY) private gateway: PaymentGateway,
    private catalog: CatalogService,
    private payments: PaymentsService,
    private notify: NotifyService,
  ) {}

  /** Price preview: food, own fee and window, before paying (SYS-003). Writes nothing. */
  async quote(userId: string, input: OrderInput) {
    const p = await this.prepare(this.db, userId, input);
    return this.quoteView(p);
  }

  private quoteView(p: Prepared) {
    return {
      run: { id: p.run.id, name: p.run.name, lane: p.run.lane, readyAt: p.run.readyAt, windowEndAt: p.run.windowEndAt, orderBy: p.run.lockAt },
      pickupPoint: { id: p.point.id, name: p.point.name },
      slot: p.slot,
      kitchen: { id: p.mainKitchen.id, name: p.mainKitchen.name },
      lines: p.lines.map((l) => ({ menuItemId: l.item.id, name: l.item.name, quantity: l.quantity, unitPricePaise: l.item.pricePaise, kitchen: l.kitchen.name })),
      foodPaise: p.foodPaise,
      feePaise: p.fee.feePaise,
      creditUsedPaise: p.creditUsedPaise,
      totalPaise: p.totalPaise,
      onDemandFeePaise: p.rule.onDemandFeePaise,
      youSavePaise: Math.max(0, p.rule.onDemandFeePaise - p.fee.feePaise),
      notes: [p.fee.note, p.shareLink ? 'Group order: you pay only for your own items and fee.' : null].filter(Boolean),
    };
  }

  /** Validates an order against every rule and computes its price. */
  async prepare(tx: Tx, userId: string, input: OrderInput) {
    const now = this.clock.now();
    if (!input.items.length) throw bad('empty_basket', 'Add at least one item');
    const user = await tx.query.users.findFirst({ where: eq(users.id, userId) });
    if (!user) throw notFound('User');
    const run = await tx.query.runs.findFirst({ where: eq(runs.id, input.runId) });
    if (!run) throw notFound('Run');
    if (run.status !== 'open' || now >= run.lockAt) throw conflict('run_closed', `${run.name} is not taking orders`, { orderBy: run.lockAt });
    if (!(await this.catalog.laneEnabled(tx, run.campusId, run.lane))) throw conflict('lane_off', 'This lane is switched off by the college');
    // SYS-006: where the college asks for it, Bell is for Swiggy Student Rewards-verified users only.
    const campus = await tx.query.campuses.findFirst({ where: eq(campuses.id, run.campusId) });
    if (campus?.requireStudentRewards && !user.studentRewardsVerified) {
      throw forbidden('Bell at this college is for Swiggy Student Rewards members. Verify your student ID in Swiggy first.', 'student_rewards_required');
    }

    // Group link fixes the run, kitchen and pickup point.
    let shareLink: typeof shareLinks.$inferSelect | undefined;
    if (input.shareLinkCode) {
      shareLink = await tx.query.shareLinks.findFirst({ where: eq(shareLinks.code, input.shareLinkCode.toUpperCase()) });
      if (!shareLink) throw notFound('Group link');
      if (shareLink.status !== 'open') throw conflict('link_closed', 'This group link is closed');
      if (shareLink.runId !== run.id) throw bad('link_run_mismatch', 'This group link is for a different run');
    }
    // Collected from the kitchen itself, there is only one counter it can be: nobody needs to be asked, and the saved desk is the hostel's.
    const own = !shareLink && !input.handoverPointId && run.lane !== 'L2'
      ? (await tx.select({ id: handoverPoints.id }).from(handoverPoints).innerJoin(menuItems, eq(menuItems.kitchenId, handoverPoints.kitchenId))
        .where(and(eq(menuItems.id, input.items[0].menuItemId), eq(handoverPoints.campusId, run.campusId), eq(handoverPoints.active, true), inArray(handoverPoints.type, LANE_POINT_TYPES[run.lane] as (typeof handoverPoints.$inferSelect.type)[]))).limit(1))[0]?.id : undefined;
    const pointId = shareLink?.handoverPointId ?? input.handoverPointId ?? own ?? user.defaultHandoverPointId;
    if (!pointId) throw bad('no_pickup_point', 'Choose a pickup point');
    const point = await tx.query.handoverPoints.findFirst({ where: eq(handoverPoints.id, pointId) });
    if (!point || !point.active || point.campusId !== run.campusId) throw bad('bad_pickup_point', 'That pickup point is not on this campus');
    if (!LANE_POINT_TYPES[run.lane].includes(point.type)) throw bad('bad_pickup_point', `${point.name} does not serve ${run.lane} runs`);
    if (run.womenOnly && !point.womenOnly) throw bad('bad_pickup_point', `${run.name} delivers only to the women's hostel desk`);
    // SEC-04: women-only runs and desks are for residents the college has verified.
    // SYS-059: deliveries to a hostel with a curfew must finish before it.
    if (point.blockId) {
      const block = await tx.query.campusBlocks.findFirst({ where: eq(campusBlocks.id, point.blockId) });
      if (block?.curfew && run.windowEndAt > istAt(run.serviceDate, block.curfew)) {
        throw bad('after_curfew', `${point.name} closes at ${block.curfew}; ${run.name} arrives after that`);
      }
    }

    // Items must be on this run's menu and orderable.
    const ids = input.items.map((i) => i.menuItemId);
    if (new Set(ids).size !== ids.length) throw bad('duplicate_items', 'List each item once with a quantity');
    const rows = await tx.select({ item: menuItems, kitchen: kitchens, available: runMenuItems.available, soldOut: runMenuItems.soldOut })
      .from(runMenuItems).innerJoin(menuItems, eq(menuItems.id, runMenuItems.menuItemId)).innerJoin(kitchens, eq(kitchens.id, menuItems.kitchenId))
      .where(and(eq(runMenuItems.runId, run.id), inArray(runMenuItems.menuItemId, ids)));
    const byId = new Map(rows.map((r) => [r.item.id, r]));
    const lines = input.items.map((i) => {
      const r = byId.get(i.menuItemId);
      if (!r || !r.available || !r.item.active || !r.item.whitelisted || !r.kitchen.whitelisted || !r.kitchen.active) {
        throw bad('item_unavailable', 'An item is not on this run', { menuItemId: i.menuItemId });
      }
      const why = this.catalog.unavailableReason({ soldOut: r.soldOut, opensAt: r.kitchen.opensAt, closesAt: r.kitchen.closesAt, kitchenType: r.kitchen.type }, run);
      if (why === 'sold_out') throw conflict('sold_out', `${r.item.name} is sold out for ${run.name}`, { menuItemId: i.menuItemId });
      if (why === 'kitchen_closed') {
        throw conflict('kitchen_closed', `${r.kitchen.name} is closed when ${run.name} is cooked (open ${r.kitchen.opensAt?.slice(0, 5)}–${r.kitchen.closesAt?.slice(0, 5)})`, { menuItemId: i.menuItemId });
      }
      if (!Number.isInteger(i.quantity) || i.quantity < 1 || i.quantity > 10) throw bad('bad_quantity', 'Quantity must be 1-10');
      return { item: r.item, kitchen: r.kitchen, quantity: i.quantity };
    });

    // One kitchen, plus anything from Instamart. Instamart alone is fine too: its own sealed bag on the same run.
    const restaurants = [...new Map(lines.filter((l) => l.kitchen.type !== 'instamart').map((l) => [l.kitchen.id, l.kitchen])).values()];
    const mainKitchens = restaurants.length ? restaurants : [lines[0].kitchen];
    if (mainKitchens.length !== 1) throw bad('one_kitchen', 'An order takes food from exactly one kitchen (plus anything from Instamart)');
    const mainKitchen = mainKitchens[0];
    if (shareLink && shareLink.kitchenId !== mainKitchen.id) throw bad('link_kitchen_mismatch', 'This group link orders from a different kitchen');
    const hasInstamart = lines.some((l) => l.kitchen.type === 'instamart');
    if (hasInstamart && run.lane !== 'L2') throw bad('instamart_lane', 'Instamart add-ons ride night runs only');
    if ((run.lane === 'L1' || run.lane === 'L3') && point.kitchenId && point.kitchenId !== mainKitchen.id) {
      throw bad('bad_pickup_point', `${point.name} only hands over food from its own kitchen`);
    }
    if (run.lane === 'L2' && mainKitchen.rideMinutes > 12) throw bad('kitchen_too_far', 'Kitchen is beyond a 12-minute ride');

    for (const l of lines) {
      if (run.lane === 'L2' && l.item.temperature === 'hot' && l.item.holdMinutes < 25) throw bad('poor_hold', `${l.item.name} does not hold heat long enough for a run`);
      // Lean build: no cold boxes on bikes. Night runs carry hot and ambient food; chilled items come from Instamart.
      if (!rideTemperatureOk(run.lane, l.item.temperature, l.kitchen.type)) {
        throw bad('needs_cold_chain', `${l.item.name} must stay cold, so it is not on night runs. Add a chilled drink from Instamart instead.`, { menuItemId: l.item.id });
      }
      if (l.item.temperature === 'frozen' && !point.hasFreezer) throw bad('no_freezer', `${l.item.name} needs a freezer at ${point.name}`);
    }
    // SYS-061: outside food never competes with the canteen in a category it sells while open.
    if (mainKitchen.type === 'restaurant' && run.lane !== 'L3') {
      const open = await this.catalog.canteenCategoriesOpenAt(tx, run.campusId, run.readyAt);
      const clash = lines.find((l) => l.kitchen.type === 'restaurant' && open.has(l.item.category));
      if (clash) throw bad('canteen_category', `${clash.item.category} is sold by the canteen at that time`);
    }

    // Space on the run and in the kitchen's batch.
    const taken = await this.catalog.placesTaken(tx, run.id);
    if (taken >= run.capacity) {
      const next = await this.catalog.snap(run.campusId, run.lane, addMin(run.readyAt, 1), tx);
      throw conflict('run_full', `${run.name} is full`, { nextRun: next.run?.id !== run.id ? next.run : null, canWaitlist: run.isLastOfNight });
    }
    const [kc] = await tx.select({ n: sql<number>`count(*)::int` }).from(orders)
      .where(and(eq(orders.runId, run.id), eq(orders.kitchenId, mainKitchen.id), inArray(orders.status, ['pending_payment', 'open'])));
    if (kc.n >= mainKitchen.maxBatch) throw conflict('kitchen_full', `${mainKitchen.name} has reached its batch size for this run`);
    const slot = await this.pickSlot(tx, run, input.slotAt);

    // Price, fixed at checkout.
    const rule = await this.catalog.feeRule(tx, run.campusId, run.lane, run.serviceDate);
    const foodPaise = lines.reduce((s, l) => s + l.item.pricePaise * l.quantity, 0);
    // Instamart rides free beside a dish; on its own it pays the same small share of the trip.
    const feeBasePaise = lines.filter((l) => l.kitchen.id === mainKitchen.id).reduce((s, l) => s + l.item.pricePaise * l.quantity, 0);
    if (smallItemViolation(rule, lines.map((l) => l.item.pricePaise), foodPaise, !!shareLink)) {
      throw bad('small_basket', 'Items under ₹40 ride runs only in a basket of ₹40 or more, or in a group');
    }
    let hostPerk = false;
    if (shareLink && shareLink.hostUserId === userId) {
      hostPerk = (await this.distinctPaidMembers(tx, shareLink.id, userId)) >= rule.hostFreeMinMembers - 1;
    }
    const fee = quoteFee(rule, feeBasePaise, hostPerk);
    let creditUsedPaise = 0;
    if (input.useCredits) {
      const balance = await this.creditBalance(tx, userId);
      creditUsedPaise = Math.min(balance, foodPaise + fee.feePaise);
    }
    const totalPaise = foodPaise + fee.feePaise - creditUsedPaise;
    return { user, run, point, shareLink, lines, mainKitchen, hasInstamart, rule, fee, foodPaise, feeBasePaise, creditUsedPaise, totalPaise, slot };
  }

  /**
   * SYS-056 (Starbucks lesson): canteen pre-orders are capped per pickup slot so they never jam
   * the counter. The student's promise window becomes their slot.
   */
  private async pickSlot(tx: Tx, run: typeof runs.$inferSelect, slotAt?: string) {
    const slots = await this.catalog.slots(tx, run);
    if (!slots) {
      if (slotAt) throw bad('no_slots', `${run.name} has no pickup slots`);
      return null;
    }
    if (slotAt) {
      const want = new Date(slotAt);
      const s = slots.find((x) => +x.at === +want);
      if (!s) throw bad('bad_slot', 'That pickup slot is not on this run', { slots });
      if (s.left <= 0) throw conflict('slot_full', `The ${istClock(s.at)} slot is full`, { slots });
      return { at: s.at, endsAt: s.endsAt };
    }
    const free = slots.find((x) => x.left > 0);
    if (!free) throw conflict('slot_full', `Every pickup slot on ${run.name} is full`, { slots });
    return { at: free.at, endsAt: free.endsAt };
  }

  /**
   * Distinct paying members of a link, excluding one user. A member counts once per
   * person, phone number and UPI ID, so one person with several accounts counts once (FM-18).
   */
  async distinctPaidMembers(tx: Tx, shareLinkId: string, excludeUserId?: string): Promise<number> {
    const [r] = await tx.select({
      users: sql<number>`count(distinct ${payments.userId})::int`,
      phones: sql<number>`count(distinct coalesce(${payments.payerPhone}, ${payments.userId}::text))::int`,
      vpas: sql<number>`count(distinct coalesce(${payments.payerVpa}, ${payments.userId}::text))::int`,
    }).from(payments).innerJoin(orders, eq(orders.id, payments.orderId))
      .where(and(eq(orders.shareLinkId, shareLinkId), eq(payments.status, 'captured'),
        excludeUserId ? sql`${payments.userId} <> ${excludeUserId}` : sql`true`));
    return Math.min(r.users, r.phones, r.vpas);
  }

  async creditBalance(tx: Tx, userId: string): Promise<number> {
    const [r] = await tx.select({ s: sql<number>`coalesce(sum(${creditEntries.amountPaise}), 0)::int` }).from(creditEntries).where(eq(creditEntries.userId, userId));
    return r.s;
  }

  /** Creates a Slot awaiting payment and a payment order on UPI rails. */
  async create(userId: string, input: OrderInput) {
    const created = await this.db.transaction(async (tx) => {
      // REL-01/02: one checkout at a time per run and per user, so two people cannot both take
      // the last place and one person cannot spend the same credit twice. Locks in a fixed order.
      await tx.select({ id: runs.id }).from(runs).where(eq(runs.id, input.runId)).for('update');
      await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
      const p = await this.prepare(tx, userId, input);
      const now = this.clock.now();

      const [batch] = await tx.insert(deliveryBatches).values({ runId: p.run.id, handoverPointId: p.point.id })
        .onConflictDoUpdate({ target: [deliveryBatches.runId, deliveryBatches.handoverPointId], set: { runId: p.run.id } }).returning();
      const bkFor = async (kitchenId: string) => {
        const [bk] = await tx.insert(batchKitchens).values({ batchId: batch.id, kitchenId })
          .onConflictDoUpdate({ target: [batchKitchens.batchId, batchKitchens.kitchenId], set: { kitchenId } }).returning();
        return bk;
      };
      const mainBk = await bkFor(p.mainKitchen.id);

      const [order] = await tx.insert(orders).values({
        userId, runId: p.run.id, batchId: batch.id, batchKitchenId: mainBk.id, kitchenId: p.mainKitchen.id,
        shareLinkId: p.shareLink?.id ?? null, lane: p.run.lane, status: 'pending_payment', bagCode: newBagCode(),
        foodPaise: p.foodPaise, feeBasePaise: p.feeBasePaise, feePaise: p.fee.feePaise, creditUsedPaise: p.creditUsedPaise,
        totalPaise: p.totalPaise, onDemandFeePaise: p.rule.onDemandFeePaise, slotAt: p.slot?.at ?? null, isHost: !!p.shareLink && p.shareLink.hostUserId === userId,
        feeRuleSnapshot: { ...p.rule, hostPerkApplied: p.fee.hostPerkApplied }, createdAt: now,
      }).returning();
      await tx.insert(orderItems).values(p.lines.map((l) => ({
        orderId: order.id, menuItemId: l.item.id, kitchenId: l.kitchen.id, nameSnapshot: l.item.name,
        unitPricePaise: l.item.pricePaise, quantity: l.quantity, temperature: l.item.temperature,
      })));

      // Packages: one per kitchen and temperature. Hot crate for hot/ambient, cold box for cold/frozen.
      const groups = new Map<string, { bkId: string; temperature: 'hot' | 'cold' }>();
      for (const l of p.lines) {
        const bk = l.kitchen.type === 'instamart' ? await bkFor(l.kitchen.id) : mainBk;
        const t = l.item.temperature === 'cold' || l.item.temperature === 'frozen' ? 'cold' : 'hot';
        groups.set(`${bk.id}:${t}`, { bkId: bk.id, temperature: t });
      }
      let n = 0;
      for (const g of groups.values()) {
        n++;
        await tx.insert(packages).values({ orderId: order.id, batchKitchenId: g.bkId, temperature: g.temperature, label: `${order.bagCode}-${g.temperature === 'hot' ? 'H' : 'C'}${n}` });
      }

      if (p.creditUsedPaise > 0) {
        await tx.insert(creditEntries).values({ userId, orderId: order.id, amountPaise: -p.creditUsedPaise, reason: 'redeemed', createdAt: now });
      }
      return { order, p };
    });

    const { order, p } = created;
    if (order.totalPaise === 0) {
      // Fully paid by credits: no gateway call.
      const providerOrderId = `credit_${order.id}`;
      await this.db.insert(payments).values({ orderId: order.id, userId, provider: 'credit', providerOrderId, amountPaise: 0, status: 'created', payerPhone: p.user.phone });
      await this.payments.capture(providerOrderId, { payerPhone: p.user.phone });
      return { order: await this.orderView(order.id, userId), payment: { provider: 'credit', providerOrderId, amountPaise: 0, checkout: { paidByCredit: true } } };
    }
    const g = await this.gateway.createOrder(order.totalPaise, order.bagCode);
    await this.db.insert(payments).values({ orderId: order.id, userId, provider: g.provider, providerOrderId: g.providerOrderId, amountPaise: order.totalPaise, status: 'created', createdAt: this.clock.now() });
    return { order: await this.orderView(order.id, userId), payment: g };
  }

  /**
   * The student cancels before the run locks (UX-02). After the cut-off the kitchen is
   * cooking, so it is too late. Paid orders are refunded in full and credits come back.
   */
  async cancel(userId: string, orderId: string) {
    const now = this.clock.now();
    return this.db.transaction(async (tx) => {
      const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).for('update');
      if (!order) throw notFound('Order');
      if (order.userId !== userId) throw forbidden('Not your order');
      const run = await tx.query.runs.findFirst({ where: eq(runs.id, order.runId) });
      if (!['pending_payment', 'open'].includes(order.status)) throw conflict('not_cancellable', 'This order can no longer be cancelled');
      if (now >= run!.lockAt) throw conflict('past_cutoff', `Orders can be cancelled until ${istClock(run!.lockAt)}; the kitchen is cooking now`);
      const [pay] = await tx.select().from(payments).where(and(eq(payments.orderId, order.id), eq(payments.status, 'captured')));
      if (pay && pay.amountPaise > 0) await this.payments.queueRefund(tx, pay.id, pay.amountPaise, 'Cancelled by student before cut-off', now);
      if (order.creditUsedPaise > 0) {
        await tx.insert(creditEntries).values({ userId, orderId: order.id, amountPaise: order.creditUsedPaise, reason: 'goodwill', note: 'Credit returned: order cancelled', createdAt: now }).onConflictDoNothing();
      }
      const status = order.status === 'pending_payment' ? 'expired' : 'refunded';
      await tx.update(orders).set({ status }).where(eq(orders.id, order.id));
      await recordScan(tx, { type: 'order_cancelled', at: now, actorUserId: userId, runId: order.runId, orderId: order.id });
      if (status === 'refunded') {
        await this.notify.enqueue(tx, { userId, orderId: order.id, runId: order.runId, kind: 'general', body: `Cancelled: bag ${order.bagCode}. ₹${(order.totalPaise / 100).toFixed(2)} goes back to your payment method.` });
      }
      return { id: order.id, status, refundPaise: pay?.amountPaise ?? 0, creditReturnedPaise: order.creditUsedPaise };
    });
  }

  /** One-time delegate code so a friend can collect (SYS-005). Shown once; stored hashed. */
  async issueDelegateCode(userId: string, orderId: string) {
    const order = await this.ownOrder(userId, orderId);
    if (['collected', 'last_bite', 'refunded', 'expired', 'pending_payment'].includes(order.status)) throw conflict('not_collectable', 'This order cannot be collected now');
    const run = await this.db.query.runs.findFirst({ where: eq(runs.id, order.runId) });
    const code = digits(6);
    await this.db.update(orders).set({ delegateCodeHash: hashSecret(code), delegateExpiresAt: run!.lastBiteAt, delegateAttempts: 0 }).where(eq(orders.id, order.id));
    return { bagCode: order.bagCode, delegateCode: code, validUntil: run!.lastBiteAt, maxAttempts: DELEGATE_ATTEMPTS };
  }

  /** L3: "leaving now" with walk or bike sets when the restaurant finishes the food. */
  async leavingNow(userId: string, orderId: string, mode: 'walk' | 'bike') {
    const order = await this.ownOrder(userId, orderId);
    if (order.lane !== 'L3') throw bad('not_l3', '"Leaving now" is for outside pickup');
    if (!['open', 'locked'].includes(order.status)) throw conflict('bad_state', 'This order is not waiting for you to leave');
    const now = this.clock.now();
    const eta = addMin(now, TRAVEL_MIN[mode]);
    await this.db.transaction(async (tx) => {
      await tx.update(orders).set({ leavingAt: now, travelMode: mode, expectedArrivalAt: eta, status: 'locked' }).where(eq(orders.id, order.id));
      await recordScan(tx, { type: 'leaving_now', at: now, actorUserId: userId, runId: order.runId, orderId: order.id, meta: { mode, eta } });
      const k = await tx.query.kitchens.findFirst({ where: eq(kitchens.id, order.kitchenId) });
      await tx.insert(notifications).values({
        toPhone: k?.whatsappPhone ?? null, runId: order.runId, orderId: order.id, channel: 'whatsapp', kind: 'run_sheet',
        body: `Bag ${order.bagCode}: guest leaving now by ${mode}, arriving about ${eta.toISOString()}. Have the food ready within 5 minutes of arrival.`, createdAt: now,
      });
    });
    return { expectedArrivalAt: eta, readyWithinMinutesOfArrival: 5 };
  }

  async joinWaitlist(userId: string, runId: string) {
    const run = await this.db.query.runs.findFirst({ where: eq(runs.id, runId) });
    if (!run) throw notFound('Run');
    if (!run.isLastOfNight) throw bad('not_last_run', 'Only the night\'s last run has a waitlist');
    if (run.status !== 'open' || this.clock.now() >= run.lockAt) throw conflict('run_closed', 'This run is closed');
    await this.db.insert(runWaitlist).values({ runId, userId, createdAt: this.clock.now() }).onConflictDoNothing();
    const [r] = await this.db.select({ n: sql<number>`count(*)::int` }).from(runWaitlist).where(and(eq(runWaitlist.runId, runId), sql`${runWaitlist.notifiedAt} is null`));
    return { waiting: r.n, vehicleAddedAt: 6 };
  }

  async ownOrder(userId: string, orderId: string) {
    const order = await this.db.query.orders.findFirst({ where: eq(orders.id, orderId) });
    if (!order) throw notFound('Order');
    if (order.userId !== userId) throw forbidden('Not your order');
    return order;
  }

  async listMine(userId: string, limit = 30) {
    const rows = await this.db.select({ o: orders, runName: runs.name, readyAt: runs.readyAt, windowEndAt: runs.windowEndAt, point: handoverPoints.name, kitchen: kitchens.name })
      .from(orders).innerJoin(runs, eq(runs.id, orders.runId)).innerJoin(deliveryBatches, eq(deliveryBatches.id, orders.batchId))
      .innerJoin(handoverPoints, eq(handoverPoints.id, deliveryBatches.handoverPointId)).innerJoin(kitchens, eq(kitchens.id, orders.kitchenId))
      .where(eq(orders.userId, userId)).orderBy(desc(orders.createdAt)).limit(limit);
    return rows.map((r) => ({
      id: r.o.id, bagCode: r.o.bagCode, status: r.o.status, lane: r.o.lane, run: r.runName, kitchen: r.kitchen, pickupPoint: r.point,
      readyAt: r.readyAt, windowEndAt: r.windowEndAt, totalPaise: r.o.totalPaise, createdAt: r.o.createdAt,
    }));
  }

  /** Full order with its receipt. The receipt lives in the app, never on the bag (SYS-053). */
  async orderView(orderId: string, userId: string) {
    const order = await this.ownOrder(userId, orderId);
    const [run, batch, kitchen, items, pkgs, pays, credits] = await Promise.all([
      this.db.query.runs.findFirst({ where: eq(runs.id, order.runId) }),
      this.db.query.deliveryBatches.findFirst({ where: eq(deliveryBatches.id, order.batchId) }),
      this.db.query.kitchens.findFirst({ where: eq(kitchens.id, order.kitchenId) }),
      this.db.select().from(orderItems).where(eq(orderItems.orderId, order.id)),
      this.db.select().from(packages).where(eq(packages.orderId, order.id)),
      this.db.select().from(payments).where(eq(payments.orderId, order.id)),
      this.db.select().from(creditEntries).where(and(eq(creditEntries.orderId, order.id), sql`${creditEntries.userId} = ${userId}`)),
    ]);
    const point = await this.db.query.handoverPoints.findFirst({ where: eq(handoverPoints.id, batch!.handoverPointId) });
    // The batch: everyone on this run going to the same desk. Counts only, never names (SYS-072).
    const [inBatch] = await this.db.select({ n: sql<number>`count(*)::int` }).from(orders)
      .where(and(eq(orders.batchId, order.batchId), inArray(orders.status, ['open', 'locked', 'packed', 'in_transit', 'at_handover', 'collected', 'last_bite'])));
    const taken = await this.catalog.placesTaken(this.db, run!.id);
    const arrival = await this.arrival(order, run!, kitchen!, batch!);
    const tracking = await this.tracking(order, kitchen!, point!);
    const refundRows = pays.length ? await this.db.select().from(refunds).where(inArray(refunds.paymentId, pays.map((p) => p.id))) : [];
    return {
      id: order.id, bagCode: order.bagCode, status: order.status, lane: order.lane,
      run: { id: run!.id, name: run!.name, orderBy: run!.lockAt, readyAt: run!.readyAt, windowEndAt: run!.windowEndAt },
      pickupPoint: { id: point!.id, name: point!.name }, kitchen: { id: kitchen!.id, name: kitchen!.name },
      slot: order.slotAt && run!.slotMinutes ? { at: order.slotAt, endsAt: addMin(order.slotAt, run!.slotMinutes) } : null,
      batch: { ordersInBatch: inBatch.n, placesLeftOnRun: Math.max(0, run!.capacity - taken), runStatus: run!.status },
      arrival,
      tracking,
      canCancel: ['pending_payment', 'open'].includes(order.status) && this.clock.now() < run!.lockAt,
      groupOrder: !!order.shareLinkId, isHost: order.isHost,
      items: items.map((i) => ({ name: i.nameSnapshot, quantity: i.quantity, unitPricePaise: i.unitPricePaise })),
      packages: pkgs.map((p) => ({ label: p.label, temperature: p.temperature, status: p.status })),
      receipt: {
        foodPaise: order.foodPaise, feePaise: order.feePaise, creditUsedPaise: order.creditUsedPaise, totalPaise: order.totalPaise,
        paidAt: order.paidAt, payment: pays.find((p) => p.status === 'captured')?.provider ?? null,
        refunds: refundRows.map((r) => ({ amountPaise: r.amountPaise, reason: r.reason, status: r.status })),
        creditsEarned: credits.filter((c) => c.amountPaise > 0).map((c) => ({ amountPaise: c.amountPaise, reason: c.reason })),
      },
      leavingAt: order.leavingAt, expectedArrivalAt: order.expectedArrivalAt,
      collectedAt: order.collectedAt, collectedBySomeoneElse: !!order.collectedByUserId && order.collectedByUserId !== userId,
      // An order placed elsewhere (e.g. through MCP) is paid here, in the app, while it holds its place.
      pendingPayment: this.pendingPayment(order, pays),
    };
  }

  private pendingPayment(order: typeof orders.$inferSelect, pays: (typeof payments.$inferSelect)[]) {
    if (order.status !== 'pending_payment') return null;
    const p = pays.find((x) => x.status === 'created' && x.provider === this.gateway.name);
    if (!p) return null;
    return { ...this.gateway.resume(p.providerOrderId, p.amountPaise, order.bagCode), payBy: addMin(order.createdAt, PAYMENT_HOLD_MIN) };
  }

  /**
   * When the student can collect, as precisely as we know it: the run's ready time until the
   * rider leaves the kitchen, then departure plus ride time (never before the ready time, as
   * bags are handed over from then), then the time the desk sent "Ready".
   */
  private async arrival(order: typeof orders.$inferSelect, run: typeof runs.$inferSelect, kitchen: typeof kitchens.$inferSelect, batch: typeof deliveryBatches.$inferSelect) {
    const notBeforeReady = (d: Date) => (order.lane === 'L3' || d > run.readyAt ? d : run.readyAt);
    if (batch.arrivedAt && ['at_handover', 'collected', 'last_bite'].includes(order.status)) {
      return { at: batch.readySentAt ?? notBeforeReady(batch.arrivedAt), basis: 'arrived' as const, riderLeftAt: null, riderName: null as string | null };
    }
    if (order.lane === 'L2' && order.batchKitchenId) {
      const jobs = await this.db.select().from(vehicleAssignments).where(eq(vehicleAssignments.batchKitchenId, order.batchKitchenId));
      const va = jobs.find((j) => j.bagCodes.includes(order.bagCode)) ?? jobs[0];
      if (va?.departedAt) {
        return { at: notBeforeReady(addMin(va.departedAt, kitchen.rideMinutes)), basis: 'rider' as const, riderLeftAt: va.departedAt, riderName: va.riderName };
      }
      if (va?.riderName) return { at: run.readyAt, basis: 'timetable' as const, riderLeftAt: null, riderName: va.riderName };
    }
    return { at: run.readyAt, basis: 'timetable' as const, riderLeftAt: null, riderName: null as string | null };
  }

  /**
   * The live map on hostel runs (L2): kitchen, desk, and the Swiggy partner's last position from
   * Swiggy's job.location events. Null on canteen and outing runs, or without coordinates.
   */
  private async tracking(order: typeof orders.$inferSelect, kitchen: typeof kitchens.$inferSelect, point: typeof handoverPoints.$inferSelect) {
    if (order.lane !== 'L2' || !kitchen.lat || !kitchen.lng || !point.lat || !point.lng) return null;
    if (!['locked', 'packed', 'in_transit', 'at_handover', 'collected'].includes(order.status)) return null;
    const jobs = order.batchKitchenId ? await this.db.select().from(vehicleAssignments).where(eq(vehicleAssignments.batchKitchenId, order.batchKitchenId)) : [];
    const va = jobs.find((j) => j.bagCodes.includes(order.bagCode)) ?? null;
    const phase = va?.arrivedAt || ['at_handover', 'collected'].includes(order.status) ? 'delivered' as const
      : va?.departedAt ? 'riding' as const : va?.riderName ? 'assigned' as const : 'preparing' as const;
    const rider = va?.riderLat && va.riderLng ? { lat: Number(va.riderLat), lng: Number(va.riderLng), at: va.riderLocatedAt } : null;
    return {
      phase,
      kitchen: { name: kitchen.name, lat: Number(kitchen.lat), lng: Number(kitchen.lng) },
      desk: { name: point.name, lat: Number(point.lat), lng: Number(point.lng) },
      partner: va ? { name: va.riderName, dispatchRef: va.dispatchRef, vehicle: va.vehicleType, bags: va.orderCount, departedAt: va.departedAt, arrivedAt: va.arrivedAt, photoUrl: va.deliveredPhotoUrl } : null,
      rider,
      etaAt: va?.departedAt && !va.arrivedAt ? addMin(va.departedAt, kitchen.rideMinutes) : null,
    };
  }

  serviceDateToday() { return istDate(this.clock.now()); }
}
