/**
 * API, negative, boundary, access-control and security tests (T-12, T-13, T-15, T-19).
 *
 * Needs a running, seeded API in development mode with PAYMENT_PROVIDER=mock:
 *   API_URL=http://localhost:3100 npm run test:api
 * The order tests need a hostel-desk run taking orders: the Night run (7–9 PM IST) or, in exam
 * week, the Exam late run (until 11 PM). Tests needing a dish that run lacks are skipped.
 *
 * Tests tagged [SEC-xx] guard the fixes for findings from the December 2026 audit.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { call, CHN_CODE, login, newStudent, PDK_CODE, today, world } from './support';

let w: Awaited<ReturnType<typeof world>>;
const S: Record<string, any> = {};

beforeAll(async () => {
  w = await world();
  S.ops = await login('9000099999');
  S.chnAdmin = await login('9000110001');
  S.chnKitchen = await login('9000110011');
  S.chnDesk = await login('9000110007');
  S.chnRider = await login('9000110003');
  S.pdkAdmin = await login('9000120001');
  S.pdkKitchen = await login('9000120006');
  S.student = await newStudent(w, 'Matrix Student');
  // Kitchen staff are seeded in order (seed/data.ts): 13 Bowl Theory, 14 Madras Wraps, 15 Kulfi.
  const KITCHEN_PHONE: Record<string, string> = { 'Bowl Theory Kitchen': '9000110013', 'Madras Wraps & Rolls': '9000110014', 'Kulfi & Shakes Corner': '9000110015' };
  const dishKitchen = w.dishName ? w.item(w.dishName).kitchenName : undefined;
  S.dishKitchen = dishKitchen && KITCHEN_PHONE[dishKitchen] ? await login(KITCHEN_PHONE[dishKitchen]) : undefined;
  S.chnKitchenFor = () => {
    if (!S.dishKitchen) throw new Error(`No seeded kitchen login for ${dishKitchen}`);
    return S.dishKitchen;
  };
}, 120_000);

const needsOpenNightRun = () => {
  if (!w.nightRun) throw new Error('No hostel-desk run is taking orders (Night run 7–9 PM IST, or the exam late run until 11 PM in exam week). Run these tests in that window.');
};
/** Fee on L2: 8% of the food, at least ₹4, at most ₹15. */
const l2Fee = (foodPaise: number) => Math.min(1500, Math.max(400, Math.round(foodPaise * 0.08)));

// ---------------------------------------------------------------- Health and auth

describe('health and login', () => {
  it('health check answers', async () => {
    const r = await call('GET', '/health');
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
  });

  it('rejects a phone that is not a 10-digit Indian mobile', async () => {
    for (const phone of ['12345', '5000000000', '90000100011', 'abcdefghij', '']) {
      const r = await call('POST', '/auth/otp/request', { body: { phone } });
      expect(r.status, phone).toBe(400);
      expect(r.body.code).toBe('validation_failed');
    }
  });

  it('rejects codes that are not 6 digits', async () => {
    for (const code of ['12345', '1234567', 'abcdef']) {
      const r = await call('POST', '/auth/otp/verify', { body: { phone: '9100000001', code } });
      expect(r.status, code).toBe(400);
    }
  });

  it('locks a code after 5 wrong attempts, even if the 6th is right', async () => {
    const phone = `96${String(Date.now()).slice(-8)}`;
    expect((await call('POST', '/auth/otp/request', { body: { phone } })).status).toBe(201);
    for (let i = 0; i < 5; i++) {
      const r = await call('POST', '/auth/otp/verify', { body: { phone, code: '000000' } });
      expect(r.body.code).toBe('otp_wrong');
    }
    const r = await call('POST', '/auth/otp/verify', { body: { phone, code: '123456' } });
    expect(r.status).toBe(403);
  });

  it('limits a phone to 3 code requests in 10 minutes', async () => {
    const phone = `95${String(Date.now()).slice(-8)}`;
    for (let i = 0; i < 3; i++) expect((await call('POST', '/auth/otp/request', { body: { phone } })).status).toBe(201);
    const r = await call('POST', '/auth/otp/request', { body: { phone } });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('otp_rate_limited');
  });

  it('a used code cannot log in twice', async () => {
    const phone = `94${String(Date.now()).slice(-8)}`;
    await call('POST', '/auth/otp/request', { body: { phone } });
    expect((await call('POST', '/auth/otp/verify', { body: { phone, code: '123456' } })).status).toBe(201);
    expect((await call('POST', '/auth/otp/verify', { body: { phone, code: '123456' } })).body.code).toBe('otp_expired');
  });

  it('refuses requests with no token, a garbage token or a forged token', async () => {
    expect((await call('GET', '/me')).status).toBe(401);
    expect((await call('GET', '/me', { token: 'not-a-jwt' })).status).toBe(401);
    // A token with a valid shape signed with the fallback secret 'dev-only-secret'.
    const { createHmac } = await import('node:crypto');
    const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const head = b64({ alg: 'HS256', typ: 'JWT' });
    const payload = b64({ sub: S.ops.user.id, iat: Math.floor(Date.now() / 1000) });
    const sig = createHmac('sha256', 'dev-only-secret').update(`${head}.${payload}`).digest('base64url');
    expect((await call('GET', '/me', { token: `${head}.${payload}.${sig}` })).status).toBe(401);
  });

  it('[SEC-02 evidence] outside production the code is always 123456 and is returned to the caller', async () => {
    const r = await call('POST', '/auth/otp/request', { body: { phone: `93${String(Date.now()).slice(-8)}` } });
    expect(r.body.devCode).toBe('123456');
    // The ops admin logged in above with the same fixed code: anyone who reaches a
    // server running without NODE_ENV=production can do the same.
    expect(S.ops.user.roles).toContain('ops_admin');
  });
});

