/**
 * The Bell MCP server: one per session, built for the person who signed in.
 *
 * - Tools call the same services as the app's API, so every rule (cut-offs, curfews, one
 *   kitchen, canteen slots, night-run temperature, women-only desks) and every access check is
 *   the app's own.
 * - MCP is for people and assistants reaching Bell. The operational loop (lock, pricing, payment,
 *   Swiggy dispatch, Ledger scans, "Ready") is never driven through MCP.
 * - What a session can see depends on its Principal: students get ordering tools, kitchen staff
 *   their run sheets, college admins their own college's Ledger, ops everything.
 * - Nothing that spends money or changes data happens without the person confirming
 *   (elicitation, or an explicit confirm field for clients without it). Payment always happens
 *   in the Bell app.
 * - Runs and orders are subscribable resources: the client is told when they change.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { HttpException } from '@nestjs/common';
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { completable } from '@modelcontextprotocol/sdk/server/completable.js';
import type { CallToolResult, ReadResourceResult } from '@modelcontextprotocol/sdk/types.js';
import { SubscribeRequestSchema, UnsubscribeRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client';
import { campuses, runs } from '../db/schema';
import type { Clock } from '../common/tokens';
import { assertCampusAdmin, isOps, type Principal, type Role } from '../common/auth';
import { addDays, istAt, istClock, istDate } from '../domain/time';
import * as ledger from '../services/ledger-queries';
import { menuFactorHint, previewMessMenu, MEALS } from '../services/mess-menu';
import type { CatalogService } from '../services/catalog.service';
import type { OrdersService } from '../services/orders.service';
import type { FulfilmentService } from '../services/fulfilment.service';
import type { AdminService } from '../services/admin.service';
import type { AccountService } from '../services/account.service';
import { CampusLookupError, resolveCampus } from './campus';
import type { McpLiveFeed } from './live-feed';
import { ORDERING_GUIDE, SERVER_INSTRUCTIONS } from './guide';

export interface BellMcpDeps {
  db: Db; clock: Clock; catalog: CatalogService; orders: OrdersService; fulfilment: FulfilmentService;
  admin: AdminService; account: AccountService; feed: McpLiveFeed;
  /** Where the Bell app lives, for links such as "pay in the app". */
  appUrl: string;
}

const ADMIN: Role[] = ['campus_admin', 'college_admin'];
const LEDGER: Role[] = ['campus_admin', 'college_admin', 'kitchen_staff'];
const zLane = z.enum(['L1', 'L2', 'L3']);
const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD');
const zMonth = z.string().regex(/^\d{4}-\d{2}$/, 'YYYY-MM');
const zId = z.string().uuid();
const items = z.array(z.object({ menu_item_id: zId, quantity: z.number().int().min(1).max(10) })).min(1).max(15)
  .describe('Dishes from the run menu (run_menu), each with a quantity');
const orderShape = {
  run_id: zId.describe('The run, from whats_on'),
  items,
  pickup_point_id: zId.optional().describe("Where to collect. Defaults to the student's saved desk"),
  group_code: z.string().min(6).max(12).optional().describe('A Huddle group link code, to join a friend\'s group order'),
  use_credits: z.boolean().optional().describe('Spend Huddle credit first'),
  slot_at: z.string().datetime().optional().describe('Canteen runs with pickup slots: the slot start (from run_menu slots). Omitted: the earliest slot with space'),
};

/** Tool results: JSON text for any client, plus structuredContent for clients that read it. */
function ok(data: unknown): CallToolResult {
  const plain = JSON.parse(JSON.stringify(data ?? null));
  const structured = plain && typeof plain === 'object' && !Array.isArray(plain) ? plain : { result: plain };
  return { content: [{ type: 'text', text: JSON.stringify(plain, null, 2) }], structuredContent: structured };
}

/** A refusal or rule error, in Bell's stable codes, with the next thing to try when we know it. */
function fail(code: string, message: string, extra: Record<string, unknown> = {}): CallToolResult {
  const body = { error: { code, message, ...extra } };
  return { isError: true, content: [{ type: 'text', text: JSON.stringify(body, null, 2) }] };
}

function toFailure(e: unknown): CallToolResult {
  if (e instanceof CampusLookupError) return fail(e.code, e.message, e.candidates.length ? { candidates: e.candidates } : {});
  if (e instanceof HttpException) {
    const r = e.getResponse() as any;
    const { code, message, ...extra } = typeof r === 'object' ? r : { code: `http_${e.getStatus()}`, message: String(r) };
    return fail(code ?? `http_${e.getStatus()}`, Array.isArray(message) ? message.join('; ') : String(message), extra);
  }
  // Never leak internals (SQL, stack traces) to a client.
  console.error('[mcp] tool failed', e);
  return fail('internal', 'Something went wrong on Huddle\'s side. Try again.');
}

