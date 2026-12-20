/**
 * Ledger MCP server (read-only, stdio) for Bell ops and developers on a machine with database
 * access. It sees every college, so it is an ops tool. Deans, canteen managers and students use
 * the hosted Bell MCP server at /mcp instead, which signs them in and shows only their own data.
 * Same queries as the HTTP reports.
 *
 * Run: npm run mcp:ledger   (stdio transport)
 * Connection: DATABASE_URL_READONLY (a read-only Postgres role). Only a development machine
 * (NODE_ENV=development) may fall back to DATABASE_URL.
 * Every session is also forced read-only, so no tool can change data.
 */
import 'dotenv/config';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { Pool } from 'pg';
import { z } from 'zod';
import { createDb } from '../db/client';
import * as ledger from '../services/ledger-queries';
import { isDevelopment } from '../common/env';
import { resolveCampus } from './campus';

// SEC-05: outside development, insist on a read-only database role.
const url = process.env.DATABASE_URL_READONLY ?? (isDevelopment() ? process.env.DATABASE_URL : undefined);
if (!url) throw new Error('Set DATABASE_URL_READONLY to a read-only Postgres role (DATABASE_URL is accepted only with NODE_ENV=development)');
// Read-only is set as a startup option, so it applies to this server's own connections only.
const pool = new Pool({ connectionString: url, max: url.includes(':5433/') ? 1 : 3, options: '-c default_transaction_read_only=on' });
const db = createDb(pool);

const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.now() + 330 * 60_000 - n * 86_400_000).toISOString().slice(0, 10);
const json = (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] });

/** Exact code or id, or a name that matches exactly one campus; never a guess (see resolveCampus). */
async function campusId(code: string): Promise<string> {
  return (await resolveCampus(db, code)).id;
}

const server = new McpServer({ name: 'swiggy-bell-ledger', version: '1.0.0' });
const campus = z.string().describe('Campus code (e.g. KIT-CHN) or part of its name');
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

server.registerTool('list_campuses', {
  title: 'List campuses', description: 'Campuses on Bell, with code, mode and city.', inputSchema: {},
  annotations: { readOnlyHint: true },
}, async () => json((await pool.query('select code, name, city, mode, language from campuses where active order by name')).rows));

server.registerTool('campus_month_report', {
  title: 'Monthly campus report',
  description: "The college's monthly page: orders delivered by lane, food and fee totals, group orders, on-time %, food age (packing to desk), credits issued and payouts.",
  inputSchema: { campus, month: z.string().regex(/^\d{4}-\d{2}$/).optional().describe('YYYY-MM, default this month') },
  annotations: { readOnlyHint: true },
}, async ({ campus: c, month }) => json(await ledger.monthlyCampusReport(db, await campusId(c), month ?? today().slice(0, 7))));

server.registerTool('kitchen_on_time', {
  title: 'Kitchen on-time scores',
  description: 'Per kitchen: batches, packed by T-25, late notices, average minutes late, food-age breaches. Use to answer "why was a run late?"',
  inputSchema: { campus, from: ymd.optional().describe('default 30 days ago'), to: ymd.optional().describe('default today') },
  annotations: { readOnlyHint: true },
}, async ({ campus: c, from, to }) => json(await ledger.kitchenOnTime(db, await campusId(c), from ?? daysAgo(30), to ?? today())));

server.registerTool('waste_report', {
  title: 'Waste report',
  description: 'For one day: per run, bags delivered, Last-Bite listed and sold, and food thrown away.',
  inputSchema: { campus, date: ymd.optional().describe('default today') },
  annotations: { readOnlyHint: true },
}, async ({ campus: c, date }) => json(await ledger.wasteReport(db, await campusId(c), date ?? today())));

server.registerTool('pickup_point_density', {
  title: 'Pickup point density',
  description: 'Orders per pickup point and per run, with a proposal where a desk is crowded or thin.',
  inputSchema: { campus, from: ymd.optional(), to: ymd.optional() },
  annotations: { readOnlyHint: true },
}, async ({ campus: c, from, to }) => json(await ledger.density(db, await campusId(c), from ?? daysAgo(30), to ?? today())));

server.registerTool('trace_bag', {
  title: 'Trace a bag',
  description: 'Every Ledger scan for one bag code, from payment to collection. A missing bag is traced to its last scan.',
  inputSchema: { bag_code: z.string().describe('Bag code like K7Q-2M4') },
  annotations: { readOnlyHint: true },
}, async ({ bag_code }) => json((await ledger.traceBag(db, bag_code)) ?? { error: `No bag ${bag_code}` }));

server.registerTool('runs_on_day', {
  title: 'Runs on a day',
  description: 'Every run on a campus for one day: order states, each kitchen and pickup point, packing, arrival and "Ready" times.',
  inputSchema: { campus, date: ymd.optional() },
  annotations: { readOnlyHint: true },
}, async ({ campus: c, date }) => {
  const id = await campusId(c);
  const r = await pool.query('select id from runs where campus_id = $1 and service_date = $2 order by ready_at', [id, date ?? today()]);
  return json(await Promise.all(r.rows.map((x) => ledger.runSummary(db, x.id))));
});

server.registerTool('attendant_payouts', {
  title: 'Desk attendant payouts',
  description: '₹1 per order handed over at each drop desk, for a month.',
  inputSchema: { campus, month: z.string().regex(/^\d{4}-\d{2}$/).optional() },
  annotations: { readOnlyHint: true },
}, async ({ campus: c, month }) => json(await ledger.attendantPayouts(db, await campusId(c), month ?? today().slice(0, 7))));

async function main() {
  await server.connect(new StdioServerTransport());
  console.error('Swiggy Bell Ledger MCP server running on stdio (read-only).');
}
main().catch((e) => { console.error(e); process.exit(1); });
