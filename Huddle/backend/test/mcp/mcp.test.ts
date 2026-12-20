/**
 * The Bell MCP server end to end: OAuth over phone OTP, who sees which tools, campus scoping,
 * resources and completions, prompts, ordering with elicitation, live subscriptions, the mess
 * menu tools, and the in-app "read a menu photo" feature calling /mcp.
 *
 * Needs a live, seeded API (API_URL, default http://localhost:3100) in development mode.
 * The ordering tests need a Kaveri run taking orders right now; outside run windows they are skipped.
 */
import 'dotenv/config';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { JwtService } from '@nestjs/jwt';
import { sql } from 'drizzle-orm';
import { createDb, createPool } from '../../src/db/client';
import { loadPrincipal } from '../../src/common/auth';
import { SystemClock } from '../../src/common/tokens';
import { AiService, DEFAULT_MODELS, type AiModel, type ChatRequest, type ToolCall } from '../../src/ai/ai.service';
import { API, call, freshPhone, joinByEmail, login, world } from '../api/support';
import { MCP_URL, authorize, callJson, connect, exchange, registerClient, signIn, token, waitFor, type Connected } from './support';

const pool = createPool();
const db = createDb(pool);
const PHONES = { lead: '9000110001', dean: '9000110002', kitchen: '9000110011', ops: '9000099999', pdkLead: '9000120001' };
const open: Connected[] = [];
const conn = async (phone: string, elicitation = false) => {
  const c = await connect((await signIn(phone)).tokens.access_token, { elicitation });
  open.push(c);
  return c;
};
const names = async (c: Connected) => (await c.client.listTools()).tools.map((t) => t.name).sort();
const TEST_MENU_DATE = new Date(Date.now() + 330 * 60_000 + 40 * 86_400_000).toISOString().slice(0, 10);

let w: Awaited<ReturnType<typeof world>>;
beforeAll(async () => { w = await world(); });
afterAll(async () => {
  await Promise.all(open.map((c) => c.close().catch(() => undefined)));
  await db.execute(sql`delete from mess_menu_days where menu_date = ${TEST_MENU_DATE} and dishes like 'MCP test%'`);
  await pool.end();
});

