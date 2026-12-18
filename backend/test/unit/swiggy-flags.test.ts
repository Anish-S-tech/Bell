import { afterEach, describe, expect, it } from 'vitest';
import { swiggyBatchOrders, swiggyEnvironment, swiggyOrdering } from '../../src/swiggy/flags';

const saved = { ...process.env };
afterEach(() => { process.env = { ...saved }; });
const set = (env: Record<string, string | undefined>) => { for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } };

describe('Swiggy ordering switches', () => {
  it('is off without a Swiggy server', () => {
    set({ SWIGGY_MCP_URL: undefined, SWIGGY_ORDERING: 'on' });
    expect(swiggyEnvironment()).toBe('off');
    expect(swiggyOrdering()).toBe(false);
  });
  it('orders by default on the stand-in and staging, never by default on production', () => {
    set({ SWIGGY_MCP_URL: 'http://localhost:3901', SWIGGY_ORDERING: undefined, SWIGGY_BATCH_ORDERS: undefined, SWIGGY_ENV: undefined });
    expect([swiggyEnvironment(), swiggyOrdering(), swiggyBatchOrders()]).toEqual(['stand-in', true, true]);
    set({ SWIGGY_MCP_URL: 'https://mcp-staging.swiggy.com' });
    expect([swiggyEnvironment(), swiggyOrdering()]).toEqual(['staging', true]);
    set({ SWIGGY_MCP_URL: 'https://mcp.swiggy.com' });
    expect([swiggyEnvironment(), swiggyOrdering(), swiggyBatchOrders()]).toEqual(['production', false, false]);
  });
  it('never treats the live Swiggy host as staging, even with SWIGGY_ENV=staging', () => {
    set({ SWIGGY_MCP_URL: 'https://mcp.swiggy.com', SWIGGY_ENV: 'staging', SWIGGY_ORDERING: undefined, SWIGGY_BATCH_ORDERS: undefined });
    expect([swiggyEnvironment(), swiggyOrdering(), swiggyBatchOrders()]).toEqual(['production', false, false]);
    set({ SWIGGY_MCP_URL: 'https://MCP.Swiggy.com/' });
    expect(swiggyEnvironment()).toBe('production');
    // The override still works for a staging host whose name does not say so.
    set({ SWIGGY_MCP_URL: 'https://mcp-stg.swiggy.com' });
    expect([swiggyEnvironment(), swiggyOrdering()]).toEqual(['staging', true]);
  });
  it('turns on production ordering only when asked', () => {
    set({ SWIGGY_MCP_URL: 'https://mcp.swiggy.com', SWIGGY_ORDERING: 'on', SWIGGY_BATCH_ORDERS: undefined });
    expect([swiggyOrdering(), swiggyBatchOrders()]).toEqual([true, false]);
    set({ SWIGGY_MCP_URL: 'http://localhost:3901', SWIGGY_ORDERING: 'off' });
    expect(swiggyOrdering()).toBe(false);
  });
});
