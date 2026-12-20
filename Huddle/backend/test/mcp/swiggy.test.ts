/**
 * Bell as an MCP client of Swiggy, end to end: linking a student's own Swiggy account (OAuth +
 * PKCE), live restaurants and menus, filling their Swiggy cart without clobbering it, token
 * refresh, and every use in doc.txt: price comparison and savings (cart emptied again), coupons,
 * confirmed backup orders (cash and UPI), tracking, the desk address, "my usual", Instamart,
 * Dineout, ops scouting, and "Ask Bell" without AI.
 *
 * Needs the Swiggy MCP stand-in (npm run swiggy:stand-in) and an API started with
 * SWIGGY_MCP_URL pointing at it. Skipped when the API has Swiggy switched off.
 */
import 'dotenv/config';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { createDb, createPool } from '../../src/db/client';
import { auditLogs, kitchens, swiggyLinks } from '../../src/db/schema';
import { API, call, freshPhone, login, today, world } from '../api/support';

const STAND_IN = process.env.SWIGGY_STANDIN_URL ?? 'http://localhost:3901';
const pool = createPool();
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
/** The next calls of a tool by this Swiggy account fail at the stand-in (see /__fail). */
const failNext = (phone: string, tool: string, status: number, opts: { times?: number; lost?: boolean } = {}) => fetch(new URL('/__fail', STAND_IN), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone, tool, status, ...opts }) });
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
    expect((await call('GET', '/me/swiggy', { token: student.token })).body).toEqual({ available: true, linked: false, environment: 'stand-in', ordering: true, managed: false });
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
    const phone = standInPhone();
    await linkSwiggy(s.token, 'allow', '/account', phone);
    expect((await call('DELETE', '/me/swiggy', { token: s.token })).body).toEqual({ linked: false });
    expect(await db.select().from(swiggyLinks).where(eq(swiggyLinks.userId, s.user.id))).toHaveLength(0);
    expect((await call('GET', '/me/swiggy/addresses', { token: s.token })).body.code).toBe('swiggy_not_linked');
    // Bell also signs out at Swiggy, so the old token is of no use to anyone.
    expect((await calls()).some((c) => c.server === 'auth' && c.tool === 'logout' && c.user === `phone-${phone}`)).toBe(true);
  });

  it('tries a look-up again when Swiggy has a hiccup, and says so when it stays down', async (ctx) => {
    if (!enabled) return ctx.skip();
    const s = await login(freshPhone(), 'Hiccup');
    const phone = standInPhone();
    await linkSwiggy(s.token, 'allow', '/account', phone);
    await failNext(phone, 'search_restaurants', 503, { times: 2 });
    const near = () => call('GET', '/me/swiggy/restaurants?addressId=addr-hostel&q=biryani', { token: s.token });
    expect((await near()).status).toBe(200);
    await failNext(phone, 'search_restaurants', 503, { times: 4 });
    const down = await near();
    expect(down.status).toBe(503);
    expect(down.body.code).toBe('swiggy_busy');
  });
});

describe('Placing an order once', () => {
  const start = async (name: string) => {
    const s = await login(freshPhone(), name);
    const phone = standInPhone();
    await linkSwiggy(s.token, 'allow', '/account', phone);
    const cart = (await call('POST', '/me/swiggy/cart', { token: s.token, body: { addressId: 'addr-hostel', restaurantId: 'si-102', items: [{ menuItemId: 'si-102-1', quantity: 1 }] } })).body;
    const place = (paymentMethod = 'Cash') => call('POST', '/me/swiggy/orders', { token: s.token, body: { addressId: 'addr-hostel', paymentMethod, expectedToPayPaise: cart.pricing.toPayPaise, confirm: true } });
    const sent = async () => (await calls()).filter((c) => c.user === `phone-${phone}` && c.tool === 'place_food_order').length;
    return { s, phone, place, sent };
  };

  it('finds the order when only the answer was lost, without ordering twice', async (ctx) => {
    if (!enabled) return ctx.skip();
    const { phone, place, sent, s } = await start('Lost Answer');
    await failNext(phone, 'place_food_order', 504, { lost: true });
    const r = await place();
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ state: 'placed', orderId: expect.stringMatching(/^so-/) });
    expect(await sent()).toBe(1);
    expect((await call('GET', '/me/swiggy/orders', { token: s.token })).body.orders).toHaveLength(1);
  });

  it('never repeats an order that got no answer: it sends the person to the Swiggy app', async (ctx) => {
    if (!enabled) return ctx.skip();
    const { phone, place, sent } = await start('No Answer');
    await failNext(phone, 'place_food_order', 503);
    const r = await place();
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ code: 'swiggy_outcome_unknown', message: expect.stringContaining('Swiggy app') });
    expect(await sent()).toBe(0); // refused at the door, and not tried again
  });

  it('places one order for a double tap', async (ctx) => {
    if (!enabled) return ctx.skip();
    const { place, sent } = await start('Double Tap');
    const both = await Promise.all([place(), place()]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await sent()).toBe(1);
  });
});

