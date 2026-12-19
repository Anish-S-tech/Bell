/** Bell inside the Swiggy app: the signed server-to-server contract and order-history mapping. */
import { afterEach, describe, expect, it } from 'vitest';
import { platformSecret, sign, signedHeaders, SIGNATURE_HEADER, TIMESTAMP_HEADER, verifySigned } from '../../src/integration/platform';
import { swiggyOrderStatus } from '../../src/integration/platform-sync.service';
import { SwiggyPayGateway } from '../../src/common/gateway';

const env = { ...process.env };
afterEach(() => { process.env = { ...env }; });

const SECRET = 'k'.repeat(40);
const NOW = 1_800_000_000_000;
const signedReq = (method: string, path: string, body: string, at = NOW) => {
  const h = signedHeaders(method, path, body, SECRET, at);
  return { signature: h[SIGNATURE_HEADER], timestamp: h[TIMESTAMP_HEADER] };
};

describe('request signing (both directions)', () => {
  const body = '{"swiggyUserId":"u1","phone":"9000010001"}';

  it('accepts a correctly signed request', () => {
    expect(verifySigned(signedReq('POST', '/integration/v1/session', body), 'POST', '/integration/v1/session', body, SECRET, NOW)).toEqual({ ok: true });
  });

  it('refuses a changed body, path, method or secret', () => {
    const h = signedReq('POST', '/integration/v1/session', body);
    expect(verifySigned(h, 'POST', '/integration/v1/session', body.replace('u1', 'u2'), SECRET, NOW)).toEqual({ ok: false, reason: 'mismatch' });
    expect(verifySigned(h, 'POST', '/integration/v1/payments', body, SECRET, NOW)).toEqual({ ok: false, reason: 'mismatch' });
    expect(verifySigned(h, 'PUT', '/integration/v1/session', body, SECRET, NOW)).toEqual({ ok: false, reason: 'mismatch' });
    expect(verifySigned(h, 'POST', '/integration/v1/session', body, 'z'.repeat(40), NOW)).toEqual({ ok: false, reason: 'mismatch' });
  });

  it('signs the query string, so a checkout id cannot be swapped', () => {
    const h = signedReq('GET', '/integration/v1/checkouts/sbp_AAAA1111', '');
    expect(verifySigned(h, 'GET', '/integration/v1/checkouts/sbp_BBBB2222', '', SECRET, NOW).ok).toBe(false);
  });

  it('refuses a replay more than five minutes old, or from the future', () => {
    const h = signedReq('POST', '/x', body, NOW - 6 * 60_000);
    expect(verifySigned(h, 'POST', '/x', body, SECRET, NOW)).toEqual({ ok: false, reason: 'stale' });
    const f = signedReq('POST', '/x', body, NOW + 6 * 60_000);
    expect(verifySigned(f, 'POST', '/x', body, SECRET, NOW)).toEqual({ ok: false, reason: 'stale' });
    expect(verifySigned(signedReq('POST', '/x', body, NOW - 4 * 60_000), 'POST', '/x', body, SECRET, NOW).ok).toBe(true);
  });

  it('refuses missing or malformed headers', () => {
    expect(verifySigned({}, 'POST', '/x', body, SECRET, NOW)).toEqual({ ok: false, reason: 'missing' });
    expect(verifySigned({ signature: 'abc', timestamp: String(NOW / 1000) }, 'POST', '/x', body, SECRET, NOW)).toEqual({ ok: false, reason: 'missing' });
    const ts = String(NOW / 1000);
    expect(verifySigned({ signature: sign(SECRET, ts, 'POST', '/x', body), timestamp: ts }, 'POST', '/x', body, SECRET, NOW).ok).toBe(true);
  });
});

describe('the shared secret', () => {
  it('has a development fallback only in development', () => {
    delete process.env.SWIGGY_PLATFORM_SECRET;
    process.env.NODE_ENV = 'development';
    expect(platformSecret().length).toBeGreaterThan(0);
    for (const v of ['production', 'staging', undefined]) {
      if (v === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = v;
      expect(() => platformSecret(), String(v)).toThrow(/SWIGGY_PLATFORM_SECRET/);
    }
  });
});

describe('Swiggy Pay checkouts', () => {
  it('hands the app only a checkout id and the amount, marked simulated without the platform', async () => {
    process.env.NODE_ENV = 'development';
    delete process.env.SWIGGY_PLATFORM_URL;
    const g = await new SwiggyPayGateway().createOrder(12_300, 'RUB-2MS');
    expect(g.provider).toBe('swiggy_pay');
    expect(g.providerOrderId).toMatch(/^sbp_[A-Za-z0-9]{16}$/);
    expect(g.checkout).toEqual({ kind: 'swiggy_pay', checkoutId: g.providerOrderId, amountPaise: 12_300, receipt: 'RUB-2MS', simulated: true });
  });
});

describe("Swiggy's Orders tab", () => {
  it('maps every Bell order status a paid order can have', () => {
    expect(swiggyOrderStatus('open')).toBe('confirmed');
    expect(swiggyOrderStatus('locked')).toBe('preparing');
    expect(swiggyOrderStatus('packed')).toBe('preparing');
    expect(swiggyOrderStatus('in_transit')).toBe('on_the_way');
    expect(swiggyOrderStatus('at_handover')).toBe('ready_for_pickup');
    expect(swiggyOrderStatus('collected')).toBe('collected');
    expect(swiggyOrderStatus('last_bite')).toBe('not_collected');
    expect(swiggyOrderStatus('refunded')).toBe('refunded');
    expect(swiggyOrderStatus('expired')).toBe('refunded');
  });
});