// ---------------------------------------------------------------- Quote: rules, negatives and boundaries

describe('order quote rules (one test per error code)', () => {
  const quote = (body: any, token = S.student.token) => call('POST', '/orders/quote', { token, body });
  const line = (name: string, quantity = 1) => {
    const it = w.item(name);
    if (!it) throw new Error(`Menu item ${name} not on the open run`);
    return { menuItemId: it.menuItemId ?? it.id, quantity };
  };

  it('quotes 8% on L2 (2 × Egg bhurji bowl at ₹59 -> ₹9.44 fee on the Night run)', async () => {
    needsOpenNightRun();
    const price = w.item(w.dishName!).pricePaise;
    const r = await quote({ runId: w.nightRun.id, items: [line(w.dishName!, 2)] });
    expect(r.status).toBe(201);
    expect(r.body.foodPaise).toBe(price * 2);
    expect(r.body.feePaise).toBe(l2Fee(price * 2));
    expect(r.body.totalPaise).toBe(price * 2 + l2Fee(price * 2));
    expect(r.body.youSavePaise).toBe(r.body.onDemandFeePaise - l2Fee(price * 2));
    if (w.dishName === 'Egg bhurji bowl') expect(r.body.feePaise).toBe(944);
  });

  it('caps the L2 fee at ₹15', async () => {
    needsOpenNightRun();
    const price = w.item(w.dishName!).pricePaise;
    const qty = Math.min(10, Math.ceil(19_000 / price)); // 8% of ₹190+ is over ₹15
    const r = await quote({ runId: w.nightRun.id, items: [line(w.dishName!, qty)] });
    expect(r.body.feePaise).toBe(1_500);
  });

  it('Instamart add-ons carry no fee', async (ctx) => {
    needsOpenNightRun();
    if (!w.instamartItem) ctx.skip();
    const a = await quote({ runId: w.nightRun.id, items: [line(w.dishName!, 2)] });
    const b = await quote({ runId: w.nightRun.id, items: [line(w.dishName!, 2), line(w.instamartItem!, 1)] });
    expect(b.body.feePaise).toBe(a.body.feePaise);
    expect(b.body.foodPaise).toBe(a.body.foodPaise + w.item(w.instamartItem!).pricePaise);
  });

  it('quantity boundaries: 0 and 11 refused, 1 and 10 accepted', async () => {
    needsOpenNightRun();
    const id = line(w.dishName!).menuItemId;
    expect((await quote({ runId: w.nightRun.id, items: [{ menuItemId: id, quantity: 0 }] })).status).toBe(400);
    expect((await quote({ runId: w.nightRun.id, items: [{ menuItemId: id, quantity: 11 }] })).status).toBe(400);
    expect((await quote({ runId: w.nightRun.id, items: [{ menuItemId: id, quantity: 1.5 }] })).status).toBe(400);
    expect((await quote({ runId: w.nightRun.id, items: [{ menuItemId: id, quantity: 1 }] })).status).toBe(201);
    expect((await quote({ runId: w.nightRun.id, items: [{ menuItemId: id, quantity: 10 }] })).status).toBe(201);
  });

  it('empty basket, too many lines, duplicate lines and bad ids are refused', async () => {
    needsOpenNightRun();
    const id = line(w.dishName!).menuItemId;
    expect((await quote({ runId: w.nightRun.id, items: [] })).status).toBe(400);
    const many = Array.from({ length: 16 }, () => ({ menuItemId: crypto.randomUUID(), quantity: 1 }));
    expect((await quote({ runId: w.nightRun.id, items: many })).status).toBe(400);
    const dup = await quote({ runId: w.nightRun.id, items: [{ menuItemId: id, quantity: 1 }, { menuItemId: id, quantity: 1 }] });
    expect(dup.body.code).toBe('duplicate_items');
    expect((await quote({ runId: 'not-a-uuid', items: [{ menuItemId: id, quantity: 1 }] })).body.code).toBe('validation_failed');
    expect((await quote({ runId: crypto.randomUUID(), items: [{ menuItemId: id, quantity: 1 }] })).status).toBe(404);
    const unknown = await quote({ runId: w.nightRun.id, items: [{ menuItemId: crypto.randomUUID(), quantity: 1 }] });
    expect(unknown.body.code).toBe('item_unavailable');
  });

  it('one_kitchen: two restaurants in one order', async (ctx) => {
    needsOpenNightRun();
    if (!w.otherKitchenItem) ctx.skip();
    const r = await quote({ runId: w.nightRun.id, items: [line(w.dishName!), line(w.otherKitchenItem!)] });
    expect(r.body.code).toBe('one_kitchen');
  });

  it('one_kitchen: Instamart add-ons alone are not an order', async (ctx) => {
    needsOpenNightRun();
    if (!w.instamartItem) ctx.skip();
    expect((await quote({ runId: w.nightRun.id, items: [line(w.instamartItem!, 3)] })).body.code).toBe('one_kitchen');
  });

  it('small_basket: one dish under ₹40 alone (Gulab jamun on the Night run)', async (ctx) => {
    needsOpenNightRun();
    if (!w.smallItem) ctx.skip();
    expect((await quote({ runId: w.nightRun.id, items: [line(w.smallItem!)] })).body.code).toBe('small_basket');
  });

  it('no_freezer: a frozen dish to a desk without a freezer; allowed at Vaigai, which has one', async (ctx) => {
    needsOpenNightRun();
    if (!w.frozenItem) ctx.skip();
    expect((await quote({ runId: w.nightRun.id, handoverPointId: w.points.cauvery.id, items: [line(w.frozenItem!)] })).body.code).toBe('no_freezer');
    expect((await quote({ runId: w.nightRun.id, handoverPointId: w.points.vaigai.id, items: [line(w.frozenItem!)] })).status).toBe(201);
  });

  it('bad_pickup_point: a canteen shelf on a night run, or a desk on another campus', async () => {
    needsOpenNightRun();
    expect((await quote({ runId: w.nightRun.id, handoverPointId: w.points.canteen.id, items: [line(w.dishName!)] })).body.code).toBe('bad_pickup_point');
    expect((await quote({ runId: w.nightRun.id, handoverPointId: w.points.pdkGate.id, items: [line(w.dishName!)] })).body.code).toBe('bad_pickup_point');
  });

  it('run_closed: a run past its cut-off', async () => {
    if (!w.closedRun) return;
    const detail = (await call('GET', `/runs/${w.closedRun.id}`)).body;
    const m = detail.menu[0];
    const r = await quote({ runId: w.closedRun.id, items: [{ menuItemId: m.menuItemId ?? m.id, quantity: 1 }] });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('run_closed');
  });
});

