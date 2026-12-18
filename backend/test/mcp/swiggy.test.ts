/**
 * Bell as an MCP client of Swiggy, end to end: linking a student's own Swiggy account (OAuth +
 * PKCE), live restaurants and menus, filling their Swiggy cart without clobbering it, token
 * refresh, and every use in backend/README.md's table: price comparison and savings (cart emptied again), coupons,
 * confirmed backup orders (cash and UPI), tracking, the desk address, "my usual", Instamart,
 * Dineout, ops scouting and batch orders, and "Ask Bell" without AI.
 *
 * Needs the Swiggy MCP stand-in (npm run swiggy:stand-in) and an API started with
 * SWIGGY_MCP_URL pointing at it, and TEST_DATABASE_URL set to that API's database.
 * Skipped when the API has Swiggy switched off.
 */
import 'dotenv/config';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { createDb } from '../../src/db/client';
import { createTestPool } from '../support/test-db';
import { auditLogs, kitchens, swiggyLinks } from '../../src/db/schema';
import { API, call, freshPhone, login, today, world } from '../api/support';

const STAND_IN = process.env.SWIGGY_STANDIN_URL ?? 'http://localhost:3901';
const pool = createTestPool();
const db = createDb(pool);
let enabled = false;
let student: { token: string; user: { id: string } };

/** Goes through Swiggy's (stand-in's) sign-in page and back to Bell; returns where Bell sends the browser. */
/** A fresh test account at the stand-in for each run, so carts never carry over between runs. */
const standInPhone = () => `9${String(Date.now()).slice(-6)}${Math.floor(Math.random() * 900 + 100)}`;
async function linkSwiggy(token: string, decision: 'allow' | 'deny' = 'allow', returnTo = '/run/abc', swiggyPhone = standInPhone()) {
  const { body } = await call('POST', '/me/swiggy/link', { token, body: { returnTo } });
  const page = await (await fetch(body.authorizeUrl)).text();
  const field = (n: string) => (new RegExp(`name="${n}" value="([^"]*)"`).exec(page)?.[1] ?? '').replace(/&#38;/g, '&');
  const approve = await fetch(new URL('/auth/approve', STAND_IN), {
    method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: field('client_id'), redirect_uri: field('redirect_uri'), code_challenge: field('code_challenge'), state: field('state'), phone: swiggyPhone, decision }),
  });
  const callback = approve.headers.get('location')!;
  const back = await fetch(callback, { redirect: 'manual' });
  return { authorizeUrl: new URL(body.authorizeUrl), callback: new URL(callback), back: new URL(back.headers.get('location')!) };
}
const calls = async () => (await (await fetch(new URL('/__calls', STAND_IN))).json()) as { user: string; server: string; tool: string; args: any }[];
/** The stand-in's test "UPI" page: pays an order. */
const payAtStandIn = (orderId: string) => fetch(new URL(`/pay/${orderId}`, STAND_IN), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });

beforeAll(async () => {
  student = await login(freshPhone(), 'Swiggy Student');
  enabled = !!(await call('GET', '/me/swiggy', { token: student.token })).body?.available;
});
afterAll(async () => { await pool.end(); });

