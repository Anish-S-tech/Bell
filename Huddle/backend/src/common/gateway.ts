import { createHmac, timingSafeEqual } from 'crypto';
import { randomCode } from '../domain/codes';
import { isDevelopment } from './env';
import { PlatformClient, platformSecret, platformUrl } from '../integration/platform';

export interface GatewayOrder { provider: string; providerOrderId: string; amountPaise: number; checkout: Record<string, unknown> }

/** Payment rails. Bell is prepaid on licensed UPI or wallet rails only (SYS-002). */
export interface PaymentGateway {
  name: string;
  createOrder(amountPaise: number, receipt: string): Promise<GatewayOrder>;
  /** Checkout details for a payment order created earlier, so the app can pay it later (e.g. an order placed over MCP). */
  resume(providerOrderId: string, amountPaise: number, receipt: string): GatewayOrder;
  /** `idempotencyKey` (Bell's refund id) lets the rail drop a retried refund. */
  refund(providerPaymentId: string, amountPaise: number, idempotencyKey?: string): Promise<{ providerRefundId: string }>;
  verifyWebhook(rawBody: Buffer, signature: string | undefined): boolean;
}

/** No network. Payments are confirmed by calling POST /payments/mock/:id/succeed (development only). */
export class MockGateway implements PaymentGateway {
  name = 'mock';
  async createOrder(amountPaise: number, receipt: string): Promise<GatewayOrder> {
    const providerOrderId = `mock_order_${randomCode(12)}`;
    return {
      provider: this.name, providerOrderId, amountPaise,
      checkout: { receipt, upiIntent: `upi://pay?pa=bell@mock&am=${(amountPaise / 100).toFixed(2)}&tn=${receipt}`, confirmUrl: `/payments/mock/${providerOrderId}/succeed` },
    };
  }
  resume(providerOrderId: string, amountPaise: number, receipt: string): GatewayOrder {
    return {
      provider: this.name, providerOrderId, amountPaise,
      checkout: { receipt, upiIntent: `upi://pay?pa=bell@mock&am=${(amountPaise / 100).toFixed(2)}&tn=${receipt}`, confirmUrl: `/payments/mock/${providerOrderId}/succeed` },
    };
  }
  async refund() { return { providerRefundId: `mock_rfnd_${randomCode(10)}` }; }
  /** The mock never receives webhooks (payments are confirmed through /payments/mock), so it accepts none. */
  verifyWebhook(_rawBody: Buffer, _signature: string | undefined) { return false; }
}

export class RazorpayGateway implements PaymentGateway {
  name = 'razorpay';
  constructor(private keyId: string, private keySecret: string, private webhookSecret: string) {}

  private async call(path: string, body: object) {
    const res = await fetch(`https://api.razorpay.com/v1${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Basic ${Buffer.from(`${this.keyId}:${this.keySecret}`).toString('base64')}` },
      body: JSON.stringify(body),
    });
    const json: any = await res.json();
    if (!res.ok) throw new Error(`Razorpay ${path} failed: ${json?.error?.description ?? res.status}`);
    return json;
  }

  async createOrder(amountPaise: number, receipt: string): Promise<GatewayOrder> {
    const o = await this.call('/orders', { amount: amountPaise, currency: 'INR', receipt, payment_capture: 1 });
    return { provider: this.name, providerOrderId: o.id, amountPaise, checkout: { key: this.keyId, order_id: o.id, amount: amountPaise, currency: 'INR' } };
  }

  resume(providerOrderId: string, amountPaise: number): GatewayOrder {
    return { provider: this.name, providerOrderId, amountPaise, checkout: { key: this.keyId, order_id: providerOrderId, amount: amountPaise, currency: 'INR' } };
  }

  async refund(providerPaymentId: string, amountPaise: number) {
    const r = await this.call(`/payments/${providerPaymentId}/refund`, { amount: amountPaise });
    return { providerRefundId: r.id as string };
  }

  verifyWebhook(rawBody: Buffer, signature: string | undefined): boolean {
    if (!signature) return false;
    const expected = createHmac('sha256', this.webhookSecret).update(rawBody).digest('hex');
    const a = Buffer.from(expected); const b = Buffer.from(signature);
    return a.length === b.length && timingSafeEqual(a, b);
  }
}

