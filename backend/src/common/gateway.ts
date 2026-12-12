import { createHmac, timingSafeEqual } from 'crypto';
import { randomCode } from '../domain/codes';

export interface GatewayOrder { provider: string; providerOrderId: string; amountPaise: number; checkout: Record<string, unknown> }

/** Payment rails. Bell is prepaid on licensed UPI or wallet rails only (SYS-002). */
export interface PaymentGateway {
  name: string;
  createOrder(amountPaise: number, receipt: string): Promise<GatewayOrder>;
  refund(providerPaymentId: string, amountPaise: number): Promise<{ providerRefundId: string }>;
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
  async refund() { return { providerRefundId: `mock_rfnd_${randomCode(10)}` }; }
  verifyWebhook() { return true; }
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

export function gatewayFromEnv(): PaymentGateway {
  if (process.env.PAYMENT_PROVIDER === 'razorpay') {
    const { RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET } = process.env;
    if (!RAZORPAY_KEY_ID || !RAZORPAY_KEY_SECRET || !RAZORPAY_WEBHOOK_SECRET) throw new Error('Razorpay keys missing in .env');
    return new RazorpayGateway(RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET);
  }
  return new MockGateway();
}