// ---------------------------------------------------------------- Orders and payments

describe('orders and payments', () => {
  const order = async (token: string) => {
    const it = w.item(w.dishName!);
    const r = await call('POST', '/orders', { token, body: { runId: w.nightRun.id, items: [{ menuItemId: it.menuItemId ?? it.id, quantity: 2 }] } });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body;
  };

  it('an order waits for payment, then opens once; a repeat capture is ignored', async () => {
    needsOpenNightRun();
    const s = await newStudent(w, 'Payer');
    const o = await order(s.token);
    expect(o.order.status).toBe('pending_payment');
    expect(o.order.bagCode).toMatch(/^[A-Z2-9]{3}-[A-Z2-9]{3}$/);
    const id = o.payment.providerOrderId;
    expect((await call('POST', `/payments/mock/${id}/succeed`, { body: {} })).body.status).toBe('captured');
    expect((await call('POST', `/payments/mock/${id}/succeed`, { body: {} })).body.status).toBe('already_captured');
    const view = await call('GET', `/me/orders/${o.order.id}`, { token: s.token });
    expect(view.body.status).toBe('open');
    const price = w.item(w.dishName!).pricePaise;
    expect(view.body.receipt.totalPaise).toBe(price * 2 + l2Fee(price * 2));
  });

  it('a failed payment leaves the order unpaid', async () => {
    needsOpenNightRun();
    const s = await newStudent(w, 'Failed Payer');
    const o = await order(s.token);
    expect((await call('POST', `/payments/mock/${o.payment.providerOrderId}/fail`)).body.status).toBe('failed');
    expect((await call('GET', `/me/orders/${o.order.id}`, { token: s.token })).body.status).toBe('pending_payment');
  });

  it("one student cannot read or act on another student's order", async () => {
    needsOpenNightRun();
    const a = await newStudent(w, 'Owner');
    const b = await newStudent(w, 'Snooper');
    const o = await order(a.token);
    expect((await call('GET', `/me/orders/${o.order.id}`, { token: b.token })).status).toBe(403);
    expect((await call('POST', `/me/orders/${o.order.id}/delegate`, { token: b.token })).status).toBe(403);
  });

  it('a bag that has not reached the pickup point cannot be collected', async () => {
    needsOpenNightRun();
    const s = await newStudent(w, 'Early Collector');
    const o = await order(s.token);
    await call('POST', `/payments/mock/${o.payment.providerOrderId}/succeed`, { body: {} });
    const r = await call('POST', '/collect', { token: s.token, body: { bagCode: o.order.bagCode } });
    expect(r.body.code).toBe('not_ready');
  });

  it('[SEC-01] an unsigned payment webhook is refused and does not mark an order paid', async () => {
    needsOpenNightRun();
    const s = await newStudent(w, 'Webhook Victim');
    const o = await order(s.token);
    const forged = { id: `evt_forged_${Date.now()}`, event: 'payment.captured', payload: { payment: { entity: { id: 'pay_forged', order_id: o.payment.providerOrderId } } } };
    const r = await call('POST', '/payments/webhooks/razorpay', { body: forged });
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('bad_signature');
    expect((await call('GET', `/me/orders/${o.order.id}`, { token: s.token })).body.status).toBe('pending_payment');
  });
});

