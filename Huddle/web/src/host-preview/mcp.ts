/**
 * An MCP client, the way assistants really are one: Streamable HTTP to Huddle's /mcp, OAuth 2.1 to
 * sign in, and elicitation, so that Huddle's server itself asks the student before it orders anything.
 *
 *   inApp      the assistant inside Swiggy. Swiggy already knows the student, so nobody signs in again.
 *   assistant  any assistant on the student's phone: registers itself, opens Huddle's own sign-in page
 *              (phone and code), gets a token for this student only, and can be disconnected.
 */
import { api, arch, DEMO, NAME } from './core';

/** Huddle's server wants a yes or a no from the person. */
export interface Question { message: string; title: string }
export type Answer = (q: Question) => Promise<boolean>;
export class ToolError extends Error { constructor(message: string, readonly code: string) { super(message); } }
interface Rpc { id?: number | string; method?: string; params?: { message?: string; requestedSchema?: { properties?: Record<string, { title?: string; description?: string }> } }; result?: any; error?: { message: string } }

export class Connection {
  private session: string | null = null;
  private n = 0;
  constructor(private client: string, private token: () => Promise<string>, private lost: () => void = () => undefined, /** Signs itself in again when a token runs out. */ private renews = false) {}

  private async post(body: object) {
    const h: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${await this.token()}`, 'MCP-Protocol-Version': '2025-06-18' };
    if (this.session) h['Mcp-Session-Id'] = this.session;
    const r = await fetch('/mcp', { method: 'POST', headers: h, body: JSON.stringify({ jsonrpc: '2.0', ...body }) });
    this.session = r.headers.get('mcp-session-id') ?? this.session;
    return r;
  }
  /** Reads the reply as it streams: the server may put a question to the student before it answers. */
  private async request(method: string, params: unknown, ask?: Answer): Promise<any> {
    const id = ++this.n, r = await this.post({ id, method, params });
    if (r.status === 401) { this.session = null; this.lost(); throw new ToolError('Please connect Huddle again.', 'signed_out'); }
    if (r.status === 404) { this.session = null; throw new ToolError('Session ended', 'session'); }
    const done = (m: Rpc) => { if (m.error) throw new Error(m.error.message); return m.result; };
    if (!r.headers.get('content-type')?.includes('event-stream')) return done(await r.json());
    const reader = r.body!.getReader(), text = new TextDecoder();
    for (let buf = ''; ;) {
      const { value, done: end } = await reader.read();
      if (end) throw new Error('The connection closed before an answer came');
      buf += text.decode(value, { stream: true }).replace(/\r\n/g, '\n');
      for (let i = buf.indexOf('\n\n'); i >= 0; i = buf.indexOf('\n\n')) {
        const data = buf.slice(0, i).split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5)).join('\n');
        buf = buf.slice(i + 2);
        if (!data.trim()) continue;
        const m = JSON.parse(data) as Rpc;
        if (m.id === id && !m.method) { void reader.cancel().catch(() => undefined); return done(m); }
        if (m.method === 'elicitation/create') void this.elicit(m, ask);
      }
    }
  }
  private async elicit(m: Rpc, ask?: Answer) {
    const field = m.params?.requestedSchema?.properties?.confirm;
    arch.flow(['mcp-api', 'as-mcp'], 'MCP · elicitation', `${NAME}'s server asks the student before it goes on`);
    const yes = !!field && !!ask && await ask({ message: m.params?.message ?? '', title: field.title ?? 'Yes' });
    await this.post({ id: m.id, result: yes ? { action: 'accept', content: { confirm: true } } : { action: 'decline' } });
  }
  private async open() {
    await this.request('initialize', { protocolVersion: '2025-06-18', capabilities: { elicitation: {} }, clientInfo: { name: this.client, version: '1.0' } });
    await this.post({ method: 'notifications/initialized' });
  }
  async tools(): Promise<{ name: string; title?: string }[]> { if (!this.session) await this.open(); return (await this.request('tools/list', {})).tools; }
  async call(name: string, args: Record<string, unknown>, ask?: Answer): Promise<any> {
    if (!this.session) await this.open();
    let res: { structuredContent?: any; content?: { text?: string }[]; isError?: boolean };
    try { res = await this.request('tools/call', { name, arguments: args }, ask); } catch (e) {
      if ((e as ToolError).code !== 'session' && !(this.renews && (e as ToolError).code === 'signed_out')) throw e;
      await this.open(); res = await this.request('tools/call', { name, arguments: args }, ask);
    }
    arch.flow(['app-as', 'as-mcp', 'mcp-api'], `MCP · ${name}`, `${this.client} calls ${name} on ${NAME}'s MCP server`);
    const out = res.structuredContent ?? (() => { const t = (res.content ?? []).map((c) => c.text ?? '').join('\n'); try { return JSON.parse(t); } catch { return { message: t }; } })();
    if (res.isError) throw new ToolError(out.error?.message ?? out.message ?? `${name} failed`, out.error?.code ?? 'failed');
    return out;
  }
}

let minted: Promise<string> | null = null;
export const inApp = new Connection('ask-huddle-in-swiggy', () => (minted ??= api<{ token: string }>(`${DEMO}/mcp-token`, 'POST').then((r) => r.token)), () => { minted = null; }, true);

// ---------- an assistant of the student's own: OAuth 2.1 with PKCE ----------
const KEY = 'huddle.oauth', CALLBACK = `${location.origin}/assistant-callback.html`;
let granted: string | null = sessionStorage.getItem(KEY);
export const connected = () => !!granted;
export const disconnect = () => { granted = null; sessionStorage.removeItem(KEY); assistant = fresh(); };
const fresh = () => new Connection('student-assistant', async () => { if (!granted) throw new ToolError('Connect Huddle first.', 'signed_out'); return granted; }, () => disconnect());
export let assistant = fresh();
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = () => b64(crypto.getRandomValues(new Uint8Array(32)));

/** Registers the assistant and returns the address of Huddle's sign-in page, and how to finish once it redirects back. */
export async function beginConnect(name: string) {
  const reg = await fetch('/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_name: name, redirect_uris: [CALLBACK], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }) });
  if (!reg.ok) throw new Error('Huddle would not register this assistant');
  const { client_id } = await reg.json() as { client_id: string };
  const verifier = random(), state = random();
  const challenge = b64(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const url = `/authorize?${new URLSearchParams({ response_type: 'code', client_id, redirect_uri: CALLBACK, code_challenge: challenge, code_challenge_method: 'S256', state, scope: 'bell' })}`;
  return { url, finish: async (search: string) => {
    const q = new URLSearchParams(search);
    if (q.get('state') !== state) throw new Error('That sign-in was not for this assistant');
    if (q.get('error')) return false;
    const r = await fetch('/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', client_id, code: q.get('code') ?? '', redirect_uri: CALLBACK, code_verifier: verifier }) });
    if (!r.ok) throw new Error('Huddle did not accept the sign-in');
    granted = (await r.json() as { access_token: string }).access_token;
    sessionStorage.setItem(KEY, granted);
    arch.flow(['app-as', 'as-mcp'], 'OAuth 2.1', 'The student signed in on Huddle\'s page. The assistant holds a token for this student only');
    return true;
  } };
}