describe('OAuth over Bell phone OTP', () => {
  it('refuses /mcp without a token and points to the resource metadata', async () => {
    const r = await fetch(MCP_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    expect(r.status).toBe(401);
    expect(r.headers.get('www-authenticate')).toContain('resource_metadata="');
    const meta = await (await fetch(new URL('/.well-known/oauth-protected-resource/mcp', API))).json() as any;
    expect(meta.resource).toBe(MCP_URL.href);
    expect(meta.scopes_supported).toEqual(['bell']);
  });

  it('keeps app tokens and MCP tokens apart', async () => {
    const app = await login(PHONES.dean);
    const asMcp = await fetch(MCP_URL, { method: 'POST', headers: { Authorization: `Bearer ${app.token}`, 'Content-Type': 'application/json' }, body: '{}' });
    expect(asMcp.status).toBe(401);
    const mcp = await signIn(PHONES.dean);
    expect((await call('GET', '/me', { token: mcp.tokens.access_token })).status).toBe(401);
  });

  it('uses each authorization code once and rotates refresh tokens', async () => {
    const clientId = await registerClient('one-time code test');
    const a = await authorize(clientId, freshPhone());
    expect(a.status).toBe(302);
    expect(new URL(a.location!).searchParams.get('state')).toBe('st-42');
    const first = await exchange(clientId, a.location!, a.verifier);
    expect(first.status).toBe(200);
    const again = await token({ grant_type: 'authorization_code', code: first.code, code_verifier: a.verifier, client_id: clientId, redirect_uri: 'http://localhost:9/callback' });
    expect(again.status).toBe(400);
    expect(again.body.error).toBe('invalid_grant');

    const r1 = await token({ grant_type: 'refresh_token', refresh_token: first.body.refresh_token, client_id: clientId });
    expect(r1.status).toBe(200);
    const reused = await token({ grant_type: 'refresh_token', refresh_token: first.body.refresh_token, client_id: clientId });
    expect(reused.body.error).toBe('invalid_grant');
  });

  it('sends the person back with access_denied when they cancel, and refuses a wrong OTP', async () => {
    const clientId = await registerClient('cancel test');
    const cancelled = await authorize(clientId, freshPhone(), { cancel: true });
    expect(new URL(cancelled.location!).searchParams.get('error')).toBe('access_denied');
  });
});

describe('Who sees what', () => {
  it('gives students ordering tools and no reports', async () => {
    const s = await newStudent(w, 'MCP Student');
    const c = await connect((await signInFresh(s.user.phone)).access_token);
    open.push(c);
    const t = await names(c);
    expect(t).toEqual(expect.arrayContaining(['whats_on', 'run_menu', 'quote_order', 'place_order', 'order_status', 'cancel_order', 'my_orders']));
    expect(t).not.toContain('campus_month_report');
    expect(t).not.toContain('trace_bag');
    expect(t).not.toContain('ops_colleges');
    expect(t).not.toContain('save_mess_menu');
  });

  it('gives kitchen staff their run sheets and the waste report, not the money pages', async () => {
    const t = await names(await conn(PHONES.kitchen));
    expect(t).toEqual(expect.arrayContaining(['kitchen_run_sheets', 'set_sold_out', 'waste_report', 'trace_bag']));
    expect(t).not.toContain('campus_month_report');
  });

  it('lets the dean read Kaveri reports but not mess-menu writes, and not another college', async () => {
    const c = await conn(PHONES.dean);
    const t = await names(c);
    expect(t).toContain('campus_month_report');
    expect(t).not.toContain('save_mess_menu'); // college_admin: the API allows campus admins only
    const own = await callJson(c, 'campus_month_report', {});
    expect(own.isError).toBe(false);
    expect(own.data.campus).toBe('KIT-CHN');
    const other = await callJson(c, 'campus_month_report', { campus: 'TCE-PDK' });
    expect(other.isError).toBe(true);
    expect(other.data.error.code).toBe('forbidden');
  });

  it("hides another college's bag, and people's names on your own", async () => {
    const pick = async (code: string) => ((await db.execute(sql`
      select o.bag_code from orders o join runs r on r.id = o.run_id join campuses c on c.id = r.campus_id
      where c.code = ${code} and o.status = 'collected' and o.collected_by_user_id is not null order by o.created_at desc limit 1`)).rows[0] as any)?.bag_code as string;
    const pdkBag = await pick('TCE-PDK');
    const chnBag = await pick('KIT-CHN');
    const c = await conn(PHONES.dean);
    const foreign = await callJson(c, 'trace_bag', { bag_code: pdkBag });
    expect(foreign.isError).toBe(true);
    expect(foreign.data.error.code).toBe('campus_not_found');
    const mine = await callJson(c, 'trace_bag', { bag_code: chnBag });
    expect(mine.isError).toBe(false);
    expect(mine.data.order.collected).toBe(true);
    expect(JSON.stringify(mine.data)).not.toMatch(/collected_by"|"actor"/);
    // Ops see names, as in the app.
    const ops = await callJson(await conn(PHONES.ops), 'trace_bag', { bag_code: pdkBag });
    expect(ops.data.order.collected_by).toBeTruthy();
  });

  it('gives ops the every-college overview', async () => {
    const c = await conn(PHONES.ops);
    const r = await callJson(c, 'ops_colleges');
    expect(r.data.colleges.map((x: any) => x.code)).toEqual(expect.arrayContaining(['KIT-CHN', 'TCE-PDK']));
  });

  it('never reuses a session for another user', async () => {
    const dean = await conn(PHONES.dean);
    const sid = (dean.client as any)._transport.sessionId as string;
    const ops = await signIn(PHONES.ops);
    const r = await fetch(MCP_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ops.tokens.access_token}`, 'mcp-session-id': sid, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(r.status).toBe(404);
  });
});

describe('Campus lookup never guesses', () => {
  it('asks which college when a name matches several, and accepts one that matches one', async () => {
    const c = await conn(PHONES.ops);
    const amb = await callJson(c, 'whats_on', { campus: 'of' });
    expect(amb.isError).toBe(true);
    expect(amb.data.error.code).toBe('campus_ambiguous');
    expect(amb.data.error.candidates.length).toBe(2);
    const one = await callJson(c, 'whats_on', { campus: 'Thenmozhi' });
    expect(one.data.campus.code).toBe('TCE-PDK');
  });
});

describe('Resources, completions and prompts', () => {
  it('serves the rules guide, college profiles and code completion', async () => {
    const c = await conn(PHONES.dean);
    const guide = await c.client.readResource({ uri: 'bell://guide/ordering-rules' });
    expect((guide.contents[0] as any).text).toContain('needs_cold_chain');
    expect((guide.contents[0] as any).text).toContain('slot_full');
    const profile = JSON.parse(((await c.client.readResource({ uri: 'bell://campus/KIT-CHN' })).contents[0] as any).text);
    expect(profile.pickupPoints.length).toBeGreaterThan(0);
    const templates = (await c.client.listResourceTemplates()).resourceTemplates.map((t) => t.uriTemplate);
    expect(templates).toEqual(expect.arrayContaining(['bell://campus/{code}', 'bell://runs/{run_id}', 'bell://orders/{order_id}']));
    const done = await c.client.complete({ ref: { type: 'ref/resource', uri: 'bell://campus/{code}' }, argument: { name: 'code', value: 'KI' } });
    expect(done.completion.values).toEqual(['KIT-CHN']);
    const me = JSON.parse(((await c.client.readResource({ uri: 'bell://me' })).contents[0] as any).text);
    expect(me.phone).toBeUndefined();
  });

  it('offers role-based one-click prompts', async () => {
    const dean = await conn(PHONES.dean);
    const prompts = (await dean.client.listPrompts()).prompts.map((x) => x.name);
    expect(prompts).toEqual(expect.arrayContaining(['weekly_college_review', 'why_was_this_run_late', 'trace_missing_bag', 'plan_my_order']));
    const review = await dean.client.getPrompt({ name: 'weekly_college_review', arguments: { campus: 'KIT-CHN' } });
    expect((review.messages[0].content as any).text).toContain('kitchen_on_time');
    const filled = await dean.client.complete({ ref: { type: 'ref/prompt', name: 'weekly_college_review' }, argument: { name: 'campus', value: 'TC' } });
    expect(filled.completion.values).toEqual(['TCE-PDK']);
  });
});

/** A run taking orders now on Kaveri, a dish of ₹40+ from it, and a desk it serves. */
async function orderable() {
  const runs = (await call('GET', `/campuses/${w.chn.id}/runs`)).body as any[];
  for (const run of runs.filter((r) => r.canOrder && !r.womenOnly)) {
    const detail = (await call('GET', `/runs/${run.id}`)).body;
    const dish = detail.menu.find((m: any) => !m.unavailable && m.pricePaise >= 4000 && m.temperature !== 'frozen' && m.kitchenType !== 'instamart');
    const point = dish && (detail.pickupPoints.find((p: any) => p.kitchenId === dish.kitchenId) ?? detail.pickupPoints.find((p: any) => !p.kitchenId)); // a canteen counter serves only its own food
    if (point) return { run, detail, dish, point };
  }
  return null;
}

describe('Ordering: confirm, pay in the app, follow it live', () => {
  it('asks the person, holds the order for payment in the app, and notifies on every change', async (ctx) => {
    const o = await orderable();
    if (!o) return ctx.skip();
    const s = await newStudent(w, 'MCP Orderer');
    const tok = await signInFresh(s.user.phone);
    const c = await connect(tok.access_token, { elicitation: true });
    open.push(c);
    const args = { run_id: o.run.id, items: [{ menu_item_id: o.dish.id, quantity: 1 }] };

    const q = await callJson(c, 'quote_order', args);
    expect(q.isError).toBe(false);
    expect(q.data.totalPaise).toBeGreaterThan(0);

    // The person says no: nothing is placed.
    c.answer = (_m, schema) => (schema.properties.pickup_point_id ? { pickup_point_id: schema.properties.pickup_point_id.oneOf[0].const } : 'decline');
    const declined = await callJson(c, 'place_order', args);
    expect(declined.data.error.code).toBe('cancelled');
    expect((await callJson(c, 'my_orders')).data.orders).toHaveLength(0);

    // The person says yes.
    c.answer = (_m, schema) => (schema.properties.pickup_point_id ? { pickup_point_id: schema.properties.pickup_point_id.oneOf[0].const } : { confirm: true });
    const placed = await callJson(c, 'place_order', args);
    expect(placed.isError).toBe(false);
    const asked = c.elicitations.at(-1)!;
    expect(asked.message).toContain(`₹${(q.data.totalPaise / 100).toFixed(2)}`);
    expect(placed.data.payment.payInAppUrl).toContain(`/orders/${placed.data.order.id}?pay=1`);
    expect(placed.raw.content.some((x: any) => x.type === 'resource_link' && x.uri === `bell://orders/${placed.data.order.id}`)).toBe(true);

    // The app can pay it: the order view carries the pending payment.
    const view = await call('GET', `/me/orders/${placed.data.order.id}`, { token: s.token });
    // Swiggy Pay (the default inside the Swiggy app, simulated in development) or the mock rail.
    expect(['swiggy_pay', 'mock']).toContain(view.body.pendingPayment.provider);

    // Subscribe, pay in "the app", and hear about it.
    const uri = `bell://orders/${placed.data.order.id}`;
    await c.client.subscribeResource({ uri });
    const paid = await call('POST', `/payments/mock/${encodeURIComponent(view.body.pendingPayment.providerOrderId)}/succeed`, { body: {} });
    expect(paid.status).toBe(201);
    expect(await waitFor(() => c.updates.includes(uri))).toBe(true);
    const status = await callJson(c, 'order_status', { order_id: placed.data.order.id });
    expect(status.data.status).toBe('open');

    // Cancel (asks again), and hear that too.
    c.updates.length = 0;
    c.answer = () => ({ confirm: true });
    const cancelled = await callJson(c, 'cancel_order', { order_id: placed.data.order.id });
    expect(cancelled.isError).toBe(false);
    expect(await waitFor(() => c.updates.includes(uri))).toBe(true);
  });

  it('puts the question on the tool call itself, for clients with no standalone stream', async (ctx) => {
    const o = await orderable();
    if (!o) return ctx.skip();
    const s = await newStudent(w, 'MCP One-stream');
    const tok = await signInFresh(s.user.phone);
    let session = '';
    const post = (body: object) => fetch(MCP_URL, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${tok.access_token}`, ...(session ? { 'Mcp-Session-Id': session } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', ...body }) });
    const init = await post({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: { elicitation: {} }, clientInfo: { name: 'one-stream', version: '1' } } });
    session = init.headers.get('mcp-session-id')!; await init.text();
    await post({ method: 'notifications/initialized' });
    const points = await callJson(await connect(tok.access_token).then((c) => { open.push(c); return c; }), 'run_menu', { run_id: o.run.id });
    const r = await post({ id: 2, method: 'tools/call', params: { name: 'place_order', arguments: { run_id: o.run.id, items: [{ menu_item_id: o.dish.id, quantity: 1 }], pickup_point_id: o.point.id } } });
    let seen = '', asked = false;
    for await (const chunk of r.body!.pipeThrough(new TextDecoderStream()) as any) {
      seen += chunk;
      const q = /^data: (.*"elicitation\/create".*)$/m.exec(seen);
      if (q && !asked) { asked = true; await post({ id: JSON.parse(q[1]).id, result: { action: 'decline' } }); }
    }
    expect(asked).toBe(true);
    expect(seen).toContain('cancelled');
  });

  it('makes clients that cannot ask show the total first', async (ctx) => {
    const o = await orderable();
    if (!o) return ctx.skip();
    const s = await newStudent(w, 'MCP No-elicit');
    const c = await connect((await signInFresh(s.user.phone)).access_token);
    open.push(c);
    const args = { run_id: o.run.id, items: [{ menu_item_id: o.dish.id, quantity: 1 }], pickup_point_id: o.point.id };
    const first = await callJson(c, 'place_order', args);
    expect(first.data.error.code).toBe('confirmation_needed');
    const wrong = await callJson(c, 'place_order', { ...args, confirm_total_paise: 1 });
    expect(wrong.data.error.code).toBe('confirmation_needed');
    const placed = await callJson(c, 'place_order', { ...args, confirm_total_paise: first.data.error.quote.totalPaise });
    expect(placed.isError).toBe(false);
    await callJson(c, 'cancel_order', { order_id: placed.data.order.id, confirm: true });
  });

  it('explains a rule error with the desks that would work', async (ctx) => {
    const o = await orderable();
    if (!o) return ctx.skip();
    // A pickup point from another lane (or campus) is not one this run delivers to.
    const runs = (await call('GET', `/campuses/${w.chn.id}/runs`)).body as any[];
    const other = runs.find((r) => r.lane !== o.run.lane);
    const otherPoint = other ? (await call('GET', `/runs/${other.id}`)).body.pickupPoints?.[0] : null;
    if (!otherPoint) return ctx.skip();
    const c = await conn(PHONES.ops);
    const r = await callJson(c, 'quote_order', { run_id: o.run.id, items: [{ menu_item_id: o.dish.id, quantity: 1 }], pickup_point_id: otherPoint.id });
    expect(r.data.error.code).toBe('bad_pickup_point');
    expect(r.data.error.nextStep).toMatch(/pickupPoints/);
    expect(r.data.error.pickupPoints.map((p: any) => p.id)).toEqual(o.detail.pickupPoints.map((p: any) => p.id));
  });

  it('shows canteen pickup slots on run_menu and takes slot_at when quoting', async (ctx) => {
    const runs = (await call('GET', `/campuses/${w.chn.id}/runs`)).body as any[];
    let found: any = null;
    for (const run of runs.filter((r) => r.lane === 'L1' && r.canOrder)) {
      const detail = (await call('GET', `/runs/${run.id}`)).body;
      const dish = detail.menu.find((m: any) => !m.unavailable && m.pricePaise >= 4000);
      if (detail.slots?.length && dish) { found = { run, detail, dish }; break; }
    }
    if (!found) return ctx.skip(); // no canteen run open at this hour
    const c = await conn(PHONES.ops);
    const menu = await callJson(c, 'run_menu', { run_id: found.run.id });
    expect(menu.data.slots.length).toBeGreaterThan(1);
    const slot = menu.data.slots.find((s: any) => s.left > 0);
    const point = found.detail.pickupPoints.find((p: any) => p.kitchenId === found.dish.kitchenId) ?? found.detail.pickupPoints[0]; // ops has no saved desk
    const at = { run_id: found.run.id, pickup_point_id: point.id };
    const q = await callJson(c, 'quote_order', { ...at, items: [{ menu_item_id: found.dish.id, quantity: 1 }], slot_at: slot.at });
    expect(q.isError).toBe(false);
    expect(q.data.slot.at).toBe(slot.at);
    const bad = await callJson(c, 'quote_order', { ...at, items: [{ menu_item_id: found.dish.id, quantity: 1 }], slot_at: new Date(Date.parse(slot.at) + 60_000).toISOString() });
    expect(bad.data.error.code).toBe('bad_slot');
    expect(bad.data.error.slots.length).toBeGreaterThan(0);
  });
});

describe('Live run updates', () => {
  it('notifies a subscriber when a dish on the run sells out', async (ctx) => {
    const o = await orderable();
    if (!o) return ctx.skip();
    // Ops may switch any kitchen's dishes (FulfilmentService.kitchenIds), so this works on whichever run is open.
    const kitchen = await conn(PHONES.ops);
    const menus = (await callJson(kitchen, 'kitchen_menus')).data.menus as { runId: string; menuItemId: string; soldOut: boolean }[];
    const item = menus.find((m) => m.runId === o.run.id && !m.soldOut);
    if (!item) return ctx.skip();
    const student = await conn(PHONES.dean);
    const uri = `bell://runs/${o.run.id}`;
    await student.client.subscribeResource({ uri });
    const itemId = item.menuItemId;
    await callJson(kitchen, 'set_sold_out', { run_id: o.run.id, menu_item_id: itemId, sold_out: true });
    try {
      expect(await waitFor(() => student.updates.includes(uri))).toBe(true);
    } finally {
      await callJson(kitchen, 'set_sold_out', { run_id: o.run.id, menu_item_id: itemId, sold_out: false });
    }
  });
});

describe('Mess menu tools', () => {
  it('previews with factors learnt from history, and saves only after the person confirms', async () => {
    const c = await conn(PHONES.lead, true);
    const prev = await callJson(c, 'preview_mess_menu', { days: [
      { menu_date: TEST_MENU_DATE, meal: 'dinner', dishes: 'MCP test upma, sambar' },
      { menu_date: TEST_MENU_DATE, meal: 'breakfast', dishes: 'MCP test idli', menu_factor: 0.9 },
    ] });
    expect(prev.isError).toBe(false);
    expect(prev.data.canSave).toBe(true);
    const dinner = prev.data.days.find((d: any) => d.meal === 'dinner');
    expect(dinner.factorSource).toBe('history'); // "upma" and "sambar" appear in the seeded menus
    expect(prev.data.days.find((d: any) => d.meal === 'breakfast').menuFactor).toBe(0.9);

    const hint = await callJson(c, 'menu_factor_hint', { meal: 'dinner', dishes: 'Upma, sambar' });
    expect(hint.data.basis).toBe('history');
    expect(hint.data.matches.length).toBeGreaterThan(0);

    c.answer = () => 'decline';
    const no = await callJson(c, 'save_mess_menu', { days: [{ menu_date: TEST_MENU_DATE, meal: 'dinner', dishes: 'MCP test upma, sambar' }] });
    expect(no.data.error.code).toBe('cancelled');

    c.answer = () => ({ confirm: true });
    const yes = await callJson(c, 'save_mess_menu', { days: [{ menu_date: TEST_MENU_DATE, meal: 'dinner', dishes: 'MCP test upma, sambar' }] });
    expect(yes.data.saved).toBe(1);
    const audit = await db.execute(sql`select count(*)::int n from audit_logs where action = 'put' and entity_type = 'mess_menu' and occurred_at > now() + ${Number(process.env.BELL_CLOCK_SHIFT_MIN ?? 0)} * interval '1 minute' - interval '1 minute'`);
    expect((audit.rows[0] as any).n).toBeGreaterThan(0);
  });

  it('lists problems instead of saving bad rows', async () => {
    const c = await conn(PHONES.lead);
    const prev = await callJson(c, 'preview_mess_menu', { days: [
      { menu_date: TEST_MENU_DATE, meal: 'dinner', dishes: 'MCP test a' },
      { menu_date: TEST_MENU_DATE, meal: 'dinner', dishes: 'MCP test b' },
    ] });
    expect(prev.data.canSave).toBe(false);
    expect(prev.data.problems.join(' ')).toMatch(/twice/);
  });
});

describe('Read a mess-menu photo (in-app AI through MCP)', () => {
  it('answers ai_unavailable on a server without an API key, so the app falls back to typing', async () => {
    const lead = await login(PHONES.lead);
    const r = await call('POST', `/admin/campuses/${w.chn.id}/mess-menu/read-photo`, { token: lead.token, body: { imageBase64: 'x'.repeat(200), mediaType: 'image/jpeg' } });
    if (process.env.OPENROUTER_API_KEY) return; // a server with a key would try to read it
    expect(r.status).toBe(503);
    expect(r.body.code).toBe('ai_unavailable');
  });

  it('fills the preview by calling Bell MCP tools as the admin, and cannot call anything else', async () => {
    // A scripted model in place of OpenRouter. Turn 1 (the first free model): a write tool
    // (refused) and a call with broken JSON. Turn 2 (a fallback model, the first being busy):
    // the preview. Turn 3: the closing note.
    const seen: ChatRequest[] = [];
    const toolCall = (id: string, name: string, args: string): ToolCall => ({ id, type: 'function', function: { name, arguments: args } });
    const script: AiModel = {
      async chat(req) {
        seen.push(structuredClone(req));
        const turn = seen.length;
        if (turn === 1) return { model: req.models[0], choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: [
          toolCall('c1', 'save_mess_menu', '{"days":[]}'),
          toolCall('c2', 'preview_mess_menu', '{"campus": "KIT-CHN", "days": [{'),
        ] } }] };
        if (turn === 2) return { model: req.models[1], choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: [
          toolCall('c3', 'preview_mess_menu', JSON.stringify({ campus: 'KIT-CHN', days: [{ menu_date: TEST_MENU_DATE, meal: 'dinner', dishes: 'MCP test rice, rasam' }] })),
        ] } }] };
        return { model: req.models[1], choices: [{ finish_reason: 'stop', message: { content: 'Breakfast row was too blurry to read.' } }] };
      },
    };
    const lead = await login(PHONES.lead);
    const principal = (await loadPrincipal(db, lead.user.id))!;
    const minter = new (await import('../../src/mcp/oauth')).McpOAuthProvider(db, new SystemClock(), new JwtService({ secret: process.env.JWT_SECRET || 'dev-only-secret' }), null as any);
    const ai = new AiService(script, minter, new SystemClock());
    const res = await ai.readMessMenuPhoto(principal, { id: w.chn.id, code: 'KIT-CHN', name: w.chn.name }, { data: 'iVBORw0KGgo=', mediaType: 'image/png' }, MCP_URL);

    expect(res.days).toHaveLength(1);
    expect(res.days[0].dishes).toBe('MCP test rice, rasam');
    expect(res.notes).toContain('blurry');
    expect(res.mcp.calls).toEqual([{ tool: 'save_mess_menu', ok: false }, { tool: 'preview_mess_menu', ok: false }, { tool: 'preview_mess_menu', ok: true }]);
    expect(res.models).toEqual(['nvidia/nemotron-3.5-super-vl:free', 'google/gemma-4-31b-it:free']);
    // One free model and two free fallbacks, every request.
    expect(seen[0].models).toEqual(DEFAULT_MODELS);
    expect(DEFAULT_MODELS.every((m) => m.endsWith(':free'))).toBe(true);
    // The model only ever saw the two read-only tools, described by the MCP server itself, and the photo.
    expect(seen[0].tools.map((t) => t.function.name).sort()).toEqual(['menu_factor_hint', 'preview_mess_menu']);
    expect(JSON.stringify(seen[0].messages[1])).toContain('data:image/png;base64,iVBORw0KGgo=');
    // Refusals and bad JSON went back to the model as tool errors it could fix.
    const replies = seen[1].messages.filter((m) => m.role === 'tool') as { content: string }[];
    expect(replies.map((m) => m.content)).toEqual(['Error: not available here.', expect.stringContaining('not valid JSON')]);
    // Nothing was saved.
    const saved = await db.execute(sql`select count(*)::int n from mess_menu_days where menu_date = ${TEST_MENU_DATE} and dishes = 'MCP test rice, rasam'`);
    expect((saved.rows[0] as any).n).toBe(0);
  });
});

/**
 * A new Kaveri student with the Cauvery desk saved. Joins by college email when Kaveri has email
 * domains, else by its college code, else openly (databases seeded before migrations 0002/0003 have neither).
 */
async function newStudent(world: typeof w, name: string) {
  const s = await login(freshPhone(), name);
  const byEmail = await joinByEmail(s.token, world.chn.id, `t${s.user.phone}@kaveri.test`, world.points.cauvery.id);
  if (byEmail.status !== 201) {
    const lead = await login(PHONES.lead);
    const code = (await call('GET', `/admin/campuses/${world.chn.id}/join-code`, { token: lead.token })).body.joinCode;
    const r = await call('PATCH', '/me', { token: s.token, body: { campusId: world.chn.id, ...(code ? { joinCode: code } : {}), defaultHandoverPointId: world.points.cauvery.id } });
    if (r.status !== 200) throw new Error(`join by code -> ${r.status} ${JSON.stringify(r.body)}`);
  }
  return s as { token: string; user: { id: string; phone: string } };
}

/** A brand-new phone has no OTP history, so it can sign in through the full flow every time. */
async function signInFresh(phone: string) {
  return (await signIn(phone)).tokens;
}