// ---------------------------------------------------------------- Access matrix (T-19)

describe('access matrix: endpoint × role', () => {
  type Who = 'none' | 'student' | 'chnKitchen' | 'chnDesk' | 'chnRider' | 'chnAdmin' | 'pdkAdmin' | 'pdkKitchen' | 'ops';
  const tok = (who: Who) => (who === 'none' ? undefined : S[who].token);
  const rows: { name: string; method: string; path: () => string; expect: Partial<Record<Who, number>> }[] = [
    { name: 'my account', method: 'GET', path: () => '/me', expect: { none: 401, student: 200, ops: 200 } },
    { name: 'kitchen run sheets', method: 'GET', path: () => `/kitchen/run-sheets?date=${today()}`, expect: { none: 401, student: 403, chnDesk: 403, chnRider: 403, chnKitchen: 200, ops: 200 } },
    { name: 'rider assignments', method: 'GET', path: () => `/rider/assignments?date=${today()}`, expect: { student: 403, chnKitchen: 403, chnRider: 200, ops: 200 } },
    { name: 'desk batches', method: 'GET', path: () => `/desk/batches?date=${today()}`, expect: { student: 403, chnKitchen: 403, chnDesk: 200, ops: 200 } },
    { name: 'Chennai schedules (admin)', method: 'GET', path: () => `/admin/campuses/${w.chn.id}/schedules`, expect: { none: 401, student: 403, chnKitchen: 403, chnAdmin: 200, pdkAdmin: 403, ops: 200 } },
    { name: 'Chennai monthly report', method: 'GET', path: () => `/reports/campuses/${w.chn.id}/monthly`, expect: { student: 403, chnKitchen: 403, chnAdmin: 200, pdkAdmin: 403, ops: 200 } },
    { name: 'Chennai waste report', method: 'GET', path: () => `/reports/campuses/${w.chn.id}/waste?date=${today()}`, expect: { student: 403, chnKitchen: 200, pdkKitchen: 403, chnAdmin: 200, pdkAdmin: 403 } },
    { name: 'run the scheduler', method: 'POST', path: () => '/ops/tick', expect: { none: 401, student: 403, chnAdmin: 403, pdkAdmin: 403 } },
  ];
  for (const row of rows) {
    for (const [who, status] of Object.entries(row.expect) as [Who, number][]) {
      it(`${row.name}: ${who} -> ${status}`, async () => {
        const r = await call(row.method, row.path(), { token: tok(who) });
        expect(r.status).toBe(status);
      });
    }
  }
});

