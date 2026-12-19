/**
 * MCP test helpers: the full OAuth flow a real client (Claude, ChatGPT) goes through, against a
 * live seeded API (API_URL, default http://localhost:3100), then an MCP client on /mcp.
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ElicitRequestSchema, ResourceUpdatedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { API } from '../api/support';

export const MCP_URL = new URL('/mcp', API);
const REDIRECT = 'http://localhost:9/callback';

export interface Tokens { access_token: string; refresh_token: string; expires_in: number; scope: string }
export interface Flow { clientId: string; tokens: Tokens }

const b64url = (b: Buffer) => b.toString('base64url');

export async function registerClient(name = 'Bell MCP test'): Promise<string> {
  const r = await fetch(new URL('/register', API), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_name: name, redirect_uris: [REDIRECT], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }),
  });
  if (r.status !== 201) throw new Error(`register -> ${r.status} ${await r.text()}`);
  return ((await r.json()) as any).client_id;
}

const form = (o: Record<string, string>) => new URLSearchParams(o).toString();

/** Phone + OTP on Bell's sign-in page, the way a person does it. Returns the redirect back to the client. */
export async function authorize(clientId: string, phone: string, opts: { cancel?: boolean; code?: string } = {}) {
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash('sha256').update(verifier).digest());
  const url = new URL('/authorize', API);
  Object.entries({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', state: 'st-42', scope: 'bell', resource: MCP_URL.href })
    .forEach(([k, v]) => url.searchParams.set(k, v));
  const page = await (await fetch(url, { headers: { Accept: 'text/html' } })).text();
  const ticket = /name="ticket" value="([^"]+)"/.exec(page)?.[1];
  if (!ticket) throw new Error(`no sign-in page: ${page.slice(0, 300)}`);
  const post = (path: string, body: Record<string, string>) => fetch(new URL(path, API), {
    method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form(body),
  });
  const codePage = await (await post('/oauth/login/otp', { ticket, phone })).text();
  if (!codePage.includes('name="code"')) throw new Error(`OTP step failed: ${/class="err">([^<]+)/.exec(codePage)?.[1] ?? codePage.slice(0, 200)}`);
  const done = await post('/oauth/login/verify', { ticket, phone, code: opts.code ?? '123456', ...(opts.cancel ? { cancel: '1' } : {}) });
  return { status: done.status, location: done.headers.get('location'), body: done.status === 302 ? '' : await done.text(), verifier };
}

export async function token(body: Record<string, string>) {
  const r = await fetch(new URL('/token', API), { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form(body) });
  return { status: r.status, body: await r.json() as any };
}

export async function exchange(clientId: string, location: string, verifier: string) {
  const code = new URL(location).searchParams.get('code')!;
  return { code, ...(await token({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: clientId, redirect_uri: REDIRECT, resource: MCP_URL.href })) };
}

/**
 * Signed-in MCP tokens per phone. OTPs are limited to 3 per phone per 10 minutes, so tokens are
 * cached in a temp file and reused while they have 10+ minutes left.
 */
const CACHE = join(tmpdir(), `bell-mcp-tokens-${API.replace(/\W+/g, '_')}.json`);
const cache: Record<string, Flow & { exp: number }> = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, 'utf8')) : {};
let sharedClient: string | null = null;
/** Reseeding the database gives everyone new ids, so a saved token can belong to an account that is gone. */
const checked = new Set<string>();
const stillKnown = async (accessToken: string) => {
  try { await (await connect(accessToken)).close(); return true; } catch (e) { if (/Account not found/.test(String(e))) return false; throw e; }
};
export async function signIn(phone: string): Promise<Flow> {
  const c = cache[phone];
  if (c && c.exp - Date.now() > 10 * 60_000 && (checked.has(phone) || await stillKnown(c.tokens.access_token))) { checked.add(phone); return c; }
  sharedClient ??= await registerClient();
  const a = await authorize(sharedClient, phone);
  if (a.status !== 302 || !a.location) throw new Error(`authorize for ${phone} -> ${a.status} ${a.body.slice(0, 200)}`);
  const t = await exchange(sharedClient, a.location, a.verifier);
  if (t.status !== 200) throw new Error(`token -> ${t.status} ${JSON.stringify(t.body)}`);
  cache[phone] = { clientId: sharedClient, tokens: t.body, exp: Date.now() + t.body.expires_in * 1000 };
  writeFileSync(CACHE, JSON.stringify(cache));
  checked.add(phone);
  return cache[phone];
}

export interface Connected {
  client: Client;
  updates: string[];
  elicitations: { message: string; schema: any }[];
  /** What the fake person answers when asked: return content to accept, 'decline' or 'cancel'. */
  answer: (message: string, schema: any) => Record<string, unknown> | 'decline' | 'cancel';
  close: () => Promise<void>;
}

/** An MCP client on /mcp with a bearer token; optionally able to ask the person (elicitation). */
export async function connect(accessToken: string, opts: { elicitation?: boolean } = {}): Promise<Connected> {
  const client = new Client({ name: 'bell-mcp-test', version: '1.0.0' }, { capabilities: opts.elicitation ? { elicitation: { form: {} } } : {} });
  const c: Connected = { client, updates: [], elicitations: [], answer: () => 'decline', close: () => client.close() };
  client.setNotificationHandler(ResourceUpdatedNotificationSchema, (n) => { c.updates.push(n.params.uri); });
  if (opts.elicitation) {
    client.setRequestHandler(ElicitRequestSchema, async (req) => {
      const params = req.params as any;
      c.elicitations.push({ message: params.message, schema: params.requestedSchema });
      const a = c.answer(params.message, params.requestedSchema);
      return a === 'decline' || a === 'cancel' ? { action: a } : { action: 'accept', content: a as any };
    });
  }
  await client.connect(new StreamableHTTPClientTransport(MCP_URL, { requestInit: { headers: { Authorization: `Bearer ${accessToken}` } } }));
  return c;
}

/** Calls a tool and returns its JSON payload (structuredContent, or the parsed text). */
export async function callJson(c: Connected, name: string, args: Record<string, unknown> = {}) {
  const r: any = await c.client.callTool({ name, arguments: args });
  const text = r.content?.find((x: any) => x.type === 'text')?.text;
  return { isError: !!r.isError, data: r.structuredContent ?? (text ? JSON.parse(text) : null), raw: r };
}

export const waitFor = async (cond: () => boolean, ms = 12_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (cond()) return true; await new Promise((r) => setTimeout(r, 250)); }
  return cond();
};
