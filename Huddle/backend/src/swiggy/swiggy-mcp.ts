/**
 * Calls Swiggy's MCP servers (Food, Instamart, Dineout) as one person.
 *
 * Follows Swiggy's operating guidance (mcp.swiggy.com/builders): Streamable HTTP in stateless
 * JSON mode with a Bearer token on every request, one handshake per person and server, waits
 * with jitter between retries, Retry-After respected, a correlation id logged for every call,
 * and no arguments, answers or tokens in the logs. Tools that order or book are sent once.
 * Clients are kept in memory for 10 idle minutes; nothing Swiggy returns is written anywhere.
 */
import { createHash, randomUUID } from 'node:crypto';
import { HttpException, HttpStatus, Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { unavailable } from '../common/errors';
import { SwiggyAuth, swiggyBase } from './swiggy-auth';
import { backoffMs, classify, MAX_ATTEMPTS, mayRetry, readToolData, RETRY_BUDGET_MS, retryAfterMs, SwiggyHttpError, timeoutMs, ToolRefusal } from './result';

export type SwiggyServer = 'food' | 'im' | 'dineout';
const SERVERS: SwiggyServer[] = ['food', 'im', 'dineout'];
const IDLE_MS = 10 * 60_000;

/** A Swiggy tool said no (out of stock, closed, bad item); `message` is Swiggy's, safe to show. */
export class SwiggyRefused extends HttpException {
  constructor(message: string) { super({ code: 'swiggy_refused', message }, HttpStatus.UNPROCESSABLE_ENTITY); }
}
/** The call was sent and no clear answer came back: whatever it does may have happened. */
export class SwiggyNoAnswer extends HttpException {
  constructor() { super({ code: 'swiggy_busy', message: 'Swiggy did not answer. Try again in a minute.' }, HttpStatus.SERVICE_UNAVAILABLE); }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

@Injectable()
export class SwiggyMcp implements OnApplicationShutdown {
  private log = new Logger('Swiggy');
  private clients = new Map<string, { client: Promise<Client>; lastUsed: number }>();
  private sweeper = setInterval(() => this.sweep(), 60_000).unref();

  constructor(private auth: SwiggyAuth) {}

  /** Calls one Swiggy tool as this person and returns its payload. */
  async call<T = any>(userId: string, server: SwiggyServer, tool: string, args: Record<string, unknown>): Promise<T> {
    const started = Date.now();
    const who = createHash('sha256').update(userId).digest('hex').slice(0, 12);
    const id = randomUUID();
    const note = (outcome: string) => `${server}/${tool} ${outcome} ${Date.now() - started}ms user=${who} id=${id}`;
    let renewed = false;
    for (let attempt = 0; ; attempt++) {
      let sent = false;
      try {
        const client = await this.client(userId, server);
        sent = true;
        const r = await client.callTool({ name: tool, arguments: args }, undefined, { timeout: timeoutMs(tool) });
        const data = readToolData<T>(r as CallToolResult);
        this.log.debug(note('ok'));
        return data;
      } catch (e) {
        if (e instanceof HttpException) throw e; // signed out, or the feature is off
        const f = classify(e);
        if (f.kind === 'auth' && !renewed) { renewed = true; await this.auth.renew(userId, started); continue; }
        if (f.kind === 'auth' || f.kind === 'signed_out') {
          this.log.log(note('signed out by Swiggy'));
          await this.auth.forget(userId);
          await this.forget(userId);
          throw unavailable('swiggy_not_linked', 'Your Swiggy sign-in has ended. Connect Swiggy again.');
        }
        if (f.kind === 'refused') {
          const { message, reportId } = e as ToolRefusal;
          this.log.log(note(`refused${reportId ? ` report=${reportId}` : ''}`));
          throw new SwiggyRefused(message);
        }
        if ((f.kind === 'busy' || f.kind === 'unreachable') && mayRetry(tool) && attempt + 1 < MAX_ATTEMPTS) {
          const wait = Math.max(backoffMs(attempt), f.retryAfterMs ?? 0);
          if (Date.now() - started + wait < RETRY_BUDGET_MS) { await sleep(wait); continue; }
        }
        const why = `${e instanceof SwiggyHttpError ? e.message : (e as Error).name}${f.kind === 'contract' ? `: ${(e as Error).message.slice(0, 300)}` : ''}`;
        this.log[f.kind === 'contract' ? 'error' : 'warn'](note(`${f.kind} (${why})`));
        if (f.kind === 'busy') throw unavailable('swiggy_busy', `Swiggy is busy. Try again in ${Math.max(1, Math.ceil((f.retryAfterMs ?? 60_000) / 60_000))} min.`);
        if (f.kind === 'forbidden') throw unavailable('swiggy_not_allowed', 'Swiggy has not opened this to Bell yet. Use the Swiggy app.');
        if (f.kind === 'contract') throw unavailable('swiggy_changed', 'Bell and Swiggy did not understand each other. Use the Swiggy app for this.');
        throw sent ? new SwiggyNoAnswer() : unavailable('swiggy_busy', 'Swiggy did not answer. Try again in a minute.');
      }
    }
  }

  /** The tools Swiggy offers this person (they can differ per person). For scripts/swiggy-check.ts. */
  async tools(userId: string, server: SwiggyServer) {
    return (await (await this.client(userId, server)).listTools()).tools;
  }

  private client(userId: string, server: SwiggyServer): Promise<Client> {
    const k = `${userId}|${server}`;
    const have = this.clients.get(k);
    if (have) { have.lastUsed = Date.now(); return have.client; }
    // Swiggy asks for one handshake at a time per person.
    const others = SERVERS.map((s) => this.clients.get(`${userId}|${s}`)?.client);
    const client = Promise.allSettled(others).then(() => this.connect(userId, server));
    this.clients.set(k, { client, lastUsed: Date.now() });
    client.catch(() => { if (this.clients.get(k)?.client === client) this.clients.delete(k); });
    return client;
  }

  private async connect(userId: string, server: SwiggyServer): Promise<Client> {
    const base = swiggyBase();
    if (!base) throw unavailable('swiggy_off', 'Swiggy is not connected to this Bell server.');
    const client = new Client({ name: 'swiggy-bell', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base.pathname.replace(/\/$/, '')}/${server}`, base), {
      // The token is read for each request, so a renewed one is used at once.
      fetch: async (url, init) => {
        const headers = new Headers(init?.headers);
        headers.set('Authorization', `Bearer ${await this.auth.accessToken(userId)}`);
        const r = await fetch(url, { ...init, headers });
        if (r.ok || init?.method !== 'POST') return r;
        await r.body?.cancel().catch(() => undefined);
        throw new SwiggyHttpError(r.status, retryAfterMs(r.headers.get('retry-after')));
      },
    }), { timeout: 15_000 });
    return client;
  }

  private close(k: string) {
    const c = this.clients.get(k);
    this.clients.delete(k);
    return c?.client.then((x) => x.close()).catch(() => undefined);
  }
  /** Drop every client of a person (after unlinking). */
  async forget(userId: string) { await Promise.all(SERVERS.map((s) => this.close(`${userId}|${s}`))); }
  private sweep() { for (const [k, c] of this.clients) if (c.lastUsed < Date.now() - IDLE_MS) void this.close(k); }
  async onApplicationShutdown() {
    clearInterval(this.sweeper);
    await Promise.all([...this.clients.keys()].map((k) => this.close(k)));
  }
}
