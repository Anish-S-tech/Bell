/**
 * Calls Swiggy's MCP servers (Food today) as one student.
 *
 * Swiggy's operating guidance: one persistent session per user, no re-initialising per call,
 * honour 429 + Retry-After, read results from structuredContent (content is prose for people).
 * Sessions are kept in memory for 10 idle minutes; nothing Swiggy returns is written anywhere.
 */
import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { HttpException, HttpStatus } from '@nestjs/common';
import { unavailable } from '../common/errors';
import { SwiggyAuth, swiggyBase } from './swiggy-auth';

export type SwiggyServer = 'food' | 'im' | 'dineout';
const IDLE_MS = 10 * 60_000;

interface Session { client: Client; lastUsed: number; tokenExpiresAt: number }
const RENEW_EARLY_MS = 5 * 60_000;

/** A Swiggy tool said no (out of stock, closed, bad item); `message` is Swiggy's, safe to show. */
export const swiggyRefused = (message: string) => new HttpException({ code: 'swiggy_refused', message }, HttpStatus.UNPROCESSABLE_ENTITY);

@Injectable()
export class SwiggyMcp implements OnApplicationShutdown {
  private log = new Logger('Swiggy');
  private sessions = new Map<string, Session>();
  private sweeper = setInterval(() => this.sweep(), 60_000).unref();

  constructor(private auth: SwiggyAuth) {}

  /** Calls one Swiggy tool as this student and returns its structured result. */
  async call<T = any>(userId: string, server: SwiggyServer, tool: string, args: Record<string, unknown>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        const s = await this.session(userId, server, attempt > 0);
        const r: any = await s.client.callTool({ name: tool, arguments: args });
        s.lastUsed = Date.now();
        if (r.isError) {
          const msg = (r.structuredContent?.message ?? r.content?.find((c: any) => c.type === 'text')?.text ?? 'Swiggy could not do that.') as string;
          throw swiggyRefused(String(msg).slice(0, 300));
        }
        const sc = r.structuredContent ?? {};
        // Swiggy wraps results as { success, data, message }.
        if (sc.success === false) throw swiggyRefused(String(sc.message ?? 'Swiggy could not do that.').slice(0, 300));
        return (sc.data ?? sc) as T;
      } catch (e) {
        const code = e instanceof StreamableHTTPError ? e.code : (e as { code?: number }).code;
        if ((code === 401 || code === 419) && attempt === 0) { await this.drop(userId, server); continue; }
        if (e instanceof HttpException) throw e;
        await this.drop(userId, server);
        if (code === 429 || code === -32000) throw unavailable('swiggy_busy', 'Swiggy is busy. Try again in a minute.');
        if (code === 401 || code === 419) { await this.auth.unlink(userId).catch(() => undefined); throw unavailable('swiggy_not_linked', 'Your Swiggy sign-in has ended. Connect Swiggy again.'); }
        this.log.warn(`Swiggy ${server}/${tool} failed: ${(e as Error).message?.slice(0, 200)}`);
        throw unavailable('swiggy_busy', 'Swiggy did not answer. Try again in a minute.');
      }
    }
  }

  private key(userId: string, server: SwiggyServer) { return `${userId}|${server}`; }

  private async session(userId: string, server: SwiggyServer, refreshed: boolean): Promise<Session> {
    const k = this.key(userId, server);
    const have = this.sessions.get(k);
    // Reuse the session (Swiggy asks for one per user) until its token is about to expire.
    if (have && !refreshed && have.tokenExpiresAt - Date.now() > RENEW_EARLY_MS) return have;
    if (have) await this.drop(userId, server);
    const base = swiggyBase();
    if (!base) throw unavailable('swiggy_off', 'Swiggy is not connected to this Bell server.');
    const { token, expiresAt } = await this.auth.accessToken(userId, refreshed);
    const client = new Client({ name: 'swiggy-bell', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base.pathname.replace(/\/$/, '')}/${server}`, base), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }));
    const s = { client, lastUsed: Date.now(), tokenExpiresAt: expiresAt };
    this.sessions.set(k, s);
    return s;
  }

  private async drop(userId: string, server: SwiggyServer) {
    const k = this.key(userId, server);
    const s = this.sessions.get(k);
    this.sessions.delete(k);
    await s?.client.close().catch(() => undefined);
  }

  /** Drop every session of a user (after unlinking). */
  async forget(userId: string) {
    await Promise.all((['food', 'im', 'dineout'] as const).map((s) => this.drop(userId, s)));
  }

  private sweep() {
    const cutoff = Date.now() - IDLE_MS;
    for (const [k, s] of this.sessions) if (s.lastUsed < cutoff) { this.sessions.delete(k); s.client.close().catch(() => undefined); }
  }

  async onApplicationShutdown() {
    clearInterval(this.sweeper);
    await Promise.all([...this.sessions.values()].map((s) => s.client.close().catch(() => undefined)));
    this.sessions.clear();
  }
}
