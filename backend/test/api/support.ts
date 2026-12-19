/**
 * Helpers for API tests. They run against a live, seeded API (API_URL, default
 * http://localhost:3100) in development mode with the mock payment gateway.
 * Seeded ids change on every seed, so everything is looked up by name.
 */
export const API = process.env.API_URL ?? 'http://localhost:3100';

export interface Res<T = any> { status: number; body: T }

export async function call<T = any>(method: string, path: string, opts: { token?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<Res<T>> {
  const res = await fetch(API + path, {
    method,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}), ...opts.headers },
    body: opts.body === undefined ? undefined : typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body),
  });
  const text = await res.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: res.status, body };
}

/**
 * Each phone may request 3 codes per 10 minutes, so sessions are cached in memory and in a
 * temp file (per API_URL) and reused across runs while the server still accepts them.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const CACHE = join(tmpdir(), `bell-test-sessions-${API.replace(/\W+/g, '_')}.json`);
const sessions = new Map<string, any>(existsSync(CACHE) ? Object.entries(JSON.parse(readFileSync(CACHE, 'utf8'))) : []);
const saveSessions = () => writeFileSync(CACHE, JSON.stringify(Object.fromEntries(sessions)));
export async function login(phone: string, name?: string) {
  const cached = sessions.get(phone);
  if (cached && (await call('GET', '/me', { token: cached.token })).status === 200) return cached;
  const r = await call('POST', '/auth/otp/request', { body: { phone } });
  if (r.status !== 201) throw new Error(`OTP request for ${phone} -> ${r.status} ${JSON.stringify(r.body)}`);
  const v = await call('POST', '/auth/otp/verify', { body: { phone, code: r.body.devCode ?? '123456', ...(name ? { name } : {}) } });
  if (v.status !== 201) throw new Error(`OTP verify for ${phone} -> ${v.status} ${JSON.stringify(v.body)}`);
  sessions.set(phone, v.body);
  saveSessions();
  return v.body;
}

/** A phone number nobody has used, so tests never hit another run's rate limit. */
export function freshPhone(): string {
  return `97${String(Date.now()).slice(-5)}${String(Math.floor(Math.random() * 1000)).padStart(3, '0')}`;
}

export async function world() {
  const campuses = (await call('GET', '/campuses')).body as any[];
  const chn = campuses.find((c) => c.code === 'KIT-CHN');
  const pdk = campuses.find((c) => c.code === 'TCE-PDK');
  const chnProfile = (await call('GET', `/campuses/${chn.id}`)).body;
  const pdkProfile = (await call('GET', `/campuses/${pdk.id}`)).body;
  const point = (profile: any, name: string) => profile.pickupPoints.find((p: any) => p.name === name);
  const runs = (await call('GET', `/campuses/${chn.id}/runs`)).body as any[];
  // The hostel-desk run taking orders now: the Night run (7–9 PM IST), else the Exam late run
  // (exam week, until 11 PM). Tests pick dishes by role, so either run works.
  const openL2 = runs.filter((r) => r.lane === 'L2' && r.canOrder && !r.womenOnly);
  const nightRun = openL2.find((r) => r.name === 'Night run') ?? openL2[0];
  const closedRun = runs.find((r) => ['locked', 'dispatched', 'ready', 'closed'].includes(r.status));
  const nightDetail = nightRun ? (await call('GET', `/runs/${nightRun.id}`)).body : null;
  const menu: any[] = (nightDetail?.menu ?? []).filter((m: any) => !m.unavailable);
  const item = (name: string) => menu.find((m: any) => m.name === name);
  const mains = menu.filter((m) => m.kitchenType !== 'instamart');
  // The main test dish: Egg bhurji bowl on the Night run, else the cheapest main of ₹40 or more.
  const dish = item('Egg bhurji bowl') ?? [...mains].filter((m) => m.pricePaise >= 4000 && m.temperature !== 'frozen').sort((a, b) => a.pricePaise - b.pricePaise)[0];
  const roles = {
    dishName: dish?.name as string | undefined,
    otherKitchenItem: mains.find((m) => dish && m.kitchenId !== dish.kitchenId && m.temperature !== 'frozen')?.name as string | undefined,
    instamartItem: menu.find((m) => m.kitchenType === 'instamart')?.name as string | undefined,
    smallItem: mains.find((m) => m.pricePaise < 4000)?.name as string | undefined,
    frozenItem: mains.find((m) => m.temperature === 'frozen')?.name as string | undefined,
  };
  return {
    chn, pdk, chnProfile, pdkProfile, nightRun, closedRun, nightDetail, item, ...roles,
    points: {
      cauvery: point(chnProfile, 'Cauvery Hostel desk'),
      vaigai: point(chnProfile, 'Vaigai Hostel desk'),
      warden: point(chnProfile, 'Tamirabarani warden desk'),
      canteen: point(chnProfile, 'Canteen express shelf'),
      pdkGate: point(pdkProfile, 'College Gate desk'),
    },
  };
}

/** Seeded joining rules (seed/data.ts): Kaveri joins by college email, Thenmozhi by code. */
export const CHN_DOMAIN = 'kaveri.test';
export const PDK_CODE = 'THENMOZHI26';
/** The email code is fixed in development, like the login OTP. */
export const DEV_EMAIL_CODE = '123456';

/** Join a college by verifying a college email (send the code, then check it). */
export async function joinByEmail(token: string, campusId: string, email: string, defaultHandoverPointId?: string) {
  const sent = await call('POST', '/me/college/email', { token, body: { campusId, email, consent: true } });
  if (sent.status !== 201) return sent;
  return call('POST', '/me/college/verify', { token, body: { campusId, email, code: DEV_EMAIL_CODE, ...(defaultHandoverPointId ? { defaultHandoverPointId } : {}) } });
}

/** A brand-new user on the Chennai campus, verified by college email, with the Cauvery desk saved. */
export async function newStudent(w: Awaited<ReturnType<typeof world>>, name = 'API Test Student') {
  const s = await login(freshPhone(), name);
  const r = await joinByEmail(s.token, w.chn.id, `t${s.user.phone}@${CHN_DOMAIN}`, w.points.cauvery.id);
  if (r.status !== 201) throw new Error(`join by email -> ${r.status} ${JSON.stringify(r.body)}`);
  return s as { token: string; user: { id: string; phone: string } };
}

export const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
