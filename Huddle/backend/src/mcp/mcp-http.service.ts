/**
 * Serves the Bell MCP server at /mcp (Streamable HTTP) with OAuth 2.1, inside the API process.
 *
 * - /.well-known/* , /authorize, /token, /register, /revoke: the SDK's OAuth router, backed by
 *   McpOAuthProvider (Bell phone OTP).
 * - /mcp: bearer token required. One McpServer + transport per session, built for the signed-in
 *   person; a session id is usable only by the user who opened it.
 */
import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import type { Express, NextFunction, Request, Response } from 'express';
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Db } from '../db/client';
import { CLOCK, Clock, DB } from '../common/tokens';
import { loadPrincipal } from '../common/auth';
import { CatalogService } from '../services/catalog.service';
import { OrdersService } from '../services/orders.service';
import { FulfilmentService } from '../services/fulfilment.service';
import { AdminService } from '../services/admin.service';
import { AccountService } from '../services/account.service';
import { createBellMcpServer } from './bell-server';
import { McpLiveFeed } from './live-feed';
import { MCP_SCOPE, McpOAuthProvider, mcpResourceUrl, publicUrl } from './oauth';

interface Session { transport: StreamableHTTPServerTransport; server: McpServer; userId: string; clientId: string; lastSeen: number }

const IDLE_MS = 30 * 60_000;
const CALLS_PER_MINUTE = Number(process.env.MCP_CALLS_PER_MINUTE ?? 120);

@Injectable()
export class McpHttpService implements OnApplicationShutdown {
  private log = new Logger('MCP');
  private sessions = new Map<string, Session>();
  private calls = new Map<string, { windowStart: number; n: number }>();
  private sweeper = setInterval(() => this.sweep(), 60_000);

  constructor(
    @Inject(DB) private db: Db, @Inject(CLOCK) private clock: Clock,
    private catalog: CatalogService, private orders: OrdersService, private fulfilment: FulfilmentService,
    private admin: AdminService, private account: AccountService, private feed: McpLiveFeed, private oauth: McpOAuthProvider,
  ) { this.sweeper.unref?.(); }

  /** Adds the OAuth endpoints, the Bell sign-in page and /mcp to the Express app. Call before the SPA fallback. */
  mount(app: Express) {
    app.use(mcpAuthRouter({
      provider: this.oauth, issuerUrl: publicUrl(), resourceServerUrl: mcpResourceUrl(),
      scopesSupported: [MCP_SCOPE], resourceName: 'Swiggy Bell',
    }));
    app.use(this.oauth.loginRouter());
    const bearer = requireBearerAuth({
      verifier: this.oauth, requiredScopes: [MCP_SCOPE], resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpResourceUrl()),
    });
    app.all('/mcp', bearer, (req: Request, res: Response, next: NextFunction) => { this.handle(req, res).catch(next); });
    this.log.log(`MCP server on ${mcpResourceUrl().href} (OAuth issuer ${publicUrl().href})`);
  }

  activeSessions() { return this.sessions.size; }

  private async handle(req: Request, res: Response) {
    const userId = String(req.auth?.extra?.userId ?? '');
    if (!userId) return this.rpcError(res, 401, -32001, 'Unauthorized');
    if (!this.allow(userId)) return this.rpcError(res, 429, -32002, `Too many requests: at most ${CALLS_PER_MINUTE} a minute`);

    const sid = req.header('mcp-session-id');
    if (sid) {
      const s = this.sessions.get(sid);
      // Unknown, expired, or someone else's session: the client must start a new one.
      if (!s || s.userId !== userId) return this.rpcError(res, 404, -32001, 'Session not found');
      s.lastSeen = Date.now();
      return s.transport.handleRequest(req, res, req.body);
    }
    if (req.method !== 'POST' || !isInitializeRequest(req.body)) {
      return this.rpcError(res, 400, -32000, 'Start a session with an initialize request');
    }
    const principal = await loadPrincipal(this.db, userId);
    if (!principal) return this.rpcError(res, 401, -32001, 'Account not found');

    const server = createBellMcpServer({
      db: this.db, clock: this.clock, catalog: this.catalog, orders: this.orders, fulfilment: this.fulfilment,
      admin: this.admin, account: this.account, feed: this.feed, appUrl: publicUrl().origin,
    }, principal);
    const clientId = req.auth!.clientId;
    const transport: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => {
        this.sessions.set(id, { transport, server, userId, clientId, lastSeen: Date.now() });
        this.log.log(`session ${id.slice(0, 8)} opened by ${clientId} for user ${userId.slice(0, 8)} (${principal.roles.map((r) => r.role).join(',') || 'customer'})`);
      },
    });
    transport.onclose = () => {
      const id = transport.sessionId;
      if (id) { this.sessions.delete(id); this.feed.dropSession(id); }
    };
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  }

  /** A small per-user limit so one client cannot flood the database. */
  private allow(userId: string): boolean {
    const now = Date.now();
    const c = this.calls.get(userId);
    if (!c || now - c.windowStart > 60_000) { this.calls.set(userId, { windowStart: now, n: 1 }); return true; }
    c.n++;
    return c.n <= CALLS_PER_MINUTE;
  }

  private rpcError(res: Response, status: number, code: number, message: string) {
    res.status(status).json({ jsonrpc: '2.0', error: { code, message }, id: null });
  }

  private sweep() {
    const cutoff = Date.now() - IDLE_MS;
    for (const [id, s] of this.sessions) {
      if (s.lastSeen < cutoff) { s.transport.close().catch(() => undefined); this.sessions.delete(id); this.feed.dropSession(id); }
    }
    for (const [u, c] of this.calls) if (Date.now() - c.windowStart > 60_000) this.calls.delete(u);
  }

  async onApplicationShutdown() {
    clearInterval(this.sweeper);
    await Promise.all([...this.sessions.values()].map((s) => s.transport.close().catch(() => undefined)));
  }
}
