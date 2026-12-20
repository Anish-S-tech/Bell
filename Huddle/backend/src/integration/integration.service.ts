import { Inject, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { Db } from '../db/client';
import { lastBiteListings, orders, paymentWebhookEvents, payments, runs, users } from '../db/schema';
import { CLOCK, Clock, DB } from '../common/tokens';
import { bad, conflict, notFound } from '../common/errors';
import { AuthService } from '../services/auth.service';
import { PaymentsService } from '../services/payments.service';
import { SwiggyAuth, swiggyEnabled } from '../swiggy/swiggy-auth';

export interface SessionExchange {
  swiggyUserId: string;
  phone: string;
  name?: string;
  /** The person's own Swiggy token for Swiggy's MCP (Food, Instamart, Dineout), so Bell never asks them to connect Swiggy. */
  swiggyToken?: { accessToken: string; expiresIn: number };
  /** Swiggy Student Rewards verification (SYS-006). Swiggy is the source of truth; refreshed on every handover. */
  studentRewardsVerified?: boolean;
}

export interface PaymentEvent {
  eventId: string;
  type: 'payment.captured' | 'payment.failed';
  checkoutId: string;
  paymentId?: string;
  amountPaise: number;
}

/** The Swiggy side of Bell: sessions from the Swiggy app and Swiggy Pay results. */
@Injectable()
export class IntegrationService {
  constructor(
    @Inject(DB) private db: Db,
    @Inject(CLOCK) private clock: Clock,
    private auth: AuthService,
    private payments: PaymentsService,
    private swiggyAuth: SwiggyAuth,
  ) {}

  /**
   * Swiggy's backend vouches for a signed-in Swiggy user; Bell answers with a Bell session for
   * the Bell tab. The person is found by their Swiggy id. Someone who used Bell before it moved
   * into Swiggy (same phone, no Swiggy id yet) keeps their account, orders and credits.
   */
  async exchange(x: SessionExchange) {
    const now = this.clock.now();
    let user = await this.db.query.users.findFirst({ where: eq(users.swiggyUserId, x.swiggyUserId) });
    const byPhone = await this.db.query.users.findFirst({ where: eq(users.phone, x.phone) });
    let isNew = false;
    if (user) {
      // Swiggy is the source of truth for the phone and name.
      if (user.phone !== x.phone && byPhone && byPhone.id !== user.id) {
        throw conflict('phone_in_use', 'Another Bell account uses this phone number. Bell ops must merge them.');
      }
      const changes = { ...(user.phone !== x.phone ? { phone: x.phone } : {}), ...(x.name && x.name !== user.name ? { name: x.name } : {}) };
      if (Object.keys(changes).length) [user] = await this.db.update(users).set(changes).where(eq(users.id, user.id)).returning();
    } else if (byPhone) {
      if (byPhone.swiggyUserId) throw conflict('phone_in_use', 'This phone number belongs to another Swiggy account on Bell. Bell ops must check it.');
      [user] = await this.db.update(users).set({ swiggyUserId: x.swiggyUserId, ...(x.name ? { name: x.name } : {}) }).where(eq(users.id, byPhone.id)).returning();
    } else {
      [user] = await this.db.insert(users).values({ swiggyUserId: x.swiggyUserId, phone: x.phone, name: x.name || 'Swiggy user', createdAt: now }).returning();
      isNew = true;
    }
    if (x.studentRewardsVerified !== undefined && x.studentRewardsVerified !== user.studentRewardsVerified) {
      [user] = await this.db.update(users).set({ studentRewardsVerified: x.studentRewardsVerified }).where(eq(users.id, user.id)).returning();
    }
    if (x.swiggyToken && swiggyEnabled()) await this.swiggyAuth.adoptHostToken(user.id, x.swiggyToken);
    return this.auth.session(user, { isNew, via: 'swiggy' });
  }

  /**
   * What Swiggy Pay must charge for a checkout. Swiggy's backend reads this instead of trusting
   * the amount the app passed along, and checks that the payer is the Swiggy user named here.
   */
  async checkout(checkoutId: string) {
    const [pay] = await this.db.select().from(payments).where(eq(payments.providerOrderId, checkoutId));
    if (!pay || pay.provider !== 'swiggy_pay') throw notFound('Checkout');
    const payer = await this.db.query.users.findFirst({ where: eq(users.id, pay.userId) });
    let description = 'Swiggy Bell';
    if (pay.purpose === 'order' && pay.orderId) {
      const o = await this.db.query.orders.findFirst({ where: eq(orders.id, pay.orderId) });
      const r = o && await this.db.query.runs.findFirst({ where: eq(runs.id, o.runId) });
      if (o && r) description = `Swiggy Bell · ${r.name} · bag ${o.bagCode}`;
      // Only an order still waiting for payment may be charged.
      if (o?.status !== 'pending_payment' && pay.status === 'created') return { ...this.view(pay, payer?.swiggyUserId ?? null, description), payable: false };
    } else if (pay.purpose === 'last_bite' && pay.lastBiteId) {
      const l = await this.db.query.lastBiteListings.findFirst({ where: eq(lastBiteListings.id, pay.lastBiteId) });
      description = 'Swiggy Bell · Last-Bite';
      if (l?.status !== 'listed' && pay.status === 'created') return { ...this.view(pay, payer?.swiggyUserId ?? null, description), payable: false };
    }
    return { ...this.view(pay, payer?.swiggyUserId ?? null, description), payable: pay.status === 'created' };
  }

  private view(pay: typeof payments.$inferSelect, swiggyUserId: string | null, description: string) {
    return { checkoutId: pay.providerOrderId, amountPaise: pay.amountPaise, currency: 'INR', status: pay.status, purpose: pay.purpose, swiggyUserId, description };
  }

  /** Swiggy Pay's result. Each event is applied once; a repeat answers `duplicate`. */
  async paymentEvent(e: PaymentEvent) {
    const [pay] = await this.db.select().from(payments).where(eq(payments.providerOrderId, e.checkoutId));
    if (!pay || pay.provider !== 'swiggy_pay') throw notFound('Checkout');
    if (e.type === 'payment.captured' && e.amountPaise !== pay.amountPaise) {
      throw bad('amount_mismatch', `Checkout ${e.checkoutId} is for ${pay.amountPaise} paise, not ${e.amountPaise}.`);
    }
    const inserted = await this.db.insert(paymentWebhookEvents)
      .values({ provider: 'swiggy_pay', eventId: e.eventId, eventType: e.type, payload: e })
      .onConflictDoNothing().returning();
    if (!inserted.length) return { duplicate: true };
    const result = e.type === 'payment.captured'
      ? await this.payments.capture(e.checkoutId, { providerPaymentId: e.paymentId })
      : await this.payments.fail(e.checkoutId);
    await this.db.update(paymentWebhookEvents).set({ status: 'processed', processedAt: this.clock.now() }).where(eq(paymentWebhookEvents.id, inserted[0].id));
    return result;
  }
}