describe('Swiggy (Bell as an MCP client)', () => {
  it('asks the student to connect first, and only their own account', async (ctx) => {
    if (!enabled) return ctx.skip();
    expect((await call('GET', '/me/swiggy', { token: student.token })).body).toEqual({ available: true, linked: false, environment: 'stand-in', ordering: true, batchOrders: true, managed: false });
    const r = await call('GET', '/me/swiggy/restaurants?addressId=addr-hostel&q=biryani', { token: student.token });
    expect(r.status).toBe(503);
    expect(r.body.code).toBe('swiggy_not_linked');
  });

  it('links over OAuth with PKCE and comes back to the screen the student was on', async (ctx) => {
    if (!enabled) return ctx.skip();
    const l = await linkSwiggy(student.token);
    expect(l.authorizeUrl.searchParams.get('code_challenge_method')).toBe('S256');
    expect(l.authorizeUrl.searchParams.get('redirect_uri')).toBe(new URL('/swiggy/callback', API).href);
    expect(l.back.pathname).toBe('/run/abc');
    expect(l.back.searchParams.get('swiggy')).toBe('linked');
    expect((await call('GET', '/me/swiggy', { token: student.token })).body.linked).toBe(true);
    // Tokens are stored encrypted, never as Swiggy issued them.
    const [row] = await db.select().from(swiggyLinks).where(eq(swiggyLinks.userId, student.user.id));
    expect(row.accessTokenEnc.split('.')).toHaveLength(3);
    expect(row.refreshTokenEnc).toBeTruthy();
  });

  it('refuses outside return paths and forged state', async (ctx) => {
    if (!enabled) return ctx.skip();
    expect((await call('POST', '/me/swiggy/link', { token: student.token, body: { returnTo: '//evil.example/x' } })).status).toBe(400);
    expect((await call('POST', '/me/swiggy/link', { token: student.token, body: { returnTo: 'https://evil.example' } })).status).toBe(400);
    // Loaded the way a browser loads it (Accept: text/html), so the web app must not answer it.
    const forged = await fetch(new URL('/swiggy/callback?code=x&state=not-a-token', API), { redirect: 'manual', headers: { Accept: 'text/html,application/xhtml+xml' } });
    expect(forged.status).toBe(302);
    expect(new URL(forged.headers.get('location')!).search).toBe('?swiggy=expired');
  });

  it('leaves the account unlinked when the student says no on Swiggy', async (ctx) => {
    if (!enabled) return ctx.skip();
    const other = await login(freshPhone(), 'Says No');
    const l = await linkSwiggy(other.token, 'deny', '/account');
    expect(l.back.searchParams.get('swiggy')).toBe('cancelled');
    expect((await call('GET', '/me/swiggy', { token: other.token })).body.linked).toBe(false);
  });

  it("shows the student's addresses and open restaurants near them, prices in paise", async (ctx) => {
    if (!enabled) return ctx.skip();
    const a = (await call('GET', '/me/swiggy/addresses', { token: student.token })).body;
    expect(a.defaultAddressId).toBe('addr-hostel');
    expect(a.addresses[0]).toEqual({ id: 'addr-hostel', label: 'Hostel', line: expect.any(String) });
    expect(a.addresses[0].phoneNumber).toBeUndefined(); // only what the screen needs

    const near = (await call('GET', '/me/swiggy/restaurants?addressId=addr-hostel&q=biryani', { token: student.token })).body;
    expect(near.restaurants.map((r: any) => r.id)).toEqual(['si-101', 'si-203']); // the closed one is left out
    expect(near.restaurants[0]).toMatchObject({ name: 'Stand-in Biryani Point', etaMinutes: 34, rating: 4.3 });

    const menu = (await call('GET', '/me/swiggy/restaurants/si-101/menu?addressId=addr-hostel', { token: student.token })).body;
    const dishes = menu.categories.flatMap((c: any) => c.items);
    expect(dishes.find((d: any) => d.id === 'si-101-1')).toMatchObject({ pricePaise: 24900, veg: false, customisable: false });
    expect(dishes.find((d: any) => d.id === 'si-101-3').customisable).toBe(true);
  });

  it("fills the student's Swiggy cart, and never replaces one they have without asking", async (ctx) => {
    if (!enabled) return ctx.skip();
    const fill = (body: object) => call('POST', '/me/swiggy/cart', { token: student.token, body: { addressId: 'addr-hostel', ...body } });
    const first = await fill({ restaurantId: 'si-101', restaurantName: 'Stand-in Biryani Point', items: [{ menuItemId: 'si-101-1', quantity: 1 }, { menuItemId: 'si-101-4', quantity: 2 }] });
    expect(first.status).toBe(201);
    expect(first.body.pricing).toEqual({ itemTotalPaise: 32700, deliveryPaise: 3800, deliveryStrikeoffPaise: null, taxesAndChargesPaise: 2600, couponDiscountPaise: 0, toPayPaise: 39100 });

    const other = await fill({ restaurantId: 'si-102', items: [{ menuItemId: 'si-102-1', quantity: 1 }] });
    expect(other.status).toBe(409);
    expect(other.body.code).toBe('swiggy_cart_not_empty');
    expect(other.body.cart.restaurant.name).toBe('Stand-in Biryani Point');
    expect((await call('GET', '/me/swiggy/cart?addressId=addr-hostel', { token: student.token })).body.restaurant.id).toBe('si-101');

    const replaced = await fill({ restaurantId: 'si-102', items: [{ menuItemId: 'si-102-1', quantity: 1 }], replace: true });
    expect(replaced.status).toBe(201);
    expect(replaced.body.restaurant.id).toBe('si-102');
  });

  it("passes on Swiggy's own reason when it says no", async (ctx) => {
    if (!enabled) return ctx.skip();
    const r = await call('POST', '/me/swiggy/cart', { token: student.token, body: { addressId: 'addr-hostel', restaurantId: 'si-101', items: [{ menuItemId: 'si-101-3', quantity: 1 }], replace: true } });
    expect(r.status).toBe(422);
    expect(r.body).toMatchObject({ code: 'swiggy_refused', message: expect.stringContaining('choose it in Swiggy') });
  });

  it('refreshes an expiring Swiggy token (rotating the refresh token) without bothering the student', async (ctx) => {
    if (!enabled) return ctx.skip();
    const s = await login(freshPhone(), 'Long Session');
    await linkSwiggy(s.token, 'allow', '/account');
    const [before] = await db.select().from(swiggyLinks).where(eq(swiggyLinks.userId, s.user.id));
    await db.update(swiggyLinks).set({ expiresAt: sql`now() + interval '1 minute'` }).where(eq(swiggyLinks.userId, s.user.id));
    const r = await call('GET', '/me/swiggy/addresses', { token: s.token });
    expect(r.status).toBe(200);
    const [after] = await db.select().from(swiggyLinks).where(eq(swiggyLinks.userId, s.user.id));
    expect(after.refreshTokenEnc).not.toBe(before.refreshTokenEnc);
    expect(after.accessTokenEnc).not.toBe(before.accessTokenEnc);
    expect(+after.expiresAt).toBeGreaterThan(Date.now() + 60 * 60_000);
  });

  it('asks to reconnect when Swiggy ends the sign-in', async (ctx) => {
    if (!enabled) return ctx.skip();
    const s = await login(freshPhone(), 'Revoked');
    const phone = standInPhone();
    await linkSwiggy(s.token, 'allow', '/account', phone);
    // Swiggy ends the sign-in: the access token and the refresh token both stop working.
    await fetch(new URL('/__revoke', STAND_IN), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone }) });
    const r = await call('GET', '/me/swiggy/addresses', { token: s.token });
    expect(r.status).toBe(503);
    expect(r.body.code).toBe('swiggy_not_linked');
    expect((await call('GET', '/me/swiggy', { token: s.token })).body.linked).toBe(false);
  });

  it('disconnects and forgets the tokens', async (ctx) => {
    if (!enabled) return ctx.skip();
    const s = await login(freshPhone(), 'Disconnects');
    await linkSwiggy(s.token, 'allow', '/account');
    expect((await call('DELETE', '/me/swiggy', { token: s.token })).body).toEqual({ linked: false });
    expect(await db.select().from(swiggyLinks).where(eq(swiggyLinks.userId, s.user.id))).toHaveLength(0);
    expect((await call('GET', '/me/swiggy/addresses', { token: s.token })).body.code).toBe('swiggy_not_linked');
  });
});

