import { Inject, Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { lastBiteListings, orders, outboxEvents, payments, paymentWebhookEvents, refunds, users, runs } from '../db/schema';
import { CLOCK, Clock, DB, GATEWAY } from '../common/tokens';
import { bad, notFound } from '../common/errors';
import { PaymentGateway } from '../common/gateway';
import { recordScan } from '../common/ledger';
import { NotifyService } from './notify.service';
import { istClock, rupees } from '../domain/time';

export interface CaptureInfo { providerPaymentId?: string; payerVpa?: string | null; payerPhone?: string | null }

@Injectable()
export class PaymentsService {
  constructor(
    @Inject(DB) private db: Db,
    @Inject(CLOCK) private clock: Clock,
    @Inject(GATEWAY) private gateway: PaymentGateway,
    private notify: NotifyService,
  ) {}

  /**
   * Marks a payment captured. Idempotent: a repeated webhook does nothing. A payment that
   * lands after its order expired is refunded in full, never silently kept.
   */
  async capture(providerOrderId: string, info: CaptureInfo = {}) {
    return this.db.transaction(async (tx) => {
      const [pay] = await tx.select().from(payments).where(eq(payments.providerOrderId, providerOrderId)).for('update');
      if (!pay) throw notFound('Payment');
      if (pay.status === 'captured') return { status: 'already_captured' as const, paymentId: pay.id };
      if (pay.status === 'refunded') return { status: 'refunded' as const, paymentId: pay.id };
      const now = this.clock.now();
      const user = await tx.query.users.findFirst({ where: eq(users.id, pay.userId) });
      await tx.update(payments).set({
        status: 'captured', capturedAt: now, providerPaymentId: info.providerPaymentId ?? `${pay.provider}_pay_${pay.id.slice(0, 8)}`,
        payerVpa: info.payerVpa ?? pay.payerVpa, payerPhone: info.payerPhone ?? pay.payerPhone ?? user?.phone ?? null,
      }).where(eq(payments.id, pay.id));

      if (pay.purpose === 'last_bite') return this.captureLastBite(tx, pay, now);

      const order = await tx.query.orders.findFirst({ where: eq(orders.id, pay.orderId!) });
      if (!order) throw notFound('Order');
      if (order.status !== 'pending_payment') {
        await this.queueRefund(tx, pay.id, pay.amountPaise, 'Payment arrived after the order closed', now);
        return { status: 'refunded_late' as const, paymentId: pay.id };
      }
      await tx.update(orders).set({ status: 'open', paidAt: now }).where(eq(orders.id, order.id));
      await recordScan(tx, { type: 'order_paid', at: now, actorUserId: order.userId, runId: order.runId, orderId: order.id, meta: { amountPaise: pay.amountPaise } });
      const run = await tx.query.runs.findFirst({ where: eq(runs.id, order.runId) });
      await this.notify.enqueue(tx, {
        userId: order.userId, orderId: order.id, runId: order.runId, kind: 'order_confirmed',
        body: `You're on the ${run!.name}. Bag ${order.bagCode}, ready ${istClock(run!.readyAt)}–${istClock(run!.windowEndAt)}.`,
      });
      return { status: 'captured' as const, paymentId: pay.id, orderId: order.id };
    });
  }

  private async captureLastBite(tx: Tx, pay: typeof payments.$inferSelect, now: Date) {
    const [listing] = await tx.select().from(lastBiteListings).where(eq(lastBiteListings.id, pay.lastBiteId!)).for('update');
    if (!listing || listing.status !== 'listed') {
      await this.queueRefund(tx, pay.id, pay.amountPaise, 'Last-Bite item already gone', now);
      return { status: 'refunded_late' as const, paymentId: pay.id };
    }
    await tx.update(lastBiteListings).set({ status: 'sold', buyerUserId: pay.userId, soldAt: now }).where(eq(lastBiteListings.id, listing.id));
    await recordScan(tx, { type: 'last_bite_sold', at: now, actorUserId: pay.userId, orderId: listing.orderId, handoverPointId: listing.handoverPointId, meta: { pricePaise: listing.pricePaise } });
    return { status: 'captured' as const, paymentId: pay.id, lastBiteId: listing.id };
  }

  async fail(providerOrderId: string) {
    await this.db.update(payments).set({ status: 'failed' }).where(and(eq(payments.providerOrderId, providerOrderId), eq(payments.status, 'created')));
    return { status: 'failed' };
  }

  /** Records a refund and queues the gateway call on the outbox, inside the caller's transaction. */
  async queueRefund(tx: Tx, paymentId: string, amountPaise: number, reason: string, now: Date) {
    if (amountPaise <= 0) return null;
    const [r] = await tx.insert(refunds).values({ paymentId, amountPaise, reason, createdAt: now }).returning();
    await tx.insert(outboxEvents).values({ aggregateType: 'refund', aggregateId: r.id, eventType: 'refund.process', payload: { refundId: r.id }, createdAt: now });
    return r;
  }

  /** Outbox handler: sends a queued refund to the gateway. */
  async processRefund(refundId: string) {
    const r = await this.db.query.refunds.findFirst({ where: eq(refunds.id, refundId) });
    if (!r || r.status !== 'pending') return;
    const pay = await this.db.query.payments.findFirst({ where: eq(payments.id, r.paymentId) });
    if (!pay) return;
    let providerRefundId = `credit_refund_${r.id.slice(0, 8)}`;
    if (pay.provider !== 'credit' && pay.providerPaymentId) providerRefundId = (await this.gateway.refund(pay.providerPaymentId, r.amountPaise, r.id)).providerRefundId;
    await this.db.transaction(async (tx) => {
      await tx.update(refunds).set({ status: 'processed', providerRefundId }).where(eq(refunds.id, r.id));
      const [sum] = await tx.select({ s: sql<number>`coalesce(sum(${refunds.amountPaise}),0)::int` }).from(refunds).where(and(eq(refunds.paymentId, pay.id), eq(refunds.status, 'processed')));
      if (sum.s >= pay.amountPaise) await tx.update(payments).set({ status: 'refunded' }).where(eq(payments.id, pay.id));
    });
  }

  /** Razorpay webhook. Stored once per event id, so retries are harmless. */
  async handleWebhook(rawBody: Buffer, signature: string | undefined) {
    if (!this.gateway.verifyWebhook(rawBody, signature)) throw bad('bad_signature', 'Webhook signature does not match');
    const event = JSON.parse(rawBody.toString('utf8'));
    const eventId: string = event.id ?? event.payload?.payment?.entity?.id ?? `${event.event}:${Date.now()}`;
    const inserted = await this.db.insert(paymentWebhookEvents).values({ provider: this.gateway.name, eventId, eventType: event.event, payload: event })
      .onConflictDoNothing().returning();
    if (!inserted.length) return { duplicate: true };
    const entity = event.payload?.payment?.entity;
    let result: unknown = { ignored: event.event };
    if (event.event === 'payment.captured' && entity) {
      result = await this.capture(entity.order_id, { providerPaymentId: entity.id, payerVpa: entity.vpa ?? null, payerPhone: entity.contact?.replace(/^\+91/, '') ?? null });
    } else if (event.event === 'payment.failed' && entity) {
      result = await this.fail(entity.order_id);
    }
    await this.db.update(paymentWebhookEvents).set({ status: 'processed', processedAt: this.clock.now() }).where(eq(paymentWebhookEvents.id, inserted[0].id));
    return result;
  }

  /** Buy a Last-Bite bag at 50% off. */
  async buyLastBite(userId: string, listingId: string) {
    const listing = await this.db.query.lastBiteListings.findFirst({ where: eq(lastBiteListings.id, listingId) });
    if (!listing || listing.status !== 'listed') throw notFound('Last-Bite item');
    const order = await this.db.query.orders.findFirst({ where: eq(orders.id, listing.orderId) });
    if (order?.userId === userId) throw bad('own_bag', 'This is your own bag: collect it with your bag code');
    const g = await this.gateway.createOrder(listing.pricePaise, `LB-${order!.bagCode}`);
    await this.db.insert(payments).values({ purpose: 'last_bite', lastBiteId: listing.id, userId, provider: g.provider, providerOrderId: g.providerOrderId, amountPaise: listing.pricePaise, createdAt: this.clock.now() });
    return { payment: g, pricePaise: listing.pricePaise, price: rupees(listing.pricePaise) };
  }
}