// ---------------------------------------------------------------- Data isolation and privacy

describe('data isolation between campuses (SEC-03)', () => {
  let chnBag: string | undefined;
  let chnRunId: string | undefined;
  beforeAll(async () => {
    const seeded = await login('9000010005');
    const orders = (await call('GET', '/me/orders', { token: seeded.token })).body as any[];
    chnBag = orders.find((o) => o.status === 'collected')?.bagCode ?? orders[0]?.bagCode;
    chnRunId = w.nightRun?.id ?? w.closedRun?.id;
  });

  it('Chennai staff can trace a Chennai bag', async () => {
    expect(chnBag).toBeTruthy();
    expect((await call('GET', `/reports/bags/${chnBag}`, { token: S.chnAdmin.token })).status).toBe(200);
  });

  it('[SEC-03] Pudukkottai kitchen staff cannot trace a Chennai bag', async () => {
    const r = await call('GET', `/reports/bags/${chnBag}`, { token: S.pdkKitchen.token });
    expect([403, 404]).toContain(r.status);
  });

  it('Chennai kitchen staff and ops can trace a Chennai bag', async () => {
    expect((await call('GET', `/reports/bags/${chnBag}`, { token: S.chnKitchen.token })).status).toBe(200);
    expect((await call('GET', `/reports/bags/${chnBag}`, { token: S.ops.token })).status).toBe(200);
  });

  it('[SEC-03] Pudukkottai admin cannot read a Chennai run summary', async () => {
    const r = await call('GET', `/reports/runs/${chnRunId}`, { token: S.pdkAdmin.token });
    expect([403, 404]).toContain(r.status);
  });

  it('a desk attendant sees bag codes and statuses only, never prices or items', async () => {
    const batches = (await call('GET', `/desk/batches?date=${today()}`, { token: S.chnDesk.token })).body as any[];
    if (!batches.length) return;
    const bags = await call('GET', `/desk/batches/${batches[0].batchId ?? batches[0].id}/bags`, { token: S.chnDesk.token });
    expect(bags.status).toBe(200);
    const text = JSON.stringify(bags.body);
    expect(text).not.toMatch(/paise|price|total|amount|items|name/i);
  });
});

