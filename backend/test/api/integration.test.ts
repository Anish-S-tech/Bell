/**
 * Bell inside the Swiggy app: the signed server-to-server contract, end to end against a
 * running API in development mode (same setup as api.test.ts). The server and these tests
 * must share SWIGGY_PLATFORM_SECRET; leave it unset on both to use the development secret.
 * Payment tests need the default Swiggy Pay rail (PAYMENT_PROVIDER unset or swiggy_pay) and a
 * hostel-desk run taking orders; they are skipped otherwise.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { API, call, CHN_DOMAIN, freshPhone, joinByEmail, world } from './support';
import { signedHeaders } from '../../src/integration/platform';

let w: Awaited<ReturnType<typeof world>>;
beforeAll(async () => { w = await world(); });

/** A call as Swiggy's backend would make it. */
async function signed(method: 'GET' | 'POST', path: string, body?: unknown, opts: { secret?: string; at?: number } = {}) {
  const raw = body === undefined ? '' : JSON.stringify(body);
  const headers = signedHeaders(method, path, raw, opts.secret, opts.at);
  return call(method, path, { body: body === undefined ? undefined : raw, headers });
}
const swiggyId = () => `sw-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

describe('session exchange (Swiggy session → Bell session)', () => {
  it('creates a Swiggy customer once and finds them again by Swiggy id', async () => {
    const id = swiggyId(); const phone = freshPhone();
    const a = await signed('POST', '/integration/v1/session', { swiggyUserId: id, phone, name: 'Swiggy Customer' });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    expect(a.body.isNew).toBe(true);
    expect(a.body.needsLocation).toBe(true);
    expect(a.body.expiresIn).toBe(12 * 3600);
    const me = await call('GET', '/me', { token: a.body.token });
    expect(me.status).toBe(200);
    expect(me.body.name).toBe('Swiggy Customer');

    const b = await signed('POST', '/integration/v1/session', { swiggyUserId: id, phone, name: 'Renamed In Swiggy' });
    expect(b.body.isNew).toBe(false);
    expect(b.body.user.id).toBe(a.body.user.id);
    expect(b.body.user.name).toBe('Renamed In Swiggy');
  });

  it('keeps an existing Bell account (same phone) and its college when it moves into Swiggy', async () => {
    const phone = freshPhone();
    const dev = await call('POST', '/auth/otp/request', { body: { phone } });
    const v = await call('POST', '/auth/otp/verify', { body: { phone, code: dev.body.devCode } });
    await joinByEmail(v.body.token, w.chn.id, `t${phone}@${CHN_DOMAIN}`, w.points.cauvery.id);
    const s = await signed('POST', '/integration/v1/session', { swiggyUserId: swiggyId(), phone });
    expect(s.status).toBe(201);
    expect(s.body.user.id).toBe(v.body.user.id);
    expect(s.body.needsLocation).toBe(false);
  });

  it('refuses a second Swiggy account claiming a phone already linked to another', async () => {
    const phone = freshPhone();
    expect((await signed('POST', '/integration/v1/session', { swiggyUserId: swiggyId(), phone })).status).toBe(201);
    const r = await signed('POST', '/integration/v1/session', { swiggyUserId: swiggyId(), phone });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('phone_in_use');
  });

  it('[SEC] refuses unsigned, wrongly signed and replayed requests', async () => {
    const body = { swiggyUserId: swiggyId(), phone: freshPhone() };
    expect((await call('POST', '/integration/v1/session', { body })).status).toBe(401);
    expect((await signed('POST', '/integration/v1/session', body, { secret: 'not-the-secret-'.repeat(3) })).status).toBe(401);
    expect((await signed('POST', '/integration/v1/session', body, { at: Date.now() - 10 * 60_000 })).status).toBe(401);
    // Signed for one body, sent with another.
    const raw = JSON.stringify(body);
    const headers = signedHeaders('POST', '/integration/v1/session', raw);
    const swapped = await call('POST', '/integration/v1/session', { body: JSON.stringify({ ...body, phone: freshPhone() }), headers });
    expect(swapped.status).toBe(401);
  });

  it('a Swiggy session cannot disconnect or re-link the Swiggy account it came with', async () => {
    const s = await signed('POST', '/integration/v1/session', { swiggyUserId: swiggyId(), phone: freshPhone() });
    expect((await call('DELETE', '/me/swiggy', { token: s.body.token })).body.code).toBe('swiggy_managed');
    expect((await call('POST', '/me/swiggy/link', { token: s.body.token, body: {} })).body.code).toBe('swiggy_managed');
  });

  it('the app can read how to behave inside Swiggy', async () => {
    const c = await call('GET', '/integration/v1/config');
    expect(c.body.platform).toBe('swiggy');
    expect(c.body.customerSignIn).toContain('swiggy');
  });
});

describe('Swiggy Pay', () => {
  let ctx: { token: string; checkoutId: string; amountPaise: number; orderId: string } | null = null;

  beforeAll(async () => {
    if (!w.nightRun || !w.dishName) return;
    const phone = freshPhone();
    const s = await signed('POST', '/integration/v1/session', { swiggyUserId: swiggyId(), phone, name: 'Swiggy Payer' });
    await joinByEmail(s.body.token, w.chn.id, `t${phone}@${CHN_DOMAIN}`, w.points.cauvery.id);
    const it0 = w.item(w.dishName);
    const o = await call('POST', '/orders', { token: s.body.token, body: { runId: w.nightRun.id, items: [{ menuItemId: it0.menuItemId ?? it0.id, quantity: 1 }] } });
    if (o.status !== 201 || o.body.payment.provider !== 'swiggy_pay') return;
    ctx = { token: s.body.token, checkoutId: o.body.payment.checkout.checkoutId, amountPaise: o.body.payment.amountPaise, orderId: o.body.order.id };
  });
  const need = () => { if (!ctx) throw new Error(`Needs the Swiggy Pay rail and a hostel-desk run taking orders (${API}).`); return ctx; };

  it("Swiggy reads the amount from Bell, not from the app", async () => {
    const c = need();
    const r = await signed('GET', `/integration/v1/checkouts/${c.checkoutId}`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ checkoutId: c.checkoutId, amountPaise: c.amountPaise, currency: 'INR', status: 'created', payable: true });
    expect(r.body.swiggyUserId).toMatch(/^sw-/);
    expect((await call('GET', `/integration/v1/checkouts/${c.checkoutId}`)).status).toBe(401);
  });

  it('refuses a capture for the wrong amount', async () => {
    const c = need();
    const r = await signed('POST', '/integration/v1/payments', { eventId: `evt-${swiggyId()}`, type: 'payment.captured', checkoutId: c.checkoutId, paymentId: 'swp_1', amountPaise: c.amountPaise - 100 });
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('amount_mismatch');
    expect((await call('GET', `/me/orders/${c.orderId}`, { token: c.token })).body.status).toBe('pending_payment');
  });

  it("opens the order on Swiggy's signed capture, once", async () => {
    const c = need();
    const ev = { eventId: `evt-${swiggyId()}`, type: 'payment.captured', checkoutId: c.checkoutId, paymentId: 'swp_2', amountPaise: c.amountPaise };
    const r = await signed('POST', '/integration/v1/payments', ev);
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('captured');
    expect((await signed('POST', '/integration/v1/payments', ev)).body).toEqual({ duplicate: true });
    expect((await call('GET', `/me/orders/${c.orderId}`, { token: c.token })).body.status).toBe('open');
    const after = await signed('GET', `/integration/v1/checkouts/${c.checkoutId}`);
    expect(after.body).toMatchObject({ status: 'captured', payable: false });
  });
});