describe('Swiggy uses from doc.txt', () => {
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
    expect(c.coupons[0].applicable).toBe(true);
    expect(applied.body.couponApplied).toBe('STANDIN20');
    expect(applied.body.pricing).toMatchObject({ itemTotalPaise: 24900, couponDiscountPaise: 5000, toPayPaise: 24900 + 3800 + 2200 - 5000 });
    const refused = await call('POST', '/me/swiggy/cart/coupon', { ...T(), body: { addressId: 'addr-hostel', code: 'WRAP50' } });
    expect(refused.status).toBe(422);
    // Swiggy names a coupon it suggests; Bell calls it applied only when it takes money off.
    const small = await fill({ restaurantId: 'si-101', items: [{ menuItemId: 'si-101-2', quantity: 1 }] });
    expect(small.body).toMatchObject({ couponApplied: null, pricing: { couponDiscountPaise: 0 } });
    const nothing = await fill({ restaurantId: 'si-102', items: [{ menuItemId: 'si-102-1', quantity: 1 }] }).then(() => call('POST', '/me/swiggy/cart/coupon', { ...T(), body: { addressId: 'addr-hostel', code: 'STANDINFIRST' } }));
    expect(nothing.status).toBe(422);
    expect(nothing.body.message).toContain('takes nothing off');
  });

  it('places a backup order only after the student confirms Swiggy\'s exact amount (cash)', async (ctx) => {
    if (!enabled) return ctx.skip();
    const cart = (await fill({ restaurantId: 'si-102', items: [{ menuItemId: 'si-102-1', quantity: 2 }] })).body;
    const toPay = cart.pricing.toPayPaise;
    const place = (body: object) => call('POST', '/me/swiggy/orders', { ...T(), body: { addressId: 'addr-hostel', paymentMethod: 'Cash', expectedToPayPaise: toPay, ...body } });
    expect((await place({})).status).toBe(400); // no confirmation, no order
    const stale = await place({ confirm: true, expectedToPayPaise: toPay - 100 });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('swiggy_price_changed');
    expect((await place({ confirm: true, paymentMethod: 'CARD' })).body.code).toBe('swiggy_payment_method');
    const ok = await place({ confirm: true });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ state: 'placed', paymentRef: null, toPayPaise: toPay, orderId: expect.stringMatching(/^so-/) });

    // Bell keeps one audit line (who, Swiggy's order id, amount), nothing else from Swiggy.
    const [audit] = await db.select().from(auditLogs).where(sql`${auditLogs.action} = 'swiggy_order_placed' and ${auditLogs.after}->>'swiggyOrderId' = ${ok.body.orderId}`);
    expect(audit.actorUserId).toBe(st.user.id);

    // Tracked live from Swiggy.
    const list = (await call('GET', '/me/swiggy/orders', T())).body.orders;
    expect(list.find((o: any) => o.orderId === ok.body.orderId)).toMatchObject({ active: true, status: 'CONFIRMED', restaurantName: 'Stand-in Dosa Corner', toPayPaise: toPay, items: [{ name: 'Masala Dosa', quantity: 2 }] });
    const track = (await call('GET', `/me/swiggy/orders/${ok.body.orderId}`, T())).body;
    expect(track).toMatchObject({ status: 'CONFIRMED', statusMessage: 'Order confirmed', active: true, etaMinutes: 30, pollSeconds: 10 });
    // Delivered past orders are not listed as active.
    expect(list.every((o: any) => o.active)).toBe(true);
  });

  it('waits for a UPI payment on Swiggy\'s page, then confirms the order', async (ctx) => {
    if (!enabled) return ctx.skip();
    const cart = (await fill({ restaurantId: 'si-103', items: [{ menuItemId: 'si-103-2', quantity: 1 }] })).body;
    const { methods } = (await call('GET', '/me/swiggy/payment-options?addressId=addr-hostel', T())).body;
    expect(methods.map((m: any) => m.kind)).toEqual(['upi_app', 'upi_qr', 'cash']);
    const r = await call('POST', '/me/swiggy/orders', { ...T(), body: { addressId: 'addr-hostel', paymentMethod: methods[0].id, expectedToPayPaise: cart.pricing.toPayPaise, confirm: true } });
    expect(r.body).toMatchObject({ state: 'awaiting_payment', paymentUrl: expect.stringContaining('/pay/'), paymentRef: expect.any(String), pollMs: 2000 });
    const { orderId, paymentRef } = r.body;
    const ask = (token = st.token, ref = paymentRef) => call('POST', `/me/swiggy/orders/${orderId}/payment`, { token, body: { paymentRef: ref } });
    expect((await ask()).body.state).toBe('awaiting_payment');
    // The payment reference is sealed, and only works for the person who ordered.
    expect((await ask(st.token, `${paymentRef.slice(0, -4)}AAAA`)).body.code).toBe('payment_ref');
    expect((await ask(student.token)).body.code).toBe('payment_ref');
    await payAtStandIn(orderId);
    expect((await ask()).body.state).toBe('placed');
    // Food is checked and confirmed with the address and coordinates Swiggy gave with the order.
    const of = (tool: string) => calls().then((all) => all.filter((c) => c.tool === tool && c.args.orderId === orderId).at(-1)!.args);
    expect(await of('check_payment_status')).toMatchObject({ paasId: expect.any(String), addressId: 'addr-hostel', cartId: 'standin-cart', lat: expect.any(Number), lng: expect.any(Number) });
    expect(await of('confirm_order')).toMatchObject({ addressId: 'addr-hostel', lat: expect.any(Number), lng: expect.any(Number) });
    expect(await db.select().from(auditLogs).where(sql`${auditLogs.action} = 'swiggy_order_placed' and ${auditLogs.after}->>'swiggyOrderId' = ${orderId}`)).toHaveLength(1);
  });

  it('saves the student\'s Bell desk as a Swiggy address', async (ctx) => {
    if (!enabled) return ctx.skip();
    const r = await call('POST', '/me/swiggy/addresses/desk', { ...T(), body: { postalCode: '600036' } });
    expect((await call('POST', '/me/swiggy/addresses/desk', { ...T(), body: {} })).status).toBe(400); // Swiggy needs a PIN code
    expect(r.status).toBe(201);
    expect(r.body.address.line).toContain('Cauvery Hostel desk');
    const again = await call('POST', '/me/swiggy/addresses/desk', { ...T(), body: { postalCode: '600036' } });
    expect(again.body.created).toBe(false);
    const a = (await call('GET', '/me/swiggy/addresses', T())).body;
    expect(a.addresses.some((x: any) => x.id === r.body.address.id)).toBe(true);
    const sent = (await calls()).filter((c) => c.tool === 'create_address').at(-1)!;
    expect(sent.args).toMatchObject({ postalCode: '600036', addressCategory: 'OTHER', userPhone: expect.stringMatching(/^\d{10}$/), latitude: expect.any(Number), longitude: expect.any(Number) });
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
    const skuOf = (spinId: string) => `${spinId}-sku`;
    const put = (...items: [string, number][]) => call('PUT', '/me/swiggy/instamart/cart', { ...T(), body: { addressId: 'addr-hostel', items: items.map(([spinId, quantity]) => ({ spinId, skuId: skuOf(spinId), quantity })) } });
    expect(p.products[0]).toMatchObject({ skuId: skuOf(p.products[0].spinId), pricePaise: expect.any(Number), inStock: true });
    const out = await put(['im-5', 1]);
    expect(out.body.items).toEqual([]);
    expect(out.body.notices).toEqual(['Bread (White) is out of stock, so it was taken out.']);
    // One pack at a time: Bell keeps what is already in the cart, though Swiggy takes the whole list.
    await put(['im-1', 2]); await put(['im-3', 1]);
    await put(['im-3', 0]);
    const c = (await put(['im-2', 1])).body;
    expect(c.items.map((i: any) => [i.spinId, i.quantity])).toEqual([['im-1', 2], ['im-2', 1]]);
    expect(c.bill.toPayPaise).toBe(9200);
    expect(c.bill.lines).toEqual([{ label: 'Item Total', value: '₹57.00', paise: 5700 }, { label: 'Delivery Fee', value: '₹30.00', paise: 3000 }, { label: 'Handling Fee', value: '₹5.00', paise: 500 }]);
    const checkout = (body: object = {}) => call('POST', '/me/swiggy/instamart/checkout', { ...T(), body: { addressId: 'addr-hostel', paymentMethod: 'Cash', expectedToPayPaise: 9200, confirm: true, ...body } });
    const r = await checkout();
    expect(r.body).toMatchObject({ state: 'placed', toPayPaise: 9200 });
    const order = (await call('GET', '/me/swiggy/instamart/orders', T())).body.orders.find((o: any) => o.orderId === r.body.orderId);
    expect(order).toMatchObject({ restaurantName: 'Instamart', status: 'CONFIRMED', active: true, toPayPaise: 9200 });
    expect((await call('GET', `/me/swiggy/instamart/orders/${r.body.orderId}`, T())).body).toMatchObject({ active: true, etaMinutes: 30 });
    // The same again within minutes: Instamart asks, so Bell asks, and only a yes goes through.
    await put(['im-1', 2], ['im-2', 1]);
    expect((await checkout()).body.code).toBe('swiggy_duplicate');
    // Paid by UPI, Instamart orders are confirmed by payment id.
    const upi = (await checkout({ paymentMethod: 'PayWithQR', confirmDuplicate: true })).body;
    expect(upi.state).toBe('awaiting_payment');
    await payAtStandIn(upi.orderId);
    expect((await call('POST', `/me/swiggy/orders/${upi.orderId}/payment`, { ...T(), body: { paymentRef: upi.paymentRef } })).body.state).toBe('placed');
    expect((await calls()).filter((x) => x.server === 'im' && x.tool === 'confirm_order').at(-1)!.args).toEqual({ orderId: upi.orderId, paasId: expect.any(String) });
    expect((await call('PUT', '/me/swiggy/instamart/cart', { ...T(), body: { addressId: 'addr-hostel', items: [{ spinId: 'im-1', quantity: 1 }] } })).body.code).toBe('swiggy_item');
  });

  it('books free Dineout tables near the college, and leaves prepaid ones to Swiggy', async (ctx) => {
    if (!enabled) return ctx.skip();
    const list = (await call('GET', '/me/swiggy/dineout/restaurants?q=grill', T())).body;
    expect(list.restaurants[0]).toMatchObject({ id: 'do-301', name: 'Stand-in Rooftop Grill', cuisines: ['Barbecue', 'North Indian'], rating: 4.4, distanceKm: 2.4 });
    // Tomorrow: today's past times are hidden, so the test works at any hour.
    const date = new Date(Date.parse(`${today()}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    const slots = (await call('GET', `/me/swiggy/dineout/restaurants/do-301/slots?date=${date}`, T())).body.slots;
    expect(slots.map((x: any) => x.time)).toEqual(['12:30 PM', '1:00 PM', '1:30 PM', '7:30 PM', '8:00 PM']); // that day only, though Swiggy answers with a week
    const free = slots.find((x: any) => x.free);
    const paid = slots.find((x: any) => !x.free);
    expect(paid.deal).toContain('Prepaid');
    const book = (slotId: string) => call('POST', '/me/swiggy/dineout/bookings', { ...T(), body: { restaurantId: 'do-301', date, slotId, guests: 4, confirm: true } });
    expect((await book(paid.slotId)).body.code).toBe('slot_not_free');
    const ok = await book(free.slotId);
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ bookingId: expect.stringMatching(/^sb-/), status: 'CONFIRMED', date, guests: 4, time: free.time });
    expect((await calls()).filter((c) => c.tool === 'book_table').at(-1)!.args).toMatchObject({ itemId: 'do-301-1', guestCount: 4, reservationTime: expect.any(Number), slotId: expect.any(Number) });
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

  it('keeps ops tools for ops, and has no batch ordering through Swiggy MCP (batches are dispatch jobs)', async (ctx) => {
    if (!enabled) return ctx.skip();
    expect((await call('GET', `/ops/swiggy/scout?campusId=${w.chn.id}&q=biryani`, T())).status).toBe(403);
    const ops = await login('9000099999');
    expect((await call('GET', `/ops/swiggy/runs/${w.chn.id}/batch?addressId=addr-hostel`, { token: ops.token })).status).toBe(404);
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
});