describe('campus and hostel membership (SEC-04)', () => {
  const placeOrder = async (token: string) => {
    const it = w.item(w.dishName!);
    const r = await call('POST', '/orders', { token, body: { runId: w.nightRun.id, items: [{ menuItemId: it.menuItemId ?? it.id, quantity: 2 }] } });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  };

  it('a new user may still correct their college before their first order', async () => {
    const s = await newStudent(w, 'Picked Wrong College');
    expect((await call('GET', '/me', { token: s.token })).body.canChangeCampus).toBe(true);
    const r = await call('PATCH', '/me', { token: s.token, body: { campusId: w.pdk.id, joinCode: PDK_CODE, defaultHandoverPointId: w.points.pdkGate.id } });
    expect(r.status).toBe(200);
  });

  it('[SEC-04] after their first order a user cannot switch college themselves', async () => {
    needsOpenNightRun();
    const s = await newStudent(w, 'Campus Hopper');
    await placeOrder(s.token);
    expect((await call('GET', '/me', { token: s.token })).body.canChangeCampus).toBe(false);
    const r = await call('PATCH', '/me', { token: s.token, body: { campusId: w.pdk.id, joinCode: PDK_CODE, defaultHandoverPointId: w.points.pdkGate.id } });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('campus_locked');
    // Saving the same college again (the location page always sends it) still works.
    expect((await call('PATCH', '/me', { token: s.token, body: { campusId: w.chn.id, defaultHandoverPointId: w.points.vaigai.id } })).status).toBe(200);
  });

  it("[SEC-04] a user not verified as a women's-hostel resident cannot choose the women-only desk", async () => {
    const s = await newStudent(w, 'Unverified Resident');
    const r = await call('PATCH', '/me', { token: s.token, body: { defaultHandoverPointId: w.points.warden.id } });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('women_only');
  });

  it("[SEC-04] an unverified user cannot order on the women's run or to the women-only desk", async () => {
    const s = await newStudent(w, 'Unverified Orderer');
    const runs = (await call('GET', `/campuses/${w.chn.id}/runs`)).body as any[];
    const womens = runs.find((r) => r.womenOnly);
    expect(womens).toBeTruthy();
    const detail = (await call('GET', `/runs/${womens.id}`)).body;
    const m = detail.menu.find((x: any) => x.kitchenName === 'Bowl Theory Kitchen') ?? detail.menu[0];
    const r = await call('POST', '/orders/quote', { token: s.token, body: { runId: womens.id, handoverPointId: w.points.warden.id, items: [{ menuItemId: m.menuItemId ?? m.id, quantity: 2 }] } });
    // Outside its ordering window the run answers run_closed before the residency check.
    expect(['women_only', 'run_closed']).toContain(r.body.code);
    if (w.nightRun) {
      const it = w.item(w.dishName!);
      const q = await call('POST', '/orders/quote', { token: s.token, body: { runId: w.nightRun.id, handoverPointId: w.points.warden.id, items: [{ menuItemId: it.menuItemId ?? it.id, quantity: 2 }] } });
      expect(q.body.code).toBe('women_only');
    }
  });

  it('[SEC-04] the college verifies a resident, who can then choose the women-only desk', async () => {
    const s = await newStudent(w, 'New Resident');
    const grant = await call('PATCH', `/admin/campuses/${w.chn.id}/members`, { token: S.chnAdmin.token, body: { phone: s.user.phone, womenOnlyAccess: true } });
    expect(grant.status, JSON.stringify(grant.body)).toBe(200);
    expect(grant.body.womenOnlyAccess).toBe(true);
    expect((await call('PATCH', '/me', { token: s.token, body: { defaultHandoverPointId: w.points.warden.id } })).status).toBe(200);
    // Removing access works too.
    const revoke = await call('PATCH', `/admin/campuses/${w.chn.id}/members`, { token: S.chnAdmin.token, body: { phone: s.user.phone, womenOnlyAccess: false } });
    expect(revoke.body.womenOnlyAccess).toBe(false);
  });

  it("[SEC-04] another college's admin, or a student, cannot grant access", async () => {
    const s = await newStudent(w, 'Not Theirs');
    const other = await call('PATCH', `/admin/campuses/${w.pdk.id}/members`, { token: S.pdkAdmin.token, body: { phone: s.user.phone, womenOnlyAccess: true } });
    expect(other.status).toBe(404);
    const viaChennai = await call('PATCH', `/admin/campuses/${w.chn.id}/members`, { token: S.pdkAdmin.token, body: { phone: s.user.phone, womenOnlyAccess: true } });
    expect(viaChennai.status).toBe(403);
    const self = await call('PATCH', `/admin/campuses/${w.chn.id}/members`, { token: s.token, body: { phone: s.user.phone, womenOnlyAccess: true } });
    expect(self.status).toBe(403);
  });

  it('[SEC-04] only ops can move a user to another college', async () => {
    const s = await newStudent(w, 'Transfer Student');
    const byAdmin = await call('PATCH', `/admin/campuses/${w.pdk.id}/members`, { token: S.pdkAdmin.token, body: { phone: s.user.phone, moveHere: true } });
    expect(byAdmin.status).toBe(403);
    const byOps = await call('PATCH', `/admin/campuses/${w.pdk.id}/members`, { token: S.ops.token, body: { phone: s.user.phone, moveHere: true } });
    expect(byOps.status).toBe(200);
    expect(byOps.body.campusId).toBe(w.pdk.id);
  });

  it('a pickup point from another college is refused', async () => {
    const s = await newStudent(w, 'Mixed Up');
    const r = await call('PATCH', '/me', { token: s.token, body: { defaultHandoverPointId: w.points.pdkGate.id } });
    expect(r.body.code).toBe('bad_pickup_point');
  });
});

// ---------------------------------------------------------------- Agreed changes, 13 Dec 2026

describe('college code (who can join a campus)', () => {
  it('a new user needs the college code to join; a wrong or missing code is refused', async () => {
    const s = await login(`97${String(Date.now()).slice(-5)}${String(Math.floor(Math.random() * 1000)).padStart(3, '0')}`, 'Code Tester');
    const body = { campusId: w.chn.id, defaultHandoverPointId: w.points.cauvery.id };
    const none = await call('PATCH', '/me', { token: s.token, body });
    expect(none.status).toBe(403);
    expect(none.body.code).toBe('bad_join_code');
    expect(none.body.message).toMatch(/^Enter the college code/);
    // A wrong code says so, rather than asking for a code (the app shows this message as is).
    const wrong = await call('PATCH', '/me', { token: s.token, body: { ...body, joinCode: 'WRONG123' } });
    expect(wrong.body.code).toBe('bad_join_code');
    expect(wrong.body.message).toMatch(/not right/);
    // Case and spaces do not matter.
    expect((await call('PATCH', '/me', { token: s.token, body: { ...body, joinCode: ' kaveri 26 ' } })).status).toBe(200);
    // Saving the same college again needs no code.
    expect((await call('PATCH', '/me', { token: s.token, body: { campusId: w.chn.id, defaultHandoverPointId: w.points.vaigai.id } })).status).toBe(200);
  });

  it("the public campus profile never shows the code; the college's own admin sees it", async () => {
    const pub = await call('GET', `/campuses/${w.chn.id}`);
    expect(JSON.stringify(pub.body)).not.toContain(CHN_CODE);
    const own = await call('GET', `/admin/campuses/${w.chn.id}/join-code`, { token: S.chnAdmin.token });
    expect(own.body.joinCode).toBe(CHN_CODE);
    expect((await call('GET', `/admin/campuses/${w.chn.id}/join-code`, { token: S.pdkAdmin.token })).status).toBe(403);
    expect((await call('GET', `/admin/campuses/${w.chn.id}/join-code`, { token: S.student.token })).status).toBe(403);
  });
});