describe('Swiggy uses (backend/README.md table)', () => {
  let w: Awaited<ReturnType<typeof world>>;
  let st: { token: string; user: { id: string } };
  const T = () => ({ token: st.token });
  const fill = (body: object) => call('POST', '/me/swiggy/cart', { ...T(), body: { addressId: 'addr-hostel', replace: true, ...body } });

  beforeAll(async () => {
    if (!enabled) return;
    w = await world();
    // A seeded student on the Kaveri campus with the Cauvery desk saved (seed/data.ts).
    st = await login('9000010003');
    await linkSwiggy(st.token, 'allow', '/account');
  });

  it('finds dishes across Swiggy, and shows coupons that Swiggy applies', async (ctx) => {
    if (!enabled) return ctx.skip();
    const d = (await call('GET', '/me/swiggy/dishes?addressId=addr-hostel&q=masala%20dosa', T())).body;
    expect(d.dishes.map((x: any) => x.id)).toEqual(expect.arrayContaining(['si-102-1', 'si-201-6']));
    expect(d.dishes[0].restaurant.name).toBeTruthy();

    const c = (await call('GET', '/me/swiggy/restaurants/si-101/coupons?addressId=addr-hostel', T())).body;
    expect(c.coupons.map((x: any) => x.code)).toEqual(expect.arrayContaining(['STANDIN20', 'STANDINFIRST']));
    await fill({ restaurantId: 'si-101', items: [{ menuItemId: 'si-101-1', quantity: 1 }] });
    const applied = await call('POST', '/me/swiggy/cart/coupon', { ...T(), body: { addressId: 'addr-hostel', code: 'STANDIN20' } });
    expect(applied.body.couponApplied).toBe('STANDIN20');
    expect(applied.body.pricing).toMatchObject({ itemTotalPaise: 24900, couponDiscountPaise: 5000, toPayPaise: 24900 + 3800 + 2200 - 5000 });
    const refused = await call('POST', '/me/swiggy/cart/coupon', { ...T(), body: { addressId: 'addr-hostel', code: 'WRAP50' } });
    expect(refused.status).toBe(422);
  });

  it('places a backup order only after the student confirms Swiggy\'s exact amount (cash)', async (ctx) => {
    if (!enabled) return ctx.skip();
    const cart = (await fill({ restaurantId: 'si-102', items: [{ menuItemId: 'si-102-1', quantity: 2 }] })).body;
    const toPay = cart.pricing.toPayPaise;
    const place = (body: object) => call('POST', '/me/swiggy/orders', { ...T(), body: { addressId: 'addr-hostel', paymentMethod: 'COD', expectedToPayPaise: toPay, ...body } });
    expect((await place({})).status).toBe(400); // no confirmation, no order
    const stale = await place({ confirm: true, expectedToPayPaise: toPay - 100 });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('swiggy_price_changed');
    expect((await place({ confirm: true, paymentMethod: 'CARD' })).body.code).toBe('swiggy_payment_method');
    const ok = await place({ confirm: true });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ state: 'placed', toPayPaise: toPay, orderId: expect.stringMatching(/^so-/) });

    // Bell keeps one audit line (who, Swiggy's order id, amount), nothing else from Swiggy.
    const [audit] = await db.select().from(auditLogs).where(sql`${auditLogs.action} = 'swiggy_order_placed' and ${auditLogs.after}->>'swiggyOrderId' = ${ok.body.orderId}`);
    expect(audit.actorUserId).toBe(st.user.id);

    // Tracked live from Swiggy.
    const list = (await call('GET', '/me/swiggy/orders', T())).body.orders;
    expect(list.find((o: any) => o.orderId === ok.body.orderId)).toMatchObject({ active: true, status: 'CONFIRMED', restaurantName: 'Stand-in Dosa Corner' });
    const track = (await call('GET', `/me/swiggy/orders/${ok.body.orderId}`, T())).body;
    expect(track).toMatchObject({ status: 'CONFIRMED', active: true, etaMinutes: 30 });
    // Delivered past orders are not listed as active.
    expect(list.every((o: any) => o.active)).toBe(true);
  });

  it('waits for a UPI payment on Swiggy\'s page, then confirms the order', async (ctx) => {
    if (!enabled) return ctx.skip();
    const cart = (await fill({ restaurantId: 'si-103', items: [{ menuItemId: 'si-103-2', quantity: 1 }] })).body;
    const r = await call('POST', '/me/swiggy/orders', { ...T(), body: { addressId: 'addr-hostel', paymentMethod: 'UPI', expectedToPayPaise: cart.pricing.toPayPaise, confirm: true } });
    expect(r.body).toMatchObject({ state: 'awaiting_payment', paymentUrl: expect.stringContaining('/pay/') });
    expect((await call('POST', `/me/swiggy/orders/${r.body.orderId}/payment`, T())).body.state).toBe('awaiting_payment');
    await payAtStandIn(r.body.orderId);
    expect((await call('POST', `/me/swiggy/orders/${r.body.orderId}/payment`, T())).body.state).toBe('placed');
    expect((await calls()).some((c) => c.tool === 'confirm_order' && c.args.orderId === r.body.orderId)).toBe(true);
  });

  it('saves the student\'s Bell desk as a Swiggy address', async (ctx) => {
    if (!enabled) return ctx.skip();
    const r = await call('POST', '/me/swiggy/addresses/desk', { ...T(), body: {} });
    expect(r.status).toBe(201);
    expect(r.body.address.line).toContain('Cauvery Hostel desk');
    const again = await call('POST', '/me/swiggy/addresses/desk', { ...T(), body: {} });
    expect(again.body.created).toBe(false);
    const a = (await call('GET', '/me/swiggy/addresses', T())).body;
    expect(a.addresses.some((x: any) => x.id === r.body.address.id)).toBe(true);
    const sent = (await calls()).filter((c) => c.tool === 'create_address').at(-1)!;
    expect(sent.args).toMatchObject({ latitude: expect.any(Number), longitude: expect.any(Number) });
  });

  it("compares a run's dishes with Swiggy, from the kitchen's own Swiggy menu", async (ctx) => {
    if (!enabled) return ctx.skip();
    const runs = (await call('GET', `/campuses/${w.chn.id}/runs`)).body as any[];
    let run: any = null;
    for (const r of runs) { const d = (await call('GET', `/runs/${r.id}`)).body; if (d.menu.some((m: any) => m.kitchenName === 'Bowl Theory Kitchen')) { run = d; break; } }
    if (!run) return ctx.skip();
    const c = (await call('GET', `/me/swiggy/compare/${run.id}?addressId=addr-hostel`, T())).body;
    const bowl = c.dishes.find((d: any) => d.name === 'Paneer butter masala bowl');
    if (bowl) expect(bowl).toMatchObject({ source: 'same_kitchen', bellPricePaise: 8900, swiggy: { restaurantId: 'si-201', itemId: 'si-201-4', pricePaise: 12900 } });
    expect(c.dishes.length).toBeGreaterThan(0);
    // Canteen, juice bar and Instamart are not compared (not Swiggy restaurants).
    expect(c.dishes.every((d: any) => !/Canteen|Juice|Instamart/.test(d.kitchenName))).toBe(true);
  });

  it('shows "Bell saves you" from Swiggy\'s real bill, and leaves the Swiggy cart empty', async (ctx) => {
    if (!enabled || !w.nightRun || !w.dishName) return ctx.skip();
    const items = [{ menuItemId: w.item(w.dishName).id, quantity: 2 }];
    const ask = () => call('POST', '/me/swiggy/savings', { ...T(), body: { runId: w.nightRun.id, addressId: 'addr-hostel', handoverPointId: w.points.cauvery.id, items } });
    // The student's Swiggy cart is empty here (the earlier orders used it up).
    const r = (await ask()).body;
    if (!r.comparable) return ctx.skip(); // the dish is not on the stand-in
    expect(r.swiggy.toPayPaise).toBeGreaterThan(r.bell.totalPaise);
    expect(r.savePaise).toBe(r.swiggy.toPayPaise - r.bell.totalPaise);
    expect((await call('GET', '/me/swiggy/cart?addressId=addr-hostel', T())).body.empty).toBe(true);
    expect((await calls()).some((c) => c.tool === 'flush_food_cart')).toBe(true);
    // With something in their Swiggy cart, Bell does not touch it.
    await fill({ restaurantId: 'si-102', items: [{ menuItemId: 'si-102-1', quantity: 1 }] });
    expect((await ask()).body).toMatchObject({ comparable: false, reason: expect.stringContaining('will not touch') });
    expect((await call('GET', '/me/swiggy/cart?addressId=addr-hostel', T())).body.restaurant.id).toBe('si-102');
  });

  it('suggests "my usual" from past Swiggy orders, matched to the run', async (ctx) => {
    if (!enabled) return ctx.skip();
    const runs = (await call('GET', `/campuses/${w.chn.id}/runs`)).body as any[];
    if (!runs.length) return ctx.skip();
    const r = (await call('GET', `/me/swiggy/usual/${runs[0].id}`, T())).body;
    expect(r.lookedAt).toBeGreaterThanOrEqual(4);
    for (const s of r.suggestions) expect(s).toMatchObject({ timesOrdered: expect.any(Number), onSwiggyAs: expect.any(String), pricePaise: expect.any(Number) });
  });

  it('tops up from Instamart and checks out after confirmation', async (ctx) => {
    if (!enabled) return ctx.skip();
    const p = (await call('GET', '/me/swiggy/instamart/products?addressId=addr-hostel&q=noodles', T())).body;
    expect(p.products.map((x: any) => x.spinId)).toEqual(expect.arrayContaining(['im-1', 'im-7']));
    const out = await call('PUT', '/me/swiggy/instamart/cart', { ...T(), body: { addressId: 'addr-hostel', items: [{ spinId: 'im-5', quantity: 1 }] } });
    expect(out.status).toBe(422); // out of stock: Swiggy's own words
    const c = (await call('PUT', '/me/swiggy/instamart/cart', { ...T(), body: { addressId: 'addr-hostel', items: [{ spinId: 'im-1', quantity: 2 }, { spinId: 'im-2', quantity: 1 }] } })).body;
    expect(c.bill).toEqual({ itemTotalPaise: 5700, deliveryPaise: 3000, handlingPaise: 500, toPayPaise: 9200 });
    const r = await call('POST', '/me/swiggy/instamart/checkout', { ...T(), body: { addressId: 'addr-hostel', paymentMethod: 'COD', expectedToPayPaise: 9200, confirm: true } });
    expect(r.body).toMatchObject({ state: 'placed', toPayPaise: 9200 });
    expect((await call('GET', '/me/swiggy/instamart/orders', T())).body.orders.some((o: any) => o.orderId === r.body.orderId)).toBe(true);
  });

  it('books free Dineout tables near the college, and leaves prepaid ones to Swiggy', async (ctx) => {
    if (!enabled) return ctx.skip();
    const list = (await call('GET', '/me/swiggy/dineout/restaurants?q=grill', T())).body;
    expect(list.restaurants[0]).toMatchObject({ id: 'do-301', name: 'Stand-in Rooftop Grill' });
    // Tomorrow: today's past times are hidden, so the test works at any hour.
    const date = new Date(Date.parse(`${today()}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    const slots = (await call('GET', `/me/swiggy/dineout/restaurants/do-301/slots?date=${date}`, T())).body.slots;
    const free = slots.find((x: any) => x.free);
    const paid = slots.find((x: any) => !x.free);
    expect(paid.deal).toContain('Prepaid');
    const book = (slotId: string) => call('POST', '/me/swiggy/dineout/bookings', { ...T(), body: { restaurantId: 'do-301', date, slotId, guests: 4, confirm: true } });
    expect((await book(paid.slotId)).body.code).toBe('slot_not_free');
    const ok = await book(free.slotId);
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ status: 'CONFIRMED', guests: 4, time: free.time });
    // The search went to the college's location, not a typed address.
    const sent = (await calls()).filter((c) => c.tool === 'search_restaurants_dineout').at(-1)!;
    expect(sent.args.latitude).toBeCloseTo(12.99, 1);
  });

  it('answers "Ask Bell" with plain rules, and shows how it read the request', async (ctx) => {
    if (!enabled) return ctx.skip();
    const r = (await call('GET', `/me/suggest?q=${encodeURIComponent('something spicy under ₹150 tonight')}`, T())).body;
    expect(r.understood).toMatchObject({ maxPaise: 15000, tastes: ['spicy'], when: 'tonight' });
    for (const d of r.dishes) expect(d.pricePaise).toBeLessThanOrEqual(15000);
  });

  it('keeps ops tools for ops: students cannot scout or order batches', async (ctx) => {
    if (!enabled) return ctx.skip();
    expect((await call('GET', `/ops/swiggy/scout?campusId=${w.chn.id}&q=biryani`, T())).status).toBe(403);
    expect((await call('GET', `/ops/swiggy/runs/${w.chn.id}/batch?addressId=addr-hostel`, T())).status).toBe(403);
  });

  it('lets ops scout kitchens near a college and link one to its Swiggy restaurant', async (ctx) => {
    if (!enabled) return ctx.skip();
    const ops = await login('9000099999');
    await linkSwiggy(ops.token, 'allow', '/partner');
    const s = (await call('GET', `/ops/swiggy/scout?campusId=${w.chn.id}&q=biryani`, { token: ops.token })).body;
    expect(s.location.latitude).toBeCloseTo(12.99, 1);
    const kumaran = s.kitchens.find((k: any) => k.name === 'Kumaran Biryani Point');
    expect(s.restaurants.find((r: any) => r.id === 'si-203')).toMatchObject({ kitchenId: kumaran.id });
    const unlinked = await call('PUT', `/ops/swiggy/kitchens/${kumaran.id}`, { token: ops.token, body: { swiggyRestaurantId: null } });
    expect(unlinked.body.swiggyRestaurantId).toBeNull();
    await call('PUT', `/ops/swiggy/kitchens/${kumaran.id}`, { token: ops.token, body: { swiggyRestaurantId: 'si-203' } });
    const [k] = await db.select().from(kitchens).where(eq(kitchens.id, kumaran.id));
    expect(k.swiggyRestaurantId).toBe('si-203');
  });

  it('orders a run batch on Bell\'s Swiggy account only with an exact, confirmed amount', async (ctx) => {
    if (!enabled) return ctx.skip();
    const ops = await login('9000099999');
    const O = { token: ops.token };
    // A run with paid orders in the last week (seed replays orders for past days).
    const days = Array.from({ length: 8 }, (_, i) => new Date(Date.parse(`${today()}T12:00:00Z`) - i * 86_400_000).toISOString().slice(0, 10));
    const runs = (await Promise.all(days.map(async (d) => (await call('GET', `/admin/campuses/${w.chn.id}/runs?date=${d}`, O)).body as any[]))).flat()
      .filter((r) => r.statuses.some((x: any) => !['pending_payment', 'expired', 'refunded'].includes(x.status) && x.n > 0));
    let preview: any = null; let runId = '';
    for (const r of runs) {
      const p = (await call('GET', `/ops/swiggy/runs/${r.run.id}/batch?addressId=addr-hostel`, O)).body;
      if (p.kitchens?.some((k: any) => k.ready)) { preview = p; runId = r.run.id; break; }
    }
    if (!preview) return ctx.skip(); // no paid orders for a linked kitchen this week
    const k = preview.kitchens.find((x: any) => x.ready);
    expect(k.lines.every((l: any) => l.swiggy?.itemId)).toBe(true);
    const cart = (await call('POST', `/ops/swiggy/runs/${runId}/batch/cart`, { ...O, body: { kitchenId: k.kitchenId, addressId: 'addr-hostel', replace: true } })).body;
    expect(cart.restaurant.id).toBe(k.swiggyRestaurantId);
    expect(cart.items.reduce((a: number, i: any) => a + i.quantity, 0)).toBe(k.lines.reduce((a: number, l: any) => a + l.quantity, 0));
    const order = (body: object) => call('POST', `/ops/swiggy/runs/${runId}/batch/order`, { ...O, body: { kitchenId: k.kitchenId, addressId: 'addr-hostel', paymentMethod: 'COD', expectedToPayPaise: cart.pricing.toPayPaise, ...body } });
    expect((await order({})).status).toBe(400);
    const placed = await order({ confirm: true });
    expect(placed.body).toMatchObject({ state: 'placed', toPayPaise: cart.pricing.toPayPaise });
    const [audit] = await db.select().from(auditLogs).where(sql`${auditLogs.after}->>'swiggyOrderId' = ${placed.body.orderId}`);
    expect(audit).toMatchObject({ entityType: 'run', entityId: runId, actorUserId: ops.user.id });
    // The cart was used up: placing again needs a fresh fill.
    expect((await order({ confirm: true })).body.code).toBe('batch_cart_changed');
  });
});
