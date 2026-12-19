/**
 * Bell inside the Swiggy app: the server-to-server contract with Swiggy's platform.
 *
 * Bell is a feature of the Swiggy app, not an app of its own. Swiggy owns the person's identity,
 * their payment, their order history and their notifications; Bell owns campus runs (batching,
 * desks, bag codes, Last-Bite, college reports). The two backends talk over four signed calls:
 *
 *   Swiggy -> Bell   POST /integration/v1/session          a Swiggy session becomes a Bell session
 *   Swiggy -> Bell   GET  /integration/v1/checkouts/:id    the amount to charge, read by Swiggy Pay
 *   Swiggy -> Bell   POST /integration/v1/payments         Swiggy Pay captured / failed / refunded
 *   Bell -> Swiggy   POST {SWIGGY_PLATFORM_URL}/bell/v1/…  order history, push, refunds
 *
 * Every call in both directions is signed the same way, with one shared secret:
 *   X-Bell-Timestamp: unix seconds
 *   X-Bell-Signature: hex HMAC-SHA256 of `${timestamp}\n${METHOD}\n${path with query}\n${raw body}`
 * A request more than five minutes off is refused, so a captured request cannot be replayed later.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { isDevelopment } from '../common/env';

export const SIGNATURE_HEADER = 'x-bell-signature';
export const TIMESTAMP_HEADER = 'x-bell-timestamp';
const MAX_SKEW_SEC = 5 * 60;
const DEV_SECRET = 'dev-only-swiggy-platform-secret';

/** The secret Swiggy and Bell share. Required outside development. */
export function platformSecret(): string {
  const s = process.env.SWIGGY_PLATFORM_SECRET?.trim();
  if (s && s.length >= 32) return s;
  if (isDevelopment()) return s || DEV_SECRET;
  throw new Error('Set SWIGGY_PLATFORM_SECRET (32+ characters), shared with Swiggy, to run Bell inside the Swiggy app.');
}

/** Swiggy's platform API for Bell (order history, push, refunds), or null to log the calls instead (development). */
export function platformUrl(): URL | null {
  const raw = process.env.SWIGGY_PLATFORM_URL?.trim();
  return raw ? new URL(raw.replace(/\/$/, '')) : null;
}

export function sign(secret: string, timestamp: string, method: string, path: string, body: string): string {
  return createHmac('sha256', secret).update(`${timestamp}\n${method.toUpperCase()}\n${path}\n${body}`).digest('hex');
}

/** Headers for a signed request. */
export function signedHeaders(method: string, path: string, body: string, secret = platformSecret(), now = Date.now()): Record<string, string> {
  const ts = String(Math.floor(now / 1000));
  return { [TIMESTAMP_HEADER]: ts, [SIGNATURE_HEADER]: sign(secret, ts, method, path, body) };
}

export type VerifyResult = { ok: true } | { ok: false; reason: 'missing' | 'stale' | 'mismatch' };

/** Checks a signed request. `path` must include the query string exactly as sent. */
export function verifySigned(
  h: { signature?: string | string[]; timestamp?: string | string[] }, method: string, path: string, body: string,
  secret = platformSecret(), now = Date.now(),
): VerifyResult {
  const sig = Array.isArray(h.signature) ? h.signature[0] : h.signature;
  const ts = Array.isArray(h.timestamp) ? h.timestamp[0] : h.timestamp;
  if (!sig || !ts || !/^\d{9,12}$/.test(ts) || !/^[0-9a-f]{64}$/i.test(sig)) return { ok: false, reason: 'missing' };
  if (Math.abs(now / 1000 - Number(ts)) > MAX_SKEW_SEC) return { ok: false, reason: 'stale' };
  const want = Buffer.from(sign(secret, ts, method, path, body), 'hex');
  const got = Buffer.from(sig, 'hex');
  return want.length === got.length && timingSafeEqual(want, got) ? { ok: true } : { ok: false, reason: 'mismatch' };
}

/**
 * Bell's calls to Swiggy's platform. Without SWIGGY_PLATFORM_URL (development), each call is
 * printed instead of sent and counts as delivered, the same way messages are without keys.
 */
@Injectable()
export class PlatformClient {
  private log = new Logger('SwiggyPlatform');
  /** The seed replays history without printing thousands of calls. */
  silent = false;

  get connected() { return !!platformUrl(); }

  async post<T = unknown>(path: `/bell/v1/${string}`, payload: unknown): Promise<T | null> {
    const base = platformUrl();
    const body = JSON.stringify(payload);
    if (!base) {
      if (!this.silent) this.log.log(`[not sent: SWIGGY_PLATFORM_URL unset] POST ${path} ${body.length > 400 ? `${body.slice(0, 400)}…` : body}`);
      return null;
    }
    const url = new URL(`${base.pathname.replace(/\/$/, '')}${path}`, base);
    const res = await fetch(url, {
      method: 'POST', body, signal: AbortSignal.timeout(10_000),
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...signedHeaders('POST', url.pathname + url.search, body) },
    });
    if (!res.ok) throw new Error(`Swiggy platform ${path} answered ${res.status}`);
    const text = await res.text();
    return (text ? JSON.parse(text) : null) as T;
  }
}