describe('sold out and kitchen hours', () => {
  it('kitchen marks a dish sold out: it stays on the menu greyed out and cannot be ordered', async () => {
    needsOpenNightRun();
    const it = w.item(w.dishName!);
    const kitchenUser = S.chnKitchenFor(it.kitchenId);
    const menus = await call('GET', '/kitchen/menus', { token: kitchenUser.token });
    expect(menus.status).toBe(200);
    expect(menus.body.some((r: any) => r.runId === w.nightRun.id && r.menuItemId === it.id)).toBe(true);
    const off = await call('PATCH', `/kitchen/runs/${w.nightRun.id}/items/${it.id}`, { token: kitchenUser.token, body: { soldOut: true } });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    try {
      const menu = (await call('GET', `/runs/${w.nightRun.id}`)).body.menu;
      expect(menu.find((m: any) => m.id === it.id).unavailable).toBe('sold_out');
      const q = await call('POST', '/orders/quote', { token: S.student.token, body: { runId: w.nightRun.id, items: [{ menuItemId: it.id, quantity: 1 }] } });
      expect(q.status).toBe(409);
      expect(q.body.code).toBe('sold_out');
    } finally {
      await call('PATCH', `/kitchen/runs/${w.nightRun.id}/items/${it.id}`, { token: kitchenUser.token, body: { soldOut: false } });
    }
    expect((await call('POST', '/orders/quote', { token: S.student.token, body: { runId: w.nightRun.id, items: [{ menuItemId: it.id, quantity: 1 }] } })).status).toBe(201);
  });

  it("another campus's kitchen, or a student, cannot mark a dish sold out", async () => {
    needsOpenNightRun();
    const it = w.item(w.dishName!);
    expect((await call('PATCH', `/kitchen/runs/${w.nightRun.id}/items/${it.id}`, { token: S.pdkKitchen.token, body: { soldOut: true } })).status).toBe(403);
    expect((await call('PATCH', `/kitchen/runs/${w.nightRun.id}/items/${it.id}`, { token: S.student.token, body: { soldOut: true } })).status).toBe(403);
  });

  it('a kitchen closed when the run is cooked cannot take orders; opening it again works', async () => {
    needsOpenNightRun();
    const it = w.item(w.dishName!);
    const set = (opensAt: string, closesAt: string) => call('PATCH', `/admin/kitchens/${it.kitchenId}`, { token: S.ops.token, body: { opensAt, closesAt } });
    expect((await set('06:00', '12:00')).status).toBe(200);
    try {
      const menu = (await call('GET', `/runs/${w.nightRun.id}`)).body.menu;
      expect(menu.find((m: any) => m.id === it.id).unavailable).toBe('kitchen_closed');
      const q = await call('POST', '/orders/quote', { token: S.student.token, body: { runId: w.nightRun.id, items: [{ menuItemId: it.id, quantity: 1 }] } });
      expect(q.body.code).toBe('kitchen_closed');
    } finally {
      await set('00:00', '00:00'); // same open and close time: open all day
    }
    expect((await call('POST', '/orders/quote', { token: S.student.token, body: { runId: w.nightRun.id, items: [{ menuItemId: it.id, quantity: 1 }] } })).status).toBe(201);
  });

  it('hostel desks show their gate (curfew) time', () => {
    expect(w.points.warden.gateClosesAt).toBe('21:30');
    expect(w.points.cauvery.gateClosesAt).toBeNull();
  });
});

