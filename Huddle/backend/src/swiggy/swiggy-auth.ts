/**
 * Bell as an OAuth client of Swiggy's MCP servers, on each student's own Swiggy account.
 *
 * Swiggy's rules (mcp.swiggy.com/builders): OAuth 2.1 with PKCE (S256), dynamic client
 * registration at /auth/register, JSON bodies at /auth/token, access tokens of 5 days, refresh
 * tokens that rotate on every use (persist the new one) and stop working once the access token
 * has expired, so Bell renews well before that. invalid_grant means sign in again. Signing out
 * is POST /auth/logout with the access token.
 * The student signs in with their Swiggy phone + OTP on Swiggy's own page; Bell never sees it.
 *
 * Kept: Bell's client id per (server, redirect URI), and each student's tokens, AES-256-GCM
 * encrypted. The PKCE verifier travels inside the signed, encrypted `state`, so nothing is
 * kept for a sign-in that is never finished.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { eq } from 'drizzle-orm';
import type { Db } from '../db/client';
import { swiggyClients, swiggyLinks } from '../db/schema';
import { DB } from '../common/tokens';
import { bad, unavailable } from '../common/errors';
import { publicUrl } from '../mcp/oauth';
import { backoffMs } from './result';

const STATE_AUDIENCE = 'bell-swiggy-link';
/** swiggy_clients row for tokens the Swiggy app hands over with a session (no OAuth client of Bell's own). */
export const HOST_CLIENT_KEY = 'swiggy-app|session-exchange';
const SCOPES = 'mcp:tools';
/** A token with less than this left is not used. */
const MARGIN_MS = 60_000;
/** Renew in the second half of a token's life, at most 2 days before it ends. */
const RENEW_WINDOW_MS = 2 * 86_400_000;
/** After a failed early renewal, keep using the current token this long before trying again. */
const RENEW_PAUSE_MS = 10 * 60_000;

/** Swiggy MCP base (https://mcp.swiggy.com), or null when the feature is off. */
export function swiggyBase(): URL | null {
  const raw = process.env.SWIGGY_MCP_URL?.trim();
  return raw ? new URL(raw.replace(/\/$/, '')) : null;
}
/** Must be registered with Swiggy (exact match). Swiggy whitelists localhost; other hosts: builders@swiggy.in. */
export function swiggyRedirectUri(): string {
  return process.env.SWIGGY_REDIRECT_URI?.trim() || new URL('/swiggy/callback', publicUrl()).href;
}
export const swiggyEnabled = () => !!swiggyBase();

interface AsMetadata { authorization_endpoint: string; token_endpoint: string; registration_endpoint?: string }
interface TokenResponse { access_token: string; refresh_token?: string; expires_in?: number; token_type?: string }

/** Thrown when the student must link (or re-link) their Swiggy account. */
export const relink = () => unavailable('swiggy_not_linked', 'Connect your Swiggy account to see this.');

@Injectable()
export class SwiggyAuth {
  private log = new Logger('Swiggy');
  private meta: AsMetadata | null = null;
  private key: Buffer;
  /** One refresh at a time per user (Swiggy rotates refresh tokens). */
  private renewing = new Map<string, Promise<string>>();
  private renewPaused = new Map<string, number>();

  constructor(@Inject(DB) private db: Db, private jwt: JwtService) {
    const secret = process.env.SWIGGY_TOKEN_KEY || process.env.JWT_SECRET || 'dev-only-secret';
    this.key = createHash('sha256').update(`swiggy-tokens:${secret}`).digest();
  }

  private base(): URL {
    const b = swiggyBase();
    if (!b) throw unavailable('swiggy_off', 'Swiggy is not connected to this Bell server.');
    return b;
  }