/** Deterministic "what to do instead" for Bell's rule errors, from the run's own data. */
const NEXT_STEP: Record<string, string> = {
  no_freezer: 'Pick a pickup point with a freezer (see pickupPoints with hasFreezer), or drop the frozen dish.',
  needs_cold_chain: 'Night runs ride in a Swiggy partner\'s hot bag, so chilled and frozen dishes are not on them. Drop it, or add a chilled drink from Instamart (same run).',
  slot_full: 'That pickup slot is full. Pick another from slots (each has places left), or omit slot_at for the earliest free one.',
  bad_slot: 'Use one of the slot start times in run_menu slots.',
  student_rewards_required: 'This college limits Huddle to Swiggy Student Rewards members. The person verifies their student ID in the Swiggy app, then tries again.',
  after_curfew: "This desk's hostel gate closes before the run arrives. Pick another desk or an earlier run.",
  run_full: 'Try nextRun, or join_waitlist if this is the last run of the night.',
  run_closed: 'Ordering has closed for this run. Use whats_on or snap_to_run for the next one.',
  small_basket: 'Items under ₹40 ride only in a basket of ₹40 or more, or in a group order. Add an item or use a group code.',
  one_kitchen: 'One order takes food from one kitchen (plus anything from Instamart). Split it into two orders.',
  no_pickup_point: 'Choose a pickup point (pickup_point_id) from run_menu.',
  bad_pickup_point: 'That desk does not serve this run. Choose one of the pickupPoints from run_menu.',
  sold_out: 'That dish is sold out for this run. Pick another from run_menu.',
  kitchen_closed: "That kitchen is closed when this run cooks. Pick a dish from another kitchen's menu.",
  past_cutoff: 'The cut-off has passed: the kitchen is already cooking.',
};

/** People read before they agree: an unanswered question waits five minutes, not the SDK's one. */
const ASK_TIMEOUT_MS = 5 * 60_000;

