/**
 * Reading what Swiggy's MCP servers answer, and deciding what a failure means.
 * Follows mcp.swiggy.com/builders: "Read tool results" and "Error codes". Pure functions.
 */
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { McpError } from '@modelcontextprotocol/sdk/types.js';

/** Swiggy answered, and the answer is no (closed, out of stock, bad coupon). `message` is Swiggy's own. */
export class ToolRefusal extends Error {
  constructor(message: string, readonly reportId: string | null = null) { super(message); }
}
/** Swiggy's server answered a request with an HTTP error. */
export class SwiggyHttpError extends Error {
  constructor(readonly status: number, readonly retryAfterMs: number | null = null) { super(`HTTP ${status}`); }
}

const isObject = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Takes `{ success, data, message, ...siblings }` apart; some tools put their payload beside `data`. */
function unwrap(envelope: Record<string, any>): Record<string, any> {
  const { success: _s, message: _m, data, ...siblings } = envelope;
  if (data === undefined) return siblings;
  return isObject(data) ? { ...siblings, ...data } : { ...siblings, data };
}

/**
 * The payload of a tool call, or a thrown ToolRefusal. `structuredContent` is the payload; when a
 * tool leaves it out (Dineout can), the first text block is the JSON envelope.
 */
export function readToolData<T = any>(r: CallToolResult): T {
  const structured = isObject(r.structuredContent) ? r.structuredContent : undefined;
  const block = r.content?.find((c) => c.type === 'text');
  const text = block?.type === 'text' ? block.text : undefined;
  let envelope: Record<string, any> | undefined;
  try { const j = text ? JSON.parse(text) : undefined; if (isObject(j)) envelope = j; } catch { /* prose for people */ }

  if (r.isError || structured?.success === false || envelope?.success === false) {
    const error = structured?.error ?? envelope?.error;
    const message = (isObject(error) ? error.message : error) ?? structured?.message ?? envelope?.message ?? (envelope ? undefined : text) ?? 'Swiggy could not do that.';
    const reportId = (isObject(error) ? error.reportId : undefined) ?? structured?.reportId ?? envelope?.reportId ?? null;
    throw new ToolRefusal(String(message).slice(0, 300), reportId == null ? null : String(reportId));
  }
  if (structured && Object.keys(structured).length) {
    // Usually the payload itself; unwrap it when it arrives inside the envelope.
    const enveloped = typeof structured.success === 'boolean' || (Object.keys(structured).length === 1 && isObject(structured.data));
    return (enveloped ? unwrap(structured) : structured) as T;
  }
  if (envelope) return unwrap(envelope) as T;
  throw new Error('Swiggy answered without data');
}

/**
 *  refused      Swiggy said no. Show its words.
 *  auth         The access token was rejected before anything ran. Renew it and try once more.
 *  signed_out   Swiggy ended the sign-in. Only signing in again helps.
 *  busy         Rate limited, nothing ran.
 *  forbidden    This account or app may not use the tool.
 *  contract     Bell sent something Swiggy does not accept: a bug in Bell or a changed tool.
 *  unreachable  No clear answer. The call may or may not have run.
 */
export type FailureKind = 'refused' | 'auth' | 'signed_out' | 'busy' | 'forbidden' | 'contract' | 'unreachable';
export interface Failure { kind: FailureKind; retryAfterMs?: number | null }

export function classify(e: unknown): Failure {
  if (e instanceof ToolRefusal) {
    if (/^MCP error -3260[12]\b/.test(e.message)) return { kind: 'contract' };
    // Swiggy reports an upstream timeout only in words; the action behind it may still have happened.
    return { kind: /\btime(d\s?-?)?out\b|timed out/i.test(e.message) ? 'unreachable' : 'refused' };
  }
  if (e instanceof SwiggyHttpError) {
    if (e.status === 401) return { kind: 'auth' };
    if (e.status === 419) return { kind: 'signed_out' };
    if (e.status === 403) return { kind: 'forbidden' };
    if (e.status === 429) return { kind: 'busy', retryAfterMs: e.retryAfterMs };
    if (e.status === 408 || e.status >= 500) return { kind: 'unreachable' };
    return { kind: 'contract' };
  }
  if (e instanceof McpError) {
    // The SDK reuses -32001 for its own timeout and -32000 for a closed connection.
    const local = (e.code === -32001 && isObject(e.data) && 'timeout' in e.data) || (e.code === -32000 && /connection closed/i.test(e.message));
    if (local) return { kind: 'unreachable' };
    if (e.code === -32001) return { kind: 'auth' };
    if (e.code === -32000) return { kind: 'busy' };
    if (e.code === -32003) return { kind: 'forbidden' };
    if ([-32700, -32600, -32601, -32602].includes(e.code)) return { kind: 'contract' };
  }
  return { kind: 'unreachable' };
}

// ---- how each tool may be called ----
/** Swiggy does not de-duplicate these: a repeat after a lost answer can order or book twice. */
const PLACES = new Set(['place_food_order', 'checkout', 'book_table']);
const ONCE = new Set([...PLACES, 'confirm_order', 'create_address']);
export const mayRetry = (tool: string) => !ONCE.has(tool);
/** check_payment_status is a long poll (Swiggy holds it about 19 s); placing an order can be slow. */
export const timeoutMs = (tool: string) => (tool === 'check_payment_status' ? 35_000 : PLACES.has(tool) || tool === 'confirm_order' ? 45_000 : 15_000);
export const MAX_ATTEMPTS = 4;
export const RETRY_BUDGET_MS = 30_000;
/** 0.5 s, 1 s, 2 s… plus up to half as much again, so clients do not retry in step. */
export const backoffMs = (attempt: number, random = Math.random()) => Math.round(500 * 2 ** attempt * (1 + random / 2));

/** Retry-After as milliseconds: seconds or an HTTP date. */
export function retryAfterMs(header: string | null, now = Date.now()): number | null {
  if (!header) return null;
  const s = Number(header);
  if (Number.isFinite(s)) return Math.max(0, s * 1000);
  const at = Date.parse(header);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}