  // ---- encryption at rest ----
  seal(plain: string): string {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.key, iv);
    const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    return [iv, c.getAuthTag(), body].map((b) => b.toString('base64url')).join('.');
  }
  open(sealed: string): string {
    const [iv, tag, body] = sealed.split('.').map((s) => Buffer.from(s, 'base64url'));
    const d = createDecipheriv('aes-256-gcm', this.key, iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(body), d.final()]).toString('utf8');
  }

  // ---- discovery and registration ----
  private async metadata(): Promise<AsMetadata> {
    if (this.meta) return this.meta;
    const base = this.base();
    const r = await fetch(new URL('/.well-known/oauth-authorization-server', base), { signal: AbortSignal.timeout(10_000) }).catch(() => null);
    const m = r?.ok ? await r.json() as AsMetadata : null;
    // Swiggy documents these paths; use them if discovery is unavailable.
    if (m?.authorization_endpoint && m.token_endpoint) return (this.meta = m);
    return {
      authorization_endpoint: new URL('/auth/authorize', base).href,
      token_endpoint: new URL('/auth/token', base).href,
      registration_endpoint: new URL('/auth/register', base).href,
    };
  }

  private clientKey() { return `${this.base().origin}|${swiggyRedirectUri()}`; }

  private async clientId(): Promise<string> {
    const key = this.clientKey();
    const [have] = await this.db.select().from(swiggyClients).where(eq(swiggyClients.key, key));
    if (have) return have.clientId;
    const m = await this.metadata();
    if (!m.registration_endpoint) throw unavailable('swiggy_off', 'Swiggy does not accept new apps right now.');
    const r = await fetch(m.registration_endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({
        client_name: 'Swiggy Bell', redirect_uris: [swiggyRedirectUri()], grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'], token_endpoint_auth_method: 'none', scope: SCOPES,
      }),
    });
    if (!r.ok) {
      this.log.warn(`Swiggy client registration failed: ${r.status}`);
      throw unavailable('swiggy_off', 'Swiggy did not accept Bell as an app. Check that the redirect URI is registered with Swiggy.');
    }
    const clientId = (await r.json() as { client_id: string }).client_id;
    await this.db.insert(swiggyClients).values({ key, clientId }).onConflictDoNothing();
    const [row] = await this.db.select().from(swiggyClients).where(eq(swiggyClients.key, key));
    return row.clientId;
  }

  // ---- linking ----
  /** The Swiggy sign-in URL for this student. `returnTo` is a path in Bell's web app. */
  async startLink(userId: string, returnTo: string): Promise<string> {
    if (!/^\/[\w\-/?=&%.]*$/.test(returnTo) || returnTo.startsWith('//')) throw bad('bad_return', 'returnTo must be a path in Bell');
    const [m, clientId] = [await this.metadata(), await this.clientId()];
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const state = await this.jwt.signAsync({ sub: userId, v: this.seal(verifier), rt: returnTo }, { audience: STATE_AUDIENCE, expiresIn: '15m' });
    const url = new URL(m.authorization_endpoint);
    Object.entries({ response_type: 'code', client_id: clientId, redirect_uri: swiggyRedirectUri(), code_challenge: challenge, code_challenge_method: 'S256', state, scope: SCOPES })
      .forEach(([k, v]) => url.searchParams.set(k, v));
    return url.href;
  }

  /** Swiggy redirected back. Returns where to send the browser in Bell's app. */
  async finishLink(q: { code?: string; state?: string; error?: string }): Promise<string> {
    let st: { sub: string; v: string; rt: string };
    try { st = await this.jwt.verifyAsync(q.state ?? '', { audience: STATE_AUDIENCE }); } catch { return '/account?swiggy=expired'; }
    const back = (result: string) => `${st.rt}${st.rt.includes('?') ? '&' : '?'}swiggy=${result}`;
    if (q.error || !q.code) return back(q.error === 'access_denied' ? 'cancelled' : 'failed');
    try {
      const t = await this.tokenRequest({ grant_type: 'authorization_code', code: q.code, code_verifier: this.open(st.v), redirect_uri: swiggyRedirectUri(), client_id: await this.clientId() });
      await this.store(st.sub, t);
      return back('linked');
    } catch (e) {
      this.log.warn(`Swiggy sign-in for a user failed: ${(e as Error).message}`);
      return back('failed');
    }
  }

  /**
   * Bell inside the Swiggy app: Swiggy's backend hands over a token for the person's own Swiggy
   * account with each session exchange, so they never "connect Swiggy". It has no refresh token;
   * when it runs out, the app asks the Swiggy app for a fresh session, which brings a new one.
   */
  async adoptHostToken(userId: string, t: { accessToken: string; expiresIn: number }) {
    await this.db.insert(swiggyClients).values({ key: HOST_CLIENT_KEY, clientId: 'swiggy-app' }).onConflictDoNothing();
    const row = {
      clientKey: HOST_CLIENT_KEY, accessTokenEnc: this.seal(t.accessToken), refreshTokenEnc: null,
      expiresAt: new Date(Date.now() + t.expiresIn * 1000), updatedAt: new Date(),
    };
    await this.db.insert(swiggyLinks).values({ userId, ...row }).onConflictDoUpdate({ target: swiggyLinks.userId, set: row });
  }

  async isLinked(userId: string) {
    const [l] = await this.db.select({ userId: swiggyLinks.userId }).from(swiggyLinks).where(eq(swiggyLinks.userId, userId));
    return !!l;
  }

  private async linkOf(userId: string) {
    const [l] = await this.db.select().from(swiggyLinks).where(eq(swiggyLinks.userId, userId));
    return l;
  }
  /** Drop a link that no longer works. */
  async forget(userId: string) { await this.db.delete(swiggyLinks).where(eq(swiggyLinks.userId, userId)); }

  /** The person disconnected: forget the link and sign Bell out at Swiggy. */
  async unlink(userId: string) {
    const l = await this.linkOf(userId);
    if (!l) return { linked: false };
    await this.forget(userId);
    // A token the Swiggy app handed over is the app's own session, not Bell's to end.
    if (l.clientKey !== HOST_CLIENT_KEY) {
      await fetch(new URL('/auth/logout', this.base()), { method: 'POST', headers: { Authorization: `Bearer ${this.open(l.accessTokenEnc)}` }, signal: AbortSignal.timeout(10_000) })
        .catch(() => this.log.warn('Swiggy sign-out did not answer; its token expires by itself.'));
    }
    return { linked: false };
  }

  /** A working access token for this person, renewed ahead of time when it is getting old. */
  async accessToken(userId: string): Promise<string> {
    const l = await this.linkOf(userId);
    if (!l) throw relink();
    const left = +l.expiresAt - Date.now();
    const usable = left > MARGIN_MS;
    const old = left < Math.min(RENEW_WINDOW_MS, (+l.expiresAt - +l.updatedAt) / 2);
    if (usable && (!old || !l.refreshTokenEnc || (this.renewPaused.get(userId) ?? 0) > Date.now())) return this.open(l.accessTokenEnc);
    try {
      return await this.refresh(userId, l);
    } catch (e) {
      if (!usable) throw e;
      this.renewPaused.set(userId, Date.now() + RENEW_PAUSE_MS);
      return this.open(l.accessTokenEnc);
    }
  }

  /** Swiggy rejected the token of a call that began at `since`: get a new one, unless that has happened already. */
  async renew(userId: string, since: number): Promise<void> {
    const l = await this.linkOf(userId);
    if (!l) throw relink();
    if (+l.updatedAt > since) return;
    await this.refresh(userId, l, true);
  }

  private refresh(userId: string, l: typeof swiggyLinks.$inferSelect, rejected = false): Promise<string> {
    const running = this.renewing.get(userId);
    if (running) return running;
    const p = this.doRefresh(userId, l, rejected).finally(() => this.renewing.delete(userId));
    this.renewing.set(userId, p);
    return p;
  }
  private async doRefresh(userId: string, l: typeof swiggyLinks.$inferSelect, rejected: boolean): Promise<string> {
    const dead = rejected || +l.expiresAt - Date.now() <= MARGIN_MS;
    if (!l.refreshTokenEnc) { if (dead) await this.forget(userId); throw relink(); }
    const refreshToken = this.open(l.refreshTokenEnc);
    try {
      const t = await this.tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: await this.clientId() });
      await this.store(userId, t, refreshToken);
      this.renewPaused.delete(userId);
      return t.access_token;
    } catch (e) {
      if (!(e as { grant?: boolean }).grant) throw unavailable('swiggy_busy', 'Swiggy did not answer. Try again in a minute.');
      // Another Bell server may have renewed it first, which retires the token used here.
      const now = await this.linkOf(userId);
      if (now && +now.updatedAt > +l.updatedAt) return this.open(now.accessTokenEnc);
      if (dead) await this.forget(userId);
      throw relink();
    }
  }

  private async tokenRequest(body: Record<string, string>): Promise<TokenResponse> {
    const m = await this.metadata();
    // Swiggy's token endpoint takes JSON (not form-encoded), and can fail for a moment (500 server_error).
    let r: Response; let json: TokenResponse & { error?: string };
    for (let attempt = 0; ; attempt++) {
      r = await fetch(m.token_endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
      json = await r.json().catch(() => ({})) as typeof json;
      if (r.status < 500 || attempt === 2) break;
      await new Promise((ok) => setTimeout(ok, backoffMs(attempt)));
    }
    if (!r.ok || !json.access_token) {
      const err = new Error(`token ${r.status} ${json.error ?? ''}`) as Error & { grant?: boolean };
      err.grant = json.error === 'invalid_grant' || json.error === 'invalid_client' || r.status === 401 || r.status === 419;
      // Swiggy no longer knows Bell's registration: forget it, so the next link registers again.
      if (json.error === 'invalid_client') await this.db.delete(swiggyClients).where(eq(swiggyClients.key, this.clientKey())).catch(() => undefined);
      throw err;
    }
    return json;
  }

  private async store(userId: string, t: TokenResponse, previousRefresh?: string) {
    const refresh = t.refresh_token ?? previousRefresh ?? null;
    const row = {
      clientKey: this.clientKey(), accessTokenEnc: this.seal(t.access_token), refreshTokenEnc: refresh ? this.seal(refresh) : null,
      expiresAt: new Date(Date.now() + (t.expires_in ?? 3600) * 1000), updatedAt: new Date(),
    };
    await this.db.insert(swiggyLinks).values({ userId, ...row }).onConflictDoUpdate({ target: swiggyLinks.userId, set: row });
  }
}