export function createBellMcpServer(d: BellMcpDeps, p: Principal): McpServer {
  const server = new McpServer(
    { name: 'swiggy-bell', title: 'Swiggy Huddle', version: '2.0.0' },
    { capabilities: { resources: { subscribe: true, listChanged: false }, completions: {} }, instructions: SERVER_INSTRUCTIONS },
  );
  // Which tool call we are inside, so a question to the person travels on that call's own stream. Sent
  // any other way it goes to the optional standalone stream, and a client without one waits for ever.
  const inCall = new AsyncLocalStorage<string | number>();
  const register = server.registerTool.bind(server) as (n: string, c: object, cb: (...a: any[]) => unknown) => unknown;
  (server as { registerTool: unknown }).registerTool = (n: string, c: object, cb: (...a: any[]) => unknown) =>
    register(n, c, (...a) => inCall.run(a[a.length - 1].requestId, () => cb(...a)));
  const has = (roles: Role[]) => isOps(p) || p.roles.some((r) => roles.includes(r.role));
  const today = () => istDate(d.clock.now());
  const tool = (fn: () => Promise<unknown>) => fn().then(ok, toFailure);

  /** The campus a request is about: the one named, else the user's own (or their staff campus). */
  const campusFor = async (input?: string) => {
    if (input) return resolveCampus(d.db, input);
    const own = p.campusId ?? p.roles.find((r) => r.campusId)?.campusId;
    if (!own) throw new CampusLookupError('campus_not_found', 'Say which campus (e.g. KIT-CHN). Use list_campuses to see them.');
    return resolveCampus(d.db, own);
  };
  /** Same rule as the app's /reports: staff see their own college; ops see every college. */
  const adminCampus = async (input: string | undefined, roles: Role[] = ADMIN) => {
    const c = await campusFor(input);
    assertCampusAdmin(p, c.id, roles);
    return c;
  };

  const canElicit = () => !!server.server.getClientCapabilities()?.elicitation;
  /** Ask the person directly (MCP elicitation). Returns null when the client cannot ask. */
  const ask = async (message: string, properties: Record<string, any>, required: string[]) => {
    if (!canElicit()) return null;
    const r = await server.server.elicitInput({ mode: 'form', message, requestedSchema: { type: 'object', properties, required } }, { timeout: ASK_TIMEOUT_MS, relatedRequestId: inCall.getStore() });
    return r.action === 'accept' ? (r.content ?? {}) : { declined: true as const };
  };

  // =====================================================================================
  // Everyone: browse runs, order, follow orders
  // =====================================================================================

  server.registerTool('list_campuses', {
    title: 'See colleges',
    description: 'Colleges on Huddle with their code, city and how students join (college email or code).',
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, () => tool(async () => ({ campuses: await d.catalog.listCampuses() })));

  server.registerTool('whats_on', {
    title: "See what's open",
    description: 'Upcoming runs on a campus: what can be ordered now, the order-by cut-off, ready time and places left. '
      + 'Lanes: L1 pickup inside the college, L2 hostel desks, L3 restaurant counter. Times are UTC ISO strings; campuses run on IST.',
    inputSchema: { campus: z.string().optional().describe('Campus code; defaults to your own'), lane: zLane.optional(), date: zDate.optional() },
    outputSchema: { campus: z.object({ code: z.string(), name: z.string() }).loose(), runs: z.array(z.object({ id: z.string(), name: z.string(), lane: z.string(), status: z.string(), canOrder: z.boolean(), placesLeft: z.number() }).loose()) },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, ({ campus, lane, date }) => tool(async () => {
    const c = await campusFor(campus);
    return { campus: { code: c.code, name: c.name }, runs: await d.catalog.listRuns(c.id, { lane, date }) };
  }));

  server.registerTool('run_menu', {
    title: 'See a menu',
    description: "A run's menu (dish ids, prices, hot/ambient/cold, sold out or kitchen closed), the pickup points it delivers to (women-only), and for canteen runs the pickup slots with places left.",
    inputSchema: { run_id: zId },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, ({ run_id }) => tool(() => d.catalog.runDetail(run_id)));

  server.registerTool('snap_to_run', {
    title: 'Find food for a time',
    description: '"I want food at 22:00" -> the nearest run with space on that lane (or the next later one). The alternative is normal Swiggy delivery now.',
    inputSchema: { campus: z.string().optional(), lane: zLane, time: z.string().regex(/^\d{2}:\d{2}$/).describe('HH:MM, IST'), date: zDate.optional() },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, ({ campus, lane, time, date }) => tool(async () => {
    const c = await campusFor(campus);
    return d.catalog.snap(c.id, lane, istAt(date ?? today(), time));
  }));

  const toOrderInput = (a: { run_id: string; items: { menu_item_id: string; quantity: number }[]; pickup_point_id?: string; group_code?: string; use_credits?: boolean; slot_at?: string }) => ({
    runId: a.run_id, handoverPointId: a.pickup_point_id, shareLinkCode: a.group_code, useCredits: a.use_credits, slotAt: a.slot_at,
    items: a.items.map((i) => ({ menuItemId: i.menu_item_id, quantity: i.quantity })),
  });
  /** A rule error with the concrete options from the run, so the next call can succeed. */
  const orderFailure = async (e: unknown, runId: string): Promise<CallToolResult> => {
    const f = toFailure(e);
    const body = JSON.parse((f.content[0] as { text: string }).text);
    const step = NEXT_STEP[body.error.code];
    if (step) {
      body.error.nextStep = step;
      if (['no_freezer', 'after_curfew', 'bad_pickup_point', 'no_pickup_point'].includes(body.error.code)) {
        const run = await d.catalog.runDetail(runId).catch(() => null);
        if (run) body.error.pickupPoints = run.pickupPoints;
      }
      if (['slot_full', 'bad_slot'].includes(body.error.code) && !body.error.slots) {
        const run = await d.catalog.runDetail(runId).catch(() => null);
        if (run?.slots) body.error.slots = run.slots;
      }
    }
    return { ...f, content: [{ type: 'text', text: JSON.stringify(body, null, 2) }] };
  };

  server.registerTool('quote_order', {
    title: 'Check the price',
    description: 'Checks an order against every Huddle rule and prices it: food, your own fee, credit used, total, and how much you save against normal on-demand delivery. Places nothing. '
      + 'On a rule error it says what to change (nextStep, and the desks you can choose).',
    inputSchema: orderShape,
    outputSchema: { totalPaise: z.number(), foodPaise: z.number(), feePaise: z.number(), youSavePaise: z.number(), run: z.object({ id: z.string(), name: z.string() }).loose(), pickupPoint: z.object({ id: z.string(), name: z.string() }).loose() },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async (a) => {
    try { return ok(await d.orders.quote(p.id, toOrderInput(a))); } catch (e) { return orderFailure(e, a.run_id); }
  });

  server.registerTool('place_order', {
    title: 'Place an order',
    description: 'Places a Huddle order after the person confirms the total. If no desk is given and none is saved, asks which desk. '
      + 'Returns the bag code and a link to pay in the Swiggy app; the order holds its place for 10 minutes until paid. '
      + 'Clients that cannot ask the person must first show the quote, then call again with confirm_total_paise equal to the quoted total.',
    inputSchema: { ...orderShape, confirm_total_paise: z.number().int().min(0).optional().describe('Only for clients without elicitation: the total the person agreed to') },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, async (a) => {
    const input = toOrderInput(a);
    // 1. A desk: given, saved, or asked for.
    if (!input.handoverPointId) {
      const me = await d.account.me(p.id).catch(() => null);
      const saved = me?.pickupPoint?.id;
      const run = await d.catalog.runDetail(input.runId).catch(() => null);
      // A counter hands over only its own kitchen's food, so a canteen order has one answer and no question.
      const dish = run?.menu.find((m) => m.id === input.items[0]?.menuItemId), theirs = (run?.pickupPoints ?? []).filter((pt) => pt.kitchenId && pt.kitchenId === dish?.kitchenId);
      const valid = theirs.length ? theirs : run?.pickupPoints ?? [];
      if (saved && valid.some((pt) => pt.id === saved)) input.handoverPointId = saved;
      else if (valid.length === 1) input.handoverPointId = valid[0].id;
      else if (valid.length > 1) {
        const pick = await ask('Where do you want to collect your food?', {
          pickup_point_id: { type: 'string', title: 'Pickup point', oneOf: valid.map((pt) => ({ const: pt.id, title: `${pt.name}${pt.womenOnly ? " (women's hostel)" : ''}` })) },
        }, ['pickup_point_id']);
        if (!pick) return fail('no_pickup_point', 'Choose a pickup point.', { nextStep: NEXT_STEP.no_pickup_point, pickupPoints: valid });
        if ('declined' in pick) return fail('cancelled', 'No order placed.');
        input.handoverPointId = String(pick.pickup_point_id);
      }
    }
    // 2. The price the person agrees to.
    let quote: Awaited<ReturnType<OrdersService['quote']>>;
    try { quote = await d.orders.quote(p.id, input); } catch (e) { return orderFailure(e, a.run_id); }
    const when = istClock(new Date(quote.slot?.at ?? quote.run.readyAt));
    const summary = `${quote.lines.map((l) => `${l.quantity} × ${l.name}`).join(', ')} from ${quote.kitchen.name}. Collect at ${quote.pickupPoint.name}, ${when}. `
      + `Total ₹${(quote.totalPaise / 100).toFixed(2)} (food ₹${(quote.foodPaise / 100).toFixed(2)} + fee ₹${(quote.feePaise / 100).toFixed(2)}${quote.creditUsedPaise ? ` − credit ₹${(quote.creditUsedPaise / 100).toFixed(2)}` : ''}). `
      + `Free to cancel until ${istClock(new Date(quote.run.orderBy))}.`;
    const answer = await ask(`${summary} Place this order? You pay in the Swiggy app.`, {
      confirm: { type: 'boolean', title: 'Place the order', description: `₹${(quote.totalPaise / 100).toFixed(2)}`, default: false },
    }, ['confirm']);
    if (answer === null) {
      if (a.confirm_total_paise !== quote.totalPaise) {
        return fail('confirmation_needed', 'Show this to the person and ask them to confirm. Then call place_order again with confirm_total_paise set to the total.', { quote, summary });
      }
    } else if ('declined' in answer || answer.confirm !== true) {
      return fail('cancelled', 'No order placed.');
    }
    // 3. Place it. Payment stays in the app.
    try {
      const r = await d.orders.create(p.id, input);
      const paid = r.order.status !== 'pending_payment';
      const uri = `bell://orders/${r.order.id}`;
      const result = ok({
        order: { id: r.order.id, bagCode: r.order.bagCode, status: r.order.status, run: r.order.run, pickupPoint: r.order.pickupPoint, totalPaise: r.order.receipt.totalPaise },
        payment: paid ? { status: 'paid_by_credit' } : { status: 'waiting', payInAppUrl: `${d.appUrl}/orders/${r.order.id}?pay=1`, holdsPlaceForMinutes: 10 },
        follow: `Subscribe to ${uri} to hear when it is paid, on its way and ready.`,
      });
      result.content.push({ type: 'resource_link', uri, name: `Huddle order ${r.order.bagCode}`, mimeType: 'application/json' });
      return result;
    } catch (e) { return orderFailure(e, a.run_id); }
  });

  server.registerTool('my_orders', {
    title: 'See your orders',
    description: 'Your recent Huddle orders with bag code, status, run, desk and ready time.',
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, () => tool(async () => ({ orders: await d.orders.listMine(p.id, 15) })));

  server.registerTool('order_status', {
    title: 'Track an order',
    description: 'One of your orders: status, when it can be collected (from the timetable, the Swiggy delivery partner\'s pickup, or the drop at the desk), the batch size (counts only), receipt, and whether it can still be cancelled.',
    inputSchema: { order_id: zId },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, ({ order_id }) => tool(() => d.orders.orderView(order_id, p.id)));

  server.registerTool('cancel_order', {
    title: 'Cancel an order',
    description: 'Cancels one of your orders before the run\'s order-by time, with a full refund and credit returned. Asks the person to confirm.',
    inputSchema: { order_id: zId, confirm: z.boolean().optional().describe('Only for clients without elicitation: true once the person agreed') },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, async ({ order_id, confirm }) => {
    try {
      const o = await d.orders.orderView(order_id, p.id);
      if (!o.canCancel) return fail('past_cutoff', 'This order can no longer be cancelled.', { status: o.status, nextStep: NEXT_STEP.past_cutoff });
      const answer = await ask(`Cancel ${o.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')}? You get ₹${(o.receipt.totalPaise / 100).toFixed(2)} back.`, {
        confirm: { type: 'boolean', title: 'Cancel the order', default: false },
      }, ['confirm']);
      if (answer === null ? confirm !== true : ('declined' in answer || answer.confirm !== true)) {
        return answer === null ? fail('confirmation_needed', 'Ask the person, then call again with confirm: true.') : fail('cancelled', 'Order kept.');
      }
      return ok(await d.orders.cancel(p.id, order_id));
    } catch (e) { return toFailure(e); }
  });

  server.registerTool('last_bite_nearby', {
    title: 'Find half-price food',
    description: 'Bags nobody collected, at half price, at a pickup point (defaults to your saved desk).',
    inputSchema: { pickup_point_id: zId.optional() },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, ({ pickup_point_id }) => tool(async () => {
    const me = await d.account.me(p.id);
    const point = pickup_point_id ?? me.pickupPoint?.id;
    if (!point) throw new CampusLookupError('campus_not_found', 'No pickup point saved. Pass pickup_point_id.');
    return { listings: await d.fulfilment.lastBiteShelf(point) };
  }));

  server.registerTool('my_savings', {
    title: 'See your savings',
    description: 'What you saved against normal on-demand delivery fees, and your Huddle credit balance.',
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, () => tool(async () => ({ savings: await d.account.savings(p.id), credit: await d.account.credits(p.id) })));

  // =====================================================================================
  // Kitchen staff
  // =====================================================================================
  if (has(['kitchen_staff'])) {
    server.registerTool('kitchen_run_sheets', {
      title: 'Run sheets',
      description: "Your kitchen's run sheets for a day: dishes and counts per pickup point, and the bag codes to print on each order's sticker. Swiggy's delivery partner collects the sealed bags.",
      inputSchema: { date: zDate.optional() },
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, ({ date }) => tool(async () => ({ sheets: await d.fulfilment.kitchenSheets(p, date ?? today()) })));

    server.registerTool('kitchen_menus', {
      title: "Today's run menus",
      description: "Your dishes on each of a day's runs, with their sold-out switch.",
      inputSchema: { date: zDate.optional() },
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, ({ date }) => tool(async () => ({ menus: await d.fulfilment.kitchenMenus(p, date ?? today()) })));

    server.registerTool('set_sold_out', {
      title: 'Mark a dish sold out',
      description: 'Switches one of your dishes sold out (or back) for one run. It stays on the menu, greyed out.',
      inputSchema: { run_id: zId, menu_item_id: zId, sold_out: z.boolean() },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, ({ run_id, menu_item_id, sold_out }) => tool(() => d.fulfilment.setSoldOut(p, run_id, menu_item_id, sold_out)));
  }

  // =====================================================================================
  // College admins and ops: the Ledger, scoped to your own college
  // =====================================================================================
  const campusArg = z.string().optional().describe('Campus code; defaults to your own college');
  if (has(ADMIN)) {
    server.registerTool('campus_month_report', {
      title: 'Monthly college report',
      description: "The college's monthly page: orders delivered by lane, food and fee totals, group orders, on-time %, food age (minutes from packing to the desk, and drops over 45 minutes), credits and payouts. Counts only.",
      inputSchema: { campus: campusArg, month: zMonth.optional() },
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, ({ campus, month }) => tool(async () => { const c = await adminCampus(campus); return { campus: c.code, ...(await ledger.monthlyCampusReport(d.db, c.id, month ?? today().slice(0, 7))) }; }));

    server.registerTool('kitchen_on_time', {
      title: 'Kitchen on-time scores',
      description: 'Per kitchen on hostel runs: batches, packed by T-25, late notices, average minutes late, food-age breaches. Answers "why was a run late?"',
      inputSchema: { campus: campusArg, from: zDate.optional(), to: zDate.optional() },
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, ({ campus, from, to }) => tool(async () => { const c = await adminCampus(campus); return { campus: c.code, kitchens: await ledger.kitchenOnTime(d.db, c.id, from ?? addDays(today(), -30), to ?? today()) }; }));

    server.registerTool('pickup_point_density', {
      title: 'Pickup point demand',
      description: 'Orders per pickup point and per run, with a proposal where a desk is crowded (add a desk or run) or thin (merge).',
      inputSchema: { campus: campusArg, from: zDate.optional(), to: zDate.optional() },
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, ({ campus, from, to }) => tool(async () => { const c = await adminCampus(campus); return { campus: c.code, points: await ledger.density(d.db, c.id, from ?? addDays(today(), -30), to ?? today()) }; }));

    server.registerTool('attendant_payouts', {
      title: 'Desk attendant payouts',
      description: '₹1 per order to each hostel desk (the security or warden desk that already takes parcels), for a month.',
      inputSchema: { campus: campusArg, month: zMonth.optional() },
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, ({ campus, month }) => tool(async () => { const c = await adminCampus(campus); return { campus: c.code, payouts: await ledger.attendantPayouts(d.db, c.id, month ?? today().slice(0, 7)) }; }));

    server.registerTool('runs_on_day', {
      title: 'Runs on a day',
      description: 'Every run on your college for one day: order states, each kitchen and desk, packing, arrival and "Ready" times.',
      inputSchema: { campus: campusArg, date: zDate.optional() },
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, ({ campus, date }) => tool(async () => {
      const c = await adminCampus(campus);
      const ids = await d.db.select({ id: runs.id }).from(runs).where(sql`${runs.campusId} = ${c.id} and ${runs.serviceDate} = ${date ?? today()}`).orderBy(runs.readyAt);
      return { campus: c.code, date: date ?? today(), runs: await Promise.all(ids.map((r) => ledger.runSummary(d.db, r.id))) };
    }));

    server.registerTool('menu_factor_hint', {
      title: 'How a mess meal moves orders',
      description: 'For a mess meal (e.g. dinner "Upma, sambar"), how Huddle orders changed on past days with the same dishes: a suggested menu factor (1.0 normal, 1.3 = 30% more orders) and the days it is based on.',
      inputSchema: { campus: campusArg, meal: z.enum(MEALS as [string, ...string[]]), dishes: z.string().min(2).max(200) },
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, ({ campus, meal, dishes }) => tool(async () => { const c = await adminCampus(campus); return menuFactorHint(d.db, c.id, meal as any, dishes, today()); }));

    // Mess menu: campus admins only, the same rule as PUT /admin/campuses/:id/mess-menu.
    if (has(['campus_admin'])) {
      const dayShape = z.object({
        menu_date: zDate, meal: z.enum(MEALS as [string, ...string[]]), dishes: z.string().min(2).max(200),
        menu_factor: z.number().min(0.3).max(3).optional().describe('Leave out to learn it from history'),
      });
      const toDays = (days: z.infer<typeof dayShape>[]) => days.map((x) => ({ menuDate: x.menu_date, meal: x.meal, dishes: x.dishes, menuFactor: x.menu_factor }));

      server.registerTool('preview_mess_menu', {
        title: 'Preview a mess menu',
        description: 'Checks mess menu days before saving: cleans them up, fills each menu factor from history when not given, shows what each replaces, and lists problems. Saves nothing.',
        inputSchema: { campus: campusArg, days: z.array(dayShape).min(1).max(60) },
        outputSchema: {
          campus: z.string(), canSave: z.boolean(), problems: z.array(z.string()),
          days: z.array(z.object({ menuDate: z.string(), meal: z.string(), dishes: z.string(), menuFactor: z.number(), factorSource: z.string() }).loose()),
        },
        annotations: { readOnlyHint: true, openWorldHint: false },
      }, ({ campus, days }) => tool(async () => { const c = await adminCampus(campus, ['campus_admin']); return { campus: c.code, ...(await previewMessMenu(d.db, c.id, toDays(days), today())) }; }));

      server.registerTool('save_mess_menu', {
        title: 'Save a mess menu',
        description: 'Saves mess menu days after the person confirms (it feeds the forecast and run-open messages). Audited.',
        inputSchema: { campus: campusArg, days: z.array(dayShape).min(1).max(60), confirm: z.boolean().optional().describe('Only for clients without elicitation') },
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      }, async ({ campus, days, confirm }) => {
        try {
          const c = await adminCampus(campus, ['campus_admin']);
          const prev = await previewMessMenu(d.db, c.id, toDays(days), today());
          if (!prev.canSave) return fail('invalid_menu', 'Fix these first.', { problems: prev.problems });
          const replacing = prev.days.filter((x) => x.replaces).length;
          const answer = await ask(`Save ${prev.days.length} mess menu entries for ${c.name}${replacing ? ` (replacing ${replacing})` : ''}?`, {
            confirm: { type: 'boolean', title: 'Save the menu', default: false },
          }, ['confirm']);
          if (answer === null ? confirm !== true : ('declined' in answer || answer.confirm !== true)) {
            return answer === null ? fail('confirmation_needed', 'Show the preview, then call again with confirm: true.', { preview: prev }) : fail('cancelled', 'Nothing saved.');
          }
          return ok(await d.admin.putMessMenu(p, c.id, prev.days.map(({ menuDate, meal, dishes, menuFactor }) => ({ menuDate, meal, dishes, menuFactor }))));
        } catch (e) { return toFailure(e); }
      });
    }

    server.registerTool('add_calendar_event', {
      title: 'Add exam week, fest or holiday',
      description: 'Adds a calendar event for your college after the person confirms. Exam weeks raise the forecast and turn on the late exam run.',
      inputSchema: { campus: campusArg, kind: z.enum(['exam', 'fest', 'holiday']), label: z.string().min(2).max(80), start_date: zDate, end_date: zDate, confirm: z.boolean().optional() },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    }, async ({ campus, kind, label, start_date, end_date, confirm }) => {
      try {
        const c = await adminCampus(campus);
        if (end_date < start_date) return fail('bad_dates', 'end_date is before start_date');
        const answer = await ask(`Add "${label}" (${kind}) for ${c.name}, ${start_date} to ${end_date}?`, { confirm: { type: 'boolean', title: 'Add it', default: false } }, ['confirm']);
        if (answer === null ? confirm !== true : ('declined' in answer || answer.confirm !== true)) {
          return answer === null ? fail('confirmation_needed', 'Ask the person, then call again with confirm: true.') : fail('cancelled', 'Nothing added.');
        }
        return ok(await d.admin.addCalendar(p, c.id, { kind, label, startDate: start_date, endDate: end_date }));
      } catch (e) { return toFailure(e); }
    });
  }

  if (has(LEDGER)) {
    server.registerTool('waste_report', {
      title: 'Waste report',
      description: 'For one day: per run, bags delivered, Last-Bite listed and sold, and food thrown away.',
      inputSchema: { campus: campusArg, date: zDate.optional() },
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, ({ campus, date }) => tool(async () => { const c = await adminCampus(campus, LEDGER); return { campus: c.code, date: date ?? today(), runs: await ledger.wasteReport(d.db, c.id, date ?? today()) }; }));

    server.registerTool('trace_bag', {
      title: 'Trace a bag',
      description: "Every Ledger scan for one of your college's bags, from payment to collection. A missing bag is traced to its last scan. People's names are not shown outside the Swiggy app.",
      inputSchema: { bag_code: z.string().min(5).max(9).describe('Bag code like K7Q-2M4') },
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, ({ bag_code }) => tool(async () => {
      const t = await ledger.traceBag(d.db, bag_code);
      // Another college's bag looks exactly like a bag that does not exist (same as /reports).
      const mine = t && (isOps(p) || p.roles.some((r) => LEDGER.includes(r.role) && r.campusId === t.order.campus_id));
      if (!t || !mine) throw new CampusLookupError('campus_not_found', `No bag ${bag_code.toUpperCase()} on your college.`);
      if (isOps(p)) return t;
      // DPDP: data minimisation. Names stay in the Bell app; the trace keeps who did what by role.
      const { collected_by, ...order } = t.order;
      return {
        order: { ...order, collected: !!collected_by },
        events: t.events.map(({ actor, ...e }: any) => ({ ...e, byStaff: !!actor })),
        lastScan: t.lastScan ? { type: t.lastScan.type, occurred_at: t.lastScan.occurred_at } : null,
      };
    }));
  }

  if (isOps(p)) {
    server.registerTool('ops_colleges', {
      title: 'Every college at a glance',
      description: 'Huddle ops: every college with members, new this week, orders and value this month, on-time %, Last-Bite and today\'s runs. Counts only.',
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, () => tool(() => d.admin.opsColleges()));
  }

  // =====================================================================================
  // Resources (and live subscriptions)
  // =====================================================================================
  const json = (uri: string, data: unknown): ReadResourceResult => ({ contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(data, null, 2) }] });
  const campusCodes = async (prefix: string) => (await d.db.select({ code: campuses.code }).from(campuses).where(eq(campuses.active, true)))
    .map((c) => c.code).filter((c) => c.toLowerCase().startsWith((prefix ?? '').toLowerCase()));

  server.registerResource('ordering-rules', 'bell://guide/ordering-rules', {
    title: 'How Huddle ordering works', description: 'Runs, lanes, cut-offs, pickup, fees, and every rule error code with what to do.', mimeType: 'text/markdown',
  }, (uri) => ({ contents: [{ uri: uri.href, mimeType: 'text/markdown', text: ORDERING_GUIDE }] }));

  server.registerResource('me', 'bell://me', {
    title: 'Me', description: 'Your Huddle profile: college, saved pickup point and staff roles.', mimeType: 'application/json',
  }, async (uri) => {
    // The person's own profile, minus contact details the client does not need.
    const { phone: _phone, verification, ...me } = await d.account.me(p.id);
    return json(uri.href, { ...me, verifiedVia: verification.via, verifiedUntil: verification.until });
  });

  server.registerResource('campus', new ResourceTemplate('bell://campus/{code}', {
    list: async () => ({ resources: (await d.catalog.listCampuses()).map((c) => ({ uri: `bell://campus/${c.code}`, name: c.name, mimeType: 'application/json' })) }),
    complete: { code: campusCodes },
  }), { title: 'College profile', description: 'Lanes, pickup points (gate closing time), kitchens and upcoming exam weeks or holidays.', mimeType: 'application/json' },
  async (uri, { code }) => { const c = await resolveCampus(d.db, String(code)); return json(uri.href, await d.catalog.campusProfile(c.id)); });

  const readRun = async (id: string) => d.catalog.runDetail(id);
  const readOrder = async (id: string) => d.orders.orderView(id, p.id);

  server.registerResource('run', new ResourceTemplate('bell://runs/{run_id}', {
    list: async () => {
      const own = p.campusId ?? p.roles.find((r) => r.campusId)?.campusId;
      if (!own) return { resources: [] };
      const list = await d.catalog.listRuns(own, {});
      return { resources: list.slice(0, 20).map((r) => ({ uri: `bell://runs/${r.id}`, name: `${r.name} · ${r.serviceDate}`, mimeType: 'application/json' })) };
    },
  }), { title: 'Run', description: 'A run with its menu, status and places left. Subscribe to hear when it opens, locks, sells out a dish or closes.', mimeType: 'application/json' },
  async (uri, { run_id }) => json(uri.href, await readRun(String(run_id))));

  server.registerResource('order', new ResourceTemplate('bell://orders/{order_id}', {
    list: async () => ({ resources: (await d.orders.listMine(p.id, 10)).map((o) => ({ uri: `bell://orders/${o.id}`, name: `${o.run} · bag ${o.bagCode} · ${o.status}`, mimeType: 'application/json' })) }),
  }), { title: 'My order', description: 'One of your orders. Subscribe to hear when it is paid, picked up by the Swiggy partner, dropped at the desk, "Ready" and collected.', mimeType: 'application/json' },
  async (uri, { order_id }) => json(uri.href, await readOrder(String(order_id))));

  // resources/subscribe: check the reader may see it, then watch it.
  server.server.setRequestHandler(SubscribeRequestSchema, async (req, extra) => {
    const uri = req.params.uri;
    const m = /^bell:\/\/(runs|orders)\/([0-9a-f-]{36})$/i.exec(uri);
    if (!m) throw new Error('Only bell://runs/{id} and bell://orders/{id} can be subscribed to');
    await (m[1] === 'runs' ? readRun(m[2]) : readOrder(m[2])); // throws if missing or not yours
    await d.feed.subscribe(extra.sessionId ?? 'default', uri, (u) => server.server.sendResourceUpdated({ uri: u }));
    return {};
  });
  server.server.setRequestHandler(UnsubscribeRequestSchema, async (req, extra) => {
    d.feed.unsubscribe(extra.sessionId ?? 'default', req.params.uri);
    return {};
  });

  // =====================================================================================
  // Prompts: one-click workflows
  // =====================================================================================
  const userMsg = (text: string) => ({ messages: [{ role: 'user' as const, content: { type: 'text' as const, text } }] });

  server.registerPrompt('plan_my_order', {
    title: 'Plan my order',
    description: 'Find the right run for a craving and a time, price it, and place it once you agree.',
    argsSchema: { craving: z.string().optional().describe('e.g. "something spicy", "cold coffee"'), time: z.string().optional().describe('When you want it, e.g. 22:00') },
  }, ({ craving, time }) => userMsg(
    `I want ${craving || 'something to eat'}${time ? ` around ${time}` : ''}. Use whats_on${time ? ' and snap_to_run' : ''} to find a run I can still order on, `
    + 'run_menu to pick dishes (skip sold out or kitchen closed), and quote_order to show me the price. '
    + 'If a rule blocks it, follow the nextStep the tool gives. Only call place_order after I agree to the total; I pay in the Swiggy app.'));

  // For a student who connected both Bell's MCP and Swiggy's MCP (mcp.swiggy.com/food) to their
  // own assistant: tonight's Bell run first, normal Swiggy when the run is closed or full.
  server.registerPrompt('bell_run_or_swiggy', {
    title: "Tonight's Huddle run, or Swiggy",
    description: "Order from tonight's Huddle run; if it is closed or full, order normally on Swiggy (needs Swiggy's own MCP connected too).",
    argsSchema: { craving: z.string().optional().describe('e.g. "biryani", "something cold"') },
  }, ({ craving }) => userMsg(
    `I want ${craving || 'dinner'} tonight. First use Huddle: whats_on to find a run I can still order on tonight, run_menu to pick dishes, `
    + 'and quote_order to show me the Huddle price. Only call place_order after I agree; I pay in the Swiggy app. '
    + 'If no Huddle run tonight can take my order (closed, full, or nothing I want), say so, then use the Swiggy tools from Swiggy\'s own MCP: '
    + 'search_restaurants near my saved address, get_restaurant_menu, update_food_cart, then get_food_cart to show me Swiggy\'s full bill. '
    + 'Tell me both prices so I can choose. Never place a Swiggy order until I say yes to the exact amount; Swiggy orders cannot be cancelled.'));

  if (has(ADMIN)) {
    const campusPromptArg = completable(z.string().describe('Campus code'), campusCodes);
    server.registerPrompt('weekly_college_review', {
      title: 'Weekly college review',
      description: 'A one-page review of the last 7 days: on-time, waste, demand per desk, and the three things to fix first.',
      argsSchema: { campus: campusPromptArg },
    }, ({ campus }) => userMsg(
      `Review the last 7 days of Huddle at ${campus}. Use campus_month_report, kitchen_on_time (from ${addDays(today(), -7)} to ${today()}), `
      + `pickup_point_density, and waste_report for each day. Write: what went well, what went wrong (late kitchens, food-age breaches, slow Swiggy pickups, waste, crowded or thin desks), `
      + 'and the three most useful actions with the numbers behind each. Counts only, no names.'));

    server.registerPrompt('why_was_this_run_late', {
      title: 'Why was this run late?',
      description: 'Explains a late hostel run from the Ledger: which kitchen, how late, rider and desk times.',
      argsSchema: { campus: campusPromptArg, date: z.string().describe('YYYY-MM-DD') },
    }, ({ campus, date }) => userMsg(
      `On ${date} at ${campus}, which runs were late and why? Use runs_on_day for that date and kitchen_on_time for the week before it. `
      + 'For each late run, give the chain: packed time vs T-25, rider pickup, desk arrival vs ready time, and "Ready" sent. End with one fix.'));
  }
  if (has(LEDGER)) {
    server.registerPrompt('trace_missing_bag', {
      title: 'Trace a missing bag',
      description: 'Where a bag went, scan by scan, and what to do about it.',
      argsSchema: { bag_code: z.string().describe('Bag code like K7Q-2M4') },
    }, ({ bag_code }) => userMsg(
      `A student says bag ${bag_code} is missing. Use trace_bag. Say where it was last scanned and by whom (role), whether it was collected or went to Last-Bite, `
      + 'and the next step: check the desk shelf, a delegate collection, or a missing_bag credit for ops to approve.'));
  }

  return server;
}
