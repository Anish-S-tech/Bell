import { describe, expect, it } from 'vitest';
import { McpError } from '@modelcontextprotocol/sdk/types.js';
import { backoffMs, classify, mayRetry, readToolData, retryAfterMs, SwiggyHttpError, ToolRefusal } from '../../src/swiggy/result';

const text = (t: string) => [{ type: 'text' as const, text: t }];
const refusal = (r: any) => { try { readToolData(r); } catch (e) { return e as ToolRefusal; } throw new Error('did not refuse'); };

describe('reading a tool result', () => {
  it('takes structuredContent as the payload, and leaves the prose alone', () => {
    expect(readToolData({ content: text('2 saved addresses'), structuredContent: { addresses: [1, 2] } })).toEqual({ addresses: [1, 2] });
  });
  it('keeps Food\'s inner data next to its siblings', () => {
    expect(readToolData({ content: [], structuredContent: { data: { items: [] }, addressId: 'a' } })).toEqual({ data: { items: [] }, addressId: 'a' });
  });
  it('unwraps an envelope, in structuredContent or as text, with the fields beside data', () => {
    expect(readToolData({ content: [], structuredContent: { success: true, data: { a: 1 } } })).toEqual({ a: 1 });
    expect(readToolData({ content: text(JSON.stringify({ success: true, data: { slots: [] }, booking: 7, message: 'ok' })) })).toEqual({ slots: [], booking: 7 });
    expect(readToolData({ content: text(JSON.stringify({ success: true, data: { slots: [] } })), structuredContent: {} })).toEqual({ slots: [] });
  });
  it("passes on Swiggy's own words and report id when it says no", () => {
    const e = refusal({ isError: true, content: text(JSON.stringify({ success: false, error: { message: 'Restaurant is closed', reportId: 'r-9' } })) });
    expect([e.message, e.reportId]).toEqual(['Restaurant is closed', 'r-9']);
    expect(refusal({ content: [], structuredContent: { success: false, error: { message: 'Out of stock' } } }).message).toBe('Out of stock');
    expect(refusal({ isError: true, content: text('Plain words') }).message).toBe('Plain words');
  });
  it('does not take an unreadable answer for success', () => {
    expect(() => readToolData({ content: text('Done!') })).toThrow('without data');
  });
});

describe('what a failure means', () => {
  it('tells sign-in, rate limit, outage and refusal apart', () => {
    const kinds = [401, 419, 403, 429, 500, 504, 400].map((s) => classify(new SwiggyHttpError(s)).kind);
    expect(kinds).toEqual(['auth', 'signed_out', 'forbidden', 'busy', 'unreachable', 'unreachable', 'contract']);
    expect(classify(new ToolRefusal('Item is sold out')).kind).toBe('refused');
    expect(classify(new TypeError('fetch failed')).kind).toBe('unreachable');
  });
  it('never takes a timeout for a no: the order may have gone through', () => {
    expect(classify(new ToolRefusal('Upstream timeout while placing the order')).kind).toBe('unreachable');
    expect(classify(new ToolRefusal('The request timed out')).kind).toBe('unreachable');
  });
  it("tells the SDK's own timeout from Swiggy's sign-in error, which share a code", () => {
    expect(classify(new McpError(-32001, 'Request timed out', { timeout: 15000 })).kind).toBe('unreachable');
    expect(classify(new McpError(-32001, 'Unauthorized')).kind).toBe('auth');
    expect(classify(new McpError(-32000, 'Connection closed')).kind).toBe('unreachable');
    expect(classify(new McpError(-32000, 'Too many requests')).kind).toBe('busy');
  });
  it('does not show people a schema error', () => {
    expect(classify(new ToolRefusal('MCP error -32602: Input validation error: …')).kind).toBe('contract');
  });
});

describe('trying again', () => {
  it('sends orders, bookings, confirmations and new addresses once', () => {
    expect(['place_food_order', 'checkout', 'book_table', 'confirm_order', 'create_address'].some(mayRetry)).toBe(false);
    expect(['get_food_cart', 'update_food_cart', 'search_menu', 'check_payment_status'].every(mayRetry)).toBe(true);
  });
  it('waits longer each time, and as long as Retry-After says', () => {
    expect([0, 1, 2].map((n) => backoffMs(n, 0))).toEqual([500, 1000, 2000]);
    expect(backoffMs(0, 1)).toBe(750);
    expect(retryAfterMs('7')).toBe(7000);
    expect(retryAfterMs('Fri, 01 Jan 2027 00:00:10 GMT', Date.parse('2027-01-01T00:00:00Z'))).toBe(10_000);
    expect(retryAfterMs(null)).toBeNull();
  });
});
