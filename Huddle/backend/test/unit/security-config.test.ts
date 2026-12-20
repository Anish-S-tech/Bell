/** SEC-01 and SEC-02: development conveniences never switch on outside development. */
import { afterEach, describe, expect, it } from 'vitest';
import { gatewayFromEnv, MockGateway, RazorpayGateway, SwiggyPayGateway } from '../../src/common/gateway';
import { devOtp, isDevelopment } from '../../src/common/env';
import { createHmac } from 'node:crypto';

const env = { ...process.env };
afterEach(() => { process.env = { ...env }; });

describe('SEC-01: payment webhook signatures', () => {
  it('[SEC-01] production without PAYMENT_PROVIDER does not fall back to a simulated gateway', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.PAYMENT_PROVIDER;
    delete process.env.SWIGGY_PLATFORM_URL;
    expect(() => gatewayFromEnv()).toThrow(/SWIGGY_PLATFORM_URL/);
  });

  it('[SEC-01] production Swiggy Pay needs the platform URL and a 32+ character shared secret', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.PAYMENT_PROVIDER;
    process.env.SWIGGY_PLATFORM_URL = 'https://platform.swiggy.example';
    delete process.env.SWIGGY_PLATFORM_SECRET;
    expect(() => gatewayFromEnv()).toThrow(/SWIGGY_PLATFORM_SECRET/);
    process.env.SWIGGY_PLATFORM_SECRET = 'too-short';
    expect(() => gatewayFromEnv()).toThrow(/SWIGGY_PLATFORM_SECRET/);
    process.env.SWIGGY_PLATFORM_SECRET = 'x'.repeat(32);
    expect(gatewayFromEnv()).toBeInstanceOf(SwiggyPayGateway);
  });

  it('[SEC-01] Swiggy Pay never confirms a payment through the generic webhook', () => {
    expect(new SwiggyPayGateway().verifyWebhook()).toBe(false);
  });

  it('[SEC-01] neither does a server with NODE_ENV unset, misspelt or "staging"', () => {
    delete process.env.PAYMENT_PROVIDER;
    for (const v of [undefined, 'prod', 'staging', 'Development']) {
      if (v === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = v;
      expect(() => gatewayFromEnv(), String(v)).toThrow();
    }
  });

  it('Swiggy Pay is the default, simulated on a development server; mock is still available', () => {
    process.env.NODE_ENV = 'development';
    delete process.env.PAYMENT_PROVIDER;
    delete process.env.SWIGGY_PLATFORM_URL;
    expect(gatewayFromEnv()).toBeInstanceOf(SwiggyPayGateway);
    process.env.PAYMENT_PROVIDER = 'mock';
    expect(gatewayFromEnv()).toBeInstanceOf(MockGateway);
  });

  it('an unknown PAYMENT_PROVIDER is refused', () => {
    process.env.NODE_ENV = 'development';
    process.env.PAYMENT_PROVIDER = 'paypal';
    expect(() => gatewayFromEnv()).toThrow(/Unknown PAYMENT_PROVIDER/);
  });

  it('[SEC-01] the mock gateway rejects every webhook', () => {
    const g: { verifyWebhook(body: Buffer, sig?: string): boolean } = new MockGateway();
    expect(g.verifyWebhook(Buffer.from('{"event":"payment.captured"}'), undefined)).toBe(false);
  });

  it('Razorpay gateway accepts only a correct HMAC signature', () => {
    const g = new RazorpayGateway('key', 'secret', 'whsec');
    const body = Buffer.from('{"event":"payment.captured"}');
    const good = createHmac('sha256', 'whsec').update(body).digest('hex');
    expect(g.verifyWebhook(body, good)).toBe(true);
    expect(g.verifyWebhook(body, undefined)).toBe(false);
    expect(g.verifyWebhook(body, good.replace(/.$/, (c) => (c === '0' ? '1' : '0')))).toBe(false);
    expect(g.verifyWebhook(body, 'short')).toBe(false);
  });

  it('Razorpay mode refuses to start without its keys', () => {
    process.env.PAYMENT_PROVIDER = 'razorpay';
    delete process.env.RAZORPAY_KEY_ID;
    expect(() => gatewayFromEnv()).toThrow(/Razorpay keys missing/);
  });
});

describe('SEC-02: the fixed login code', () => {
  it('is 123456 only when NODE_ENV is development or test', () => {
    process.env.NODE_ENV = 'development';
    expect(devOtp()).toBe('123456');
    process.env.NODE_ENV = 'test';
    expect(devOtp()).toBe('123456');
  });
  it('is off when NODE_ENV is unset, production, staging or misspelt', () => {
    for (const v of [undefined, '', 'production', 'staging', 'dev', 'Development']) {
      if (v === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = v;
      expect(isDevelopment(), String(v)).toBe(false);
      expect(devOtp(), String(v)).toBeNull();
    }
  });
});

describe('development clock shift (BELL_CLOCK_SHIFT_MIN)', () => {
  it('shifts business time only in development', async () => {
    const { clockShiftMs } = await import('../../src/common/tokens');
    process.env.BELL_CLOCK_SHIFT_MIN = '-150';
    process.env.NODE_ENV = 'development';
    expect(clockShiftMs()).toBe(-150 * 60_000);
    for (const v of ['production', 'staging', undefined]) {
      if (v === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = v;
      expect(clockShiftMs(), String(v)).toBe(0);
    }
    process.env.NODE_ENV = 'development';
    process.env.BELL_CLOCK_SHIFT_MIN = 'abc';
    expect(clockShiftMs()).toBe(0);
    delete process.env.BELL_CLOCK_SHIFT_MIN;
  });
});