/**
 * Swiggy Pay: the default, because Bell is a feature of the Swiggy app. The person pays with
 * whatever they already use in Swiggy (Swiggy Money, saved UPI, cards); Bell never sees it.
 *
 *  1. Bell creates a checkout id for the amount (here) and the app hands only that id to the
 *     Swiggy app over the bridge (`checkout` event).
 *  2. Swiggy's backend reads the authoritative amount from Bell (GET /integration/v1/checkouts/:id,
 *     signed), so a tampered app cannot change what is charged, and runs Swiggy's own checkout.
 *  3. Swiggy's backend tells Bell the result (POST /integration/v1/payments, signed). Only that
 *     call marks an order paid; the app's `checkout-result` message only updates the screen.
 *
 * Without SWIGGY_PLATFORM_URL (development) the checkout is simulated: the host preview, or the
 * development pay sheet, completes it through POST /payments/mock/:id/succeed.
 */
export class SwiggyPayGateway implements PaymentGateway {
  name = 'swiggy_pay';
  constructor(private platform = new PlatformClient()) {}

  private order(providerOrderId: string, amountPaise: number, receipt: string): GatewayOrder {
    return {
      provider: this.name, providerOrderId, amountPaise,
      checkout: { kind: 'swiggy_pay', checkoutId: providerOrderId, amountPaise, receipt, simulated: !platformUrl() },
    };
  }
  async createOrder(amountPaise: number, receipt: string) { return this.order(`sbp_${randomCode(16)}`, amountPaise, receipt); }
  resume(providerOrderId: string, amountPaise: number, receipt: string) { return this.order(providerOrderId, amountPaise, receipt); }

  async refund(providerPaymentId: string, amountPaise: number, idempotencyKey?: string) {
    const r = await this.platform.post<{ refundId?: string }>('/bell/v1/refunds', { paymentId: providerPaymentId, amountPaise, idempotencyKey });
    return { providerRefundId: r?.refundId ?? `swiggy_rfnd_${randomCode(10)}` };
  }
  /** Swiggy Pay results arrive signed at /integration/v1/payments, never at the generic webhook. */
  verifyWebhook() { return false; }
}

export function gatewayFromEnv(): PaymentGateway {
  const provider = process.env.PAYMENT_PROVIDER?.trim() || 'swiggy_pay';
  if (provider === 'swiggy_pay') {
    if (!isDevelopment() && !platformUrl()) {
      throw new Error('Swiggy Pay needs SWIGGY_PLATFORM_URL and SWIGGY_PLATFORM_SECRET outside development (NODE_ENV=development simulates it).');
    }
    platformSecret(); // throws outside development when the shared secret is missing
    return new SwiggyPayGateway();
  }
  if (provider === 'razorpay') {
    const { RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET } = process.env;
    if (!RAZORPAY_KEY_ID || !RAZORPAY_KEY_SECRET || !RAZORPAY_WEBHOOK_SECRET) throw new Error('Razorpay keys missing in .env');
    return new RazorpayGateway(RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET);
  }
  if (provider !== 'mock') {
    throw new Error(`Unknown PAYMENT_PROVIDER "${provider}": use "swiggy_pay" (default), "razorpay", or "mock" in development`);
  }
  // Mock payments confirm without real money, so they run only on a development server.
  if (!isDevelopment()) throw new Error('Mock payments need NODE_ENV=development. Use PAYMENT_PROVIDER=swiggy_pay with the Swiggy platform settings.');
  return new MockGateway();
}
