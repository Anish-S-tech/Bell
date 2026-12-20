/**
 * A local stand-in for Swiggy's MCP servers (Food, Instamart, Dineout), for development and
 * tests only.
 *
 * Swiggy's production MCP is invite-only for third-party apps and its staging host is given to
 * approved builders, so this lets Bell's Swiggy features be built, demoed and tested now. It
 * follows Swiggy's documented contract (mcp.swiggy.com/builders): OAuth 2.1 + PKCE with dynamic
 * registration, JSON token requests, refresh only while the token still works, sign-out at
 * /auth/logout, and stateless Streamable HTTP at /food, /im and /dineout. The tools themselves,
 * with Swiggy's documented arguments and answers, are in stand-in-shop.ts.
 *
 * Orders and bookings are pretend: no money moves, nothing reaches a restaurant. UPI orders wait
 * for a test "Pay" page (/pay/:orderId), as Swiggy's PENDING_PAYMENT flow does.
 * The data is invented and labelled as such. It is not Swiggy and must never be deployed.
 *
 *   npm run swiggy:stand-in            (http://localhost:3901; then SWIGGY_MCP_URL=http://localhost:3901)
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express, { type Request, type Response } from 'express';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { platformSecret, SIGNATURE_HEADER, signedHeaders, TIMESTAMP_HEADER, verifySigned } from '../integration/platform';
import { StandInShop, type Call } from './stand-in-shop';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const sha = (s: string) => createHash('sha256').update(s).digest('base64url');

export interface StandIn { url: string; close(): Promise<void>; calls: Call[] }

export async function startSwiggyStandIn(port = Number(process.env.SWIGGY_STANDIN_PORT ?? 3901), accessTtlSec = Number(process.env.SWIGGY_STANDIN_ACCESS_TTL ?? 432000), holdMs = Number(process.env.SWIGGY_STANDIN_HOLD_MS ?? 1500)): Promise<StandIn> {
  const base = `http://localhost:${port}`;
  // Registrations survive restarts, as they do at Swiggy.
  const clientsFile = join(tmpdir(), `swiggy-stand-in-clients-${port}.json`);
  const clients = new Map<string, { redirectUris: string[] }>(existsSync(clientsFile) ? JSON.parse(readFileSync(clientsFile, 'utf8')) : []);
  const codes = new Map<string, { clientId: string; user: string; challenge: string; redirectUri: string; exp: number }>();
  /** An access token is its own refresh token, and only while it still works. */
  const access = new Map<string, { user: string; exp: number; clientId: string }>();
  const shop = new StandInShop(base, holdMs);
  const calls = shop.calls;

  const app = express();
  // Raw body kept for the signed platform calls (/bell/v1/*).
  app.use(express.json({ verify: (req, _res, buf) => { (req as unknown as { raw: string }).raw = buf.toString('utf8'); } }));
  app.use(express.urlencoded({ extended: false }));

  app.get('/.well-known/oauth-authorization-server', (_q, r) => r.json({
    issuer: base, authorization_endpoint: `${base}/auth/authorize`, token_endpoint: `${base}/auth/token`, registration_endpoint: `${base}/auth/register`,
    response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'], scopes_supported: ['mcp:tools', 'mcp:resources', 'mcp:prompts'],
  }));
  app.post('/auth/register', (q, r) => {
    const uris = q.body?.redirect_uris;
    if (!Array.isArray(uris) || !uris.length) return r.status(400).json({ error: 'invalid_redirect_uri' });
    const id = `standin-${randomUUID()}`;
    clients.set(id, { redirectUris: uris });
    writeFileSync(clientsFile, JSON.stringify([...clients]));
    r.status(201).json({ client_id: id, redirect_uris: uris, token_endpoint_auth_method: 'none' });
  });
  app.get('/auth/authorize', (q: Request, r: Response) => {
    const p = q.query as Record<string, string>;
    const c = clients.get(p.client_id);
    if (!c || !c.redirectUris.includes(p.redirect_uri)) return r.status(400).send('Unknown client or redirect URI');
    if (p.code_challenge_method !== 'S256' || !p.code_challenge) return r.status(400).send('PKCE S256 required');
    const hidden = ['client_id', 'redirect_uri', 'code_challenge', 'state'].map((k) => `<input type="hidden" name="${k}" value="${esc(p[k] ?? '')}">`).join('');
    r.type('html').send(`<!doctype html><title>Swiggy MCP stand-in</title><body style="font-family:system-ui;max-width:420px;margin:40px auto">
      <p style="background:#fff3cd;padding:8px">Development stand-in for Swiggy's sign-in. Not Swiggy. No real account is used.</p>
      <form method="post" action="/auth/approve">${hidden}<label>Test phone <input name="phone" value="9999900000" pattern="\\d{10}" required></label>
      <button name="decision" value="allow">Allow Swiggy Bell</button> <button name="decision" value="deny">Deny</button></form>`);
  });
  app.post('/auth/approve', (q, r) => {
    const b = q.body as Record<string, string>;
    const c = clients.get(b.client_id);
    if (!c || !c.redirectUris.includes(b.redirect_uri)) return r.status(400).send('Unknown client');
    const to = new URL(b.redirect_uri);
    if (b.state) to.searchParams.set('state', b.state);
    if (b.decision !== 'allow') { to.searchParams.set('error', 'access_denied'); return r.redirect(302, to.href); }
    const code = randomBytes(16).toString('base64url');
    codes.set(code, { clientId: b.client_id, user: `phone-${b.phone}`, challenge: b.code_challenge, redirectUri: b.redirect_uri, exp: Date.now() + 120_000 });
    to.searchParams.set('code', code);
    r.redirect(302, to.href);
  });
  const issue = (user: string, clientId: string, ttlSec = accessTtlSec) => {
    const at = randomBytes(24).toString('base64url');
    access.set(at, { user, exp: Date.now() + ttlSec * 1000, clientId });
    return { access_token: at, refresh_token: at, token_type: 'Bearer', expires_in: ttlSec, scope: 'mcp:tools' };
  };
  app.post('/auth/token', (q, r) => {
    if (!q.is('application/json')) return r.status(400).json({ error: 'invalid_request', error_description: 'JSON body required' });
    const b = q.body as Record<string, string>;
    if (b.client_id && !clients.has(b.client_id)) return r.status(401).json({ error: 'invalid_client' });
    if (b.grant_type === 'authorization_code') {
      const c = codes.get(b.code);
      codes.delete(b.code);
      if (!c || c.exp < Date.now() || c.redirectUri !== b.redirect_uri || sha(b.code_verifier ?? '') !== c.challenge) return r.status(400).json({ error: 'invalid_grant' });
      return r.json(issue(c.user, c.clientId));
    }
    if (b.grant_type === 'refresh_token') {
      const t = access.get(b.refresh_token);
      if (!t || t.exp < Date.now()) return r.status(400).json({ error: 'invalid_grant' });
      access.delete(b.refresh_token); // rotates: the old one never works again
      return r.json(issue(t.user, t.clientId, 30 * 86_400));
    }
    r.status(400).json({ error: 'unsupported_grant_type' });
  });

  app.post('/auth/logout', (q, r) => {
    const tok = /^Bearer (.+)$/.exec(q.headers.authorization ?? '')?.[1] ?? '';
    const a = access.get(tok);
    if (!a) return r.status(401).json({ error: 'invalid_token' });
    access.delete(tok);
    calls.push({ user: a.user, server: 'auth', tool: 'logout', args: {} });
    r.json({ success: true });
  });

  // ---- the MCP endpoints: stateless, JSON answers, a Bearer token on every request ----
  // Test hook: POST /__fail { phone, tool, status, times?, lost? } makes the next calls of that tool
  // fail with an HTTP status. `lost`: the call is carried out first, and only its answer is lost.
  const faults: { user: string; tool: string; status: number; times: number; lost: boolean }[] = [];
  app.post('/__fail', (q, r) => {
    const b = q.body as { phone: string; tool: string; status: number; times?: number; lost?: boolean };
    faults.push({ user: `phone-${b.phone}`, tool: b.tool, status: b.status, times: b.times ?? 1, lost: !!b.lost });
    r.json({ ok: true });
  });
  const mount = (path: string, make: (user: string) => McpServer) => {
    app.post(path, async (q: Request, r: Response) => {
      const a = access.get(/^Bearer (.+)$/.exec(q.headers.authorization ?? '')?.[1] ?? '');
      if (!a || a.exp < Date.now()) return r.status(401).set('WWW-Authenticate', 'Bearer error="invalid_token"').json({ error: 'invalid_token' });
      const f = q.body?.method === 'tools/call' ? faults.find((x) => x.times > 0 && x.user === a.user && x.tool === q.body.params?.name) : undefined;
      if (f) {
        f.times--;
        if (!f.lost) return r.status(f.status).json({ error: 'stand-in fault' });
        const writeHead = r.writeHead.bind(r) as (status: number, ...rest: unknown[]) => Response;
        r.writeHead = ((_status: number, ...rest: unknown[]) => writeHead(f.status, ...rest)) as typeof r.writeHead;
      }
      const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      const server = make(a.user);
      r.on('close', () => { void t.close(); void server.close(); });
      await server.connect(t);
      await t.handleRequest(q, r, q.body);
    });
    app.all(path, (_q, r) => { r.status(405).set('Allow', 'POST').json({ error: 'method not allowed' }); });
  };
  mount('/food', (u) => shop.food(u));
  mount('/im', (u) => shop.instamart(u));
  mount('/dineout', (u) => shop.dineout(u));

  // The test "UPI" page a PENDING_PAYMENT order links to. No money moves.
  app.get('/pay/:id', (q, r) => {
    const o = shop.orderById(String(q.params.id));
    if (!o) return r.status(404).send('Unknown order');
    r.type('html').send(`<!doctype html><title>Stand-in UPI</title><body style="font-family:system-ui;max-width:420px;margin:40px auto">
      <p style="background:#fff3cd;padding:8px">Development stand-in for a UPI payment. Not Swiggy. No money moves.</p>
      <p>${esc(o.restaurantName)}: ₹${o.toPay}</p>${o.paid ? '<p>Paid. You can go back to Bell.</p>' : `<form method="post"><button>Pay ₹${o.toPay} (test)</button></form>`}`);
  });
  app.post('/pay/:id', (q, r) => {
    const o = shop.orderById(String(q.params.id));
    if (!o) return r.status(404).send('Unknown order');
    o.paid = true;
    if (q.is('application/json')) return r.json({ paid: true });
    r.redirect(303, `/pay/${o.orderId}`);
  });

  // ---- Swiggy's platform API for Bell (the app-integration side, not MCP) ----
  // Bell's backend sends order-history updates, pushes and refunds here, signed with the shared
  // secret. The stand-in checks each signature exactly as Swiggy would, and records the call.
  const platformCalls: { path: string; body: unknown; at: string }[] = [];
  app.post('/bell/v1/:kind', (q: Request, r: Response) => {
    const raw = (q as unknown as { raw?: string }).raw ?? '';
    const v = verifySigned({ signature: q.headers[SIGNATURE_HEADER], timestamp: q.headers[TIMESTAMP_HEADER] }, 'POST', q.originalUrl, raw, platformSecret());
    if (!v.ok) return r.status(401).json({ error: 'bad_signature', reason: v.reason });
    if (!['orders', 'notifications', 'refunds', 'dispatch-jobs'].includes(String(q.params.kind))) return r.status(404).json({ error: 'unknown' });
    platformCalls.push({ path: q.path, body: q.body, at: new Date().toISOString() });
    if (platformCalls.length > 500) platformCalls.shift();
    if (q.params.kind === 'refunds') return r.json({ refundId: `standin_rfnd_${randomBytes(6).toString('hex')}` });
    if (q.params.kind === 'dispatch-jobs') {
      // Swiggy's dispatch takes each bike job and answers with its own reference.
      const jobs = ((q.body as { jobs?: { bellJobId: string; bagCount: number; pickup: { name: string }; drop: { name: string } }[] }).jobs ?? []);
      const out = jobs.map((j) => {
        const ref = `SWG-DSP-${randomBytes(4).toString('hex').toUpperCase()}`;
        dispatchJobs.set(j.bellJobId, { ref, bags: j.bagCount, from: j.pickup?.name, to: j.drop?.name, state: 'requested' });
        return { bellJobId: j.bellJobId, dispatchRef: ref };
      });
      return r.json({ jobs: out });
    }
    r.json({ accepted: true });
  });
  app.get('/__platform', (_q, r) => r.json(platformCalls));

  // ---- Swiggy's dispatch, played by hand: fire a delivery partner's job events back at Bell ----
  // POST /__dispatch/:bellJobId/assigned | picked_up | location | delivered | cancelled   (body: { riderName?, lat?, lng? })
  // Each one is signed exactly as Swiggy's backend would sign it. BELL_API_URL says where Bell is.
  const dispatchJobs = new Map<string, { ref: string; bags: number; from?: string; to?: string; state: string }>();
  const RIDERS = ['Murugan', 'Prakash', 'Imran', 'Selvam', 'Ravi', 'Dinesh'];
  app.get('/__dispatch', (_q, r) => r.json([...dispatchJobs.entries()].map(([bellJobId, j]) => ({ bellJobId, ...j }))));
  app.post('/__dispatch/:bellJobId/:event', async (q: Request, r: Response) => {
    const ev = String(q.params.event);
    if (!['assigned', 'picked_up', 'location', 'delivered', 'cancelled'].includes(ev)) return r.status(400).json({ error: 'event must be assigned, picked_up, location, delivered or cancelled' });
    const bellJobId = String(q.params.bellJobId);
    const job = dispatchJobs.get(bellJobId);
    const riderName = (q.body as { riderName?: string })?.riderName ?? RIDERS[bellJobId.charCodeAt(0) % RIDERS.length];
    const payload = {
      eventId: `standin-${randomUUID()}`, type: `job.${ev}`, bellJobId, dispatchRef: job?.ref,
      ...(ev === 'assigned' || ev === 'picked_up' ? { riderName } : {}),
      ...(ev === 'location' ? { lat: Number((q.body as { lat?: number })?.lat), lng: Number((q.body as { lng?: number })?.lng) } : {}),
      ...(ev === 'delivered' ? { photoUrl: `${base}/__proof/${bellJobId}.jpg` } : {}),
    };
    const bell = (process.env.BELL_API_URL ?? 'http://localhost:3000').replace(/\/$/, '');
    const url = new URL(`${bell}/integration/v1/dispatch-events`);
    const body = JSON.stringify(payload);
    try {
      const res = await fetch(url, { method: 'POST', body, headers: { 'Content-Type': 'application/json', ...signedHeaders('POST', url.pathname, body) } });
      const answer = await res.json().catch(() => null);
      if (job && res.ok) job.state = ev;
      r.status(res.ok ? 200 : 502).json({ sent: payload, bell: { status: res.status, body: answer } });
    } catch (e) {
      r.status(502).json({ error: 'Bell not reachable', url: url.toString(), detail: (e as Error).message });
    }
  });
  // A placeholder "photo proof of drop" (Swiggy's delivery app takes the real one).
  app.get('/__proof/:name', (_q, r) => {
    r.type('image/svg+xml').send('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="#f1f1f6"/><text x="160" y="96" font-family="sans-serif" font-size="16" text-anchor="middle" fill="#686b78">Photo proof of drop</text><text x="160" y="120" font-family="sans-serif" font-size="12" text-anchor="middle" fill="#93959f">(stand-in, no real photo)</text></svg>');
  });

  // Development hook: Swiggy's backend issuing a signed-in user's Swiggy token, which it hands to
  // Bell with the session exchange. Bell's development /integration/v1/dev/session uses this.
  app.post('/__issue', (q, r) => {
    const phone = String((q.body as { phone?: string })?.phone ?? '');
    if (!/^\d{10}$/.test(phone)) return r.status(400).json({ error: 'phone required' });
    r.json(issue(`phone-${phone}`, 'swiggy-app'));
  });

  // Test hook: every tool call made, so tests can check what Bell did (and did not) do.
  app.get('/__calls', (_q, r) => r.json(calls));
  // Test hook: Swiggy ends a user's sign-in (every token stops working).
  app.post('/__revoke', (q, r) => {
    const user = `phone-${(q.body as { phone?: string })?.phone}`;
    for (const [k, v] of access) if (v.user === user) access.delete(k);
    r.json({ revoked: user });
  });

  const server: Server = await new Promise((ok2) => { const s = app.listen(port, '127.0.0.1', () => ok2(s)); });
  return {
    url: base, calls,
    close: async () => { await new Promise((ok2) => server.close(() => ok2(undefined))); },
  };
}