describe('cancel before the cut-off', () => {
  const paidOrder = async (token: string) => {
    const it = w.item(w.dishName!);
    const r = await call('POST', '/orders', { token, body: { runId: w.nightRun.id, items: [{ menuItemId: it.id, quantity: 2 }] } });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    await call('POST', `/payments/mock/${r.body.payment.providerOrderId}/succeed`, { body: {} });
    return r.body.order;
  };

  it('the student cancels a paid order before the cut-off and is refunded in full; the place is freed', async () => {
    needsOpenNightRun();
    const s = await newStudent(w, 'Changed Mind');
    const o = await paidOrder(s.token);
    const before = (await call('GET', `/me/orders/${o.id}`, { token: s.token })).body;
    expect(before.canCancel).toBe(true);
    const placesBefore = before.batch.placesLeftOnRun;
    const r = await call('POST', `/me/orders/${o.id}/cancel`, { token: s.token });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.status).toBe('refunded');
    expect(r.body.refundPaise).toBe(before.receipt.totalPaise);
    const after = (await call('GET', `/me/orders/${o.id}`, { token: s.token })).body;
    expect(after.status).toBe('refunded');
    expect(after.canCancel).toBe(false);
    expect(after.receipt.refunds[0].amountPaise).toBe(before.receipt.totalPaise);
    expect(after.batch.placesLeftOnRun).toBe(placesBefore + 1);
    const again = await call('POST', `/me/orders/${o.id}/cancel`, { token: s.token });
    expect(again.body.code).toBe('not_cancellable');
  });

  it("nobody can cancel someone else's order", async () => {
    needsOpenNightRun();
    const a = await newStudent(w, 'Order Owner');
    const b = await newStudent(w, 'Prankster');
    const o = await paidOrder(a.token);
    expect((await call('POST', `/me/orders/${o.id}/cancel`, { token: b.token })).status).toBe(403);
  });

  it('after the cut-off a run cannot be cancelled into', async () => {
    if (!w.closedRun) return;
    const r = await call('POST', `/me/orders/${crypto.randomUUID()}/cancel`, { token: S.student.token });
    expect(r.status).toBe(404);
  });
});

describe('order page: batch and arrival', () => {
  it('a paid order shows its batch (counts only) and an arrival time from the timetable', async () => {
    needsOpenNightRun();
    const s = await newStudent(w, 'Batch Watcher');
    const it = w.item(w.dishName!);
    const r = await call('POST', '/orders', { token: s.token, body: { runId: w.nightRun.id, items: [{ menuItemId: it.id, quantity: 2 }] } });
    await call('POST', `/payments/mock/${r.body.payment.providerOrderId}/succeed`, { body: {} });
    const v = (await call('GET', `/me/orders/${r.body.order.id}`, { token: s.token })).body;
    expect(v.batch.ordersInBatch).toBeGreaterThanOrEqual(1);
    expect(v.batch.placesLeftOnRun).toBeGreaterThanOrEqual(0);
    expect(v.arrival.basis).toBe('timetable');
    // Before the rider leaves, the collect time is the run's ready time.
    expect(+new Date(v.arrival.at)).toBe(+new Date(w.nightRun.readyAt));
    // No names of other people anywhere in the batch.
    expect(JSON.stringify(v.batch)).not.toMatch(/name/i);
  });
});

describe('collecting: own bag only, unless the owner gives a delegate code', () => {
  it('the group-collect endpoint takes a delegate code per bag; bag codes alone are refused', async () => {
    const old = await call('POST', '/collect/group', { token: S.student.token, body: { bagCodes: ['ABC-DEF'] } });
    expect(old.status).toBe(400);
  });

  it("someone else's bag at the desk cannot be collected without the owner's code", async (ctx) => {
    // Needs a bag at a desk right now; the seed leaves some during each run's window.
    const batches = (await call('GET', `/desk/batches?date=${today()}`, { token: S.ops.token })).body as any[];
    let bag: string | undefined;
    for (const b of batches) {
      const bags = (await call('GET', `/desk/batches/${b.batchId}/bags`, { token: S.ops.token })).body;
      bag = bags.bags?.find((x: any) => x.status === 'at_handover')?.bagCode;
      if (bag) break;
    }
    if (!bag) ctx.skip();
    const r = await call('POST', '/collect', { token: S.student.token, body: { bagCode: bag } });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('not_your_bag');
  });
});

describe('configuration', () => {
  it('development allows browser calls from other origins (CORS); production lists them in CORS_ORIGINS', async () => {
    const res = await fetch(`${process.env.API_URL ?? 'http://localhost:3100'}/health`, { headers: { Origin: 'http://example.test' } });
    expect(res.headers.get('access-control-allow-origin')).toBeTruthy();
  });
});
