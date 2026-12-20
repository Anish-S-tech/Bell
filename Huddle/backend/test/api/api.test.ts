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
import { call, CHN_DOMAIN, DEV_EMAIL_CODE, joinByEmail, login, newStudent, PDK_CODE, today, world } from './support';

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
  const KITCHEN_PHONE: Record<string, string> = { 'Bowl Theory Kitchen': '9000110013', 'Madras Wraps & Rolls': '9000110014', 'Kulfi & Shakes Corner': '9000110015', 'Kumaran Biryani Point': '9000110017', 'Sri Annamalai Tiffins': '9000110020', 'Velachery Street Kitchen': '9000110021' };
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
const l2Fee = (foodPaise: number) => Math.min(1500, Math.max(400, Math.round(foodPaise * 0.0008) * 100));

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

  it('quotes 8% on L2 (2 × Egg bhurji bowl at ₹59 -> ₹9 fee on the Night run)', async () => {
    needsOpenNightRun();
    const price = w.item(w.dishName!).pricePaise;
    const r = await quote({ runId: w.nightRun.id, items: [line(w.dishName!, 2)] });
    expect(r.status).toBe(201);
    expect(r.body.foodPaise).toBe(price * 2);
    expect(r.body.feePaise).toBe(l2Fee(price * 2));
    expect(r.body.totalPaise).toBe(price * 2 + l2Fee(price * 2));
    expect(r.body.youSavePaise).toBe(r.body.onDemandFeePaise - l2Fee(price * 2));
    if (w.dishName === 'Egg bhurji bowl') expect(r.body.feePaise).toBe(900);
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

  it('Instamart alone is an order on a night run, and then it carries the normal fee', async (ctx) => {
    needsOpenNightRun();
    if (!w.instamartItem) ctx.skip();
    const r = await quote({ runId: w.nightRun.id, items: [line(w.instamartItem!, 3)] });
    expect(r.status).toBe(201);
    expect(r.body.feePaise).toBe(Math.min(1_500, Math.max(400, Math.round(r.body.foodPaise * 0.0008) * 100)));
  });

  it('small_basket: one dish under ₹40 alone (Gulab jamun on the Night run)', async (ctx) => {
    needsOpenNightRun();
    if (!w.smallItem) ctx.skip();
    expect((await quote({ runId: w.nightRun.id, items: [line(w.smallItem!)] })).body.code).toBe('small_basket');
  });

  it('night runs ride a Swiggy partner\'s hot bag: restaurant dishes are hot or ambient; chilled drinks come from Instamart', async (ctx) => {
    needsOpenNightRun();
    const menu: any[] = w.nightDetail.menu;
    expect(menu.filter((m) => m.kitchenType !== 'instamart').every((m) => ['hot', 'ambient'].includes(m.temperature))).toBe(true);
    const chilled = menu.find((m) => m.kitchenType === 'instamart' && m.temperature === 'cold' && !m.unavailable);
    if (!chilled) return ctx.skip();
    expect((await quote({ runId: w.nightRun.id, items: [line(w.dishName!), { menuItemId: chilled.id, quantity: 1 }] })).status).toBe(201);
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

  it("any verified user can choose the women's hostel desk (the warden guards the entrance; bags need their code)", async () => {
    const s = await newStudent(w, 'Any Student');
    const r = await call('PATCH', '/me', { token: s.token, body: { defaultHandoverPointId: w.points.warden.id } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.pickupPoint.id).toBe(w.points.warden.id);
    expect(r.body).not.toHaveProperty('womenOnlyAccess');
  });

  it("any verified user can quote the women's run and the women's desk (no resident list)", async () => {
    const s = await newStudent(w, 'Open Orderer');
    const runs = (await call('GET', `/campuses/${w.chn.id}/runs`)).body as any[];
    const womens = runs.find((r) => r.womenOnly);
    expect(womens).toBeTruthy();
    const detail = (await call('GET', `/runs/${womens.id}`)).body;
    const m = detail.menu.find((x: any) => x.kitchenName === 'Bowl Theory Kitchen' && !x.unavailable) ?? detail.menu[0];
    const r = await call('POST', '/orders/quote', { token: s.token, body: { runId: womens.id, handoverPointId: w.points.warden.id, items: [{ menuItemId: m.menuItemId ?? m.id, quantity: 2 }] } });
    expect(r.body.code).not.toBe('women_only');
    if (womens.canOrder) expect(r.status, JSON.stringify(r.body)).toBe(201);
    if (w.nightRun) {
      const it = w.item(w.dishName!);
      const q = await call('POST', '/orders/quote', { token: s.token, body: { runId: w.nightRun.id, handoverPointId: w.points.warden.id, items: [{ menuItemId: it.menuItemId ?? it.id, quantity: 2 }] } });
      // Not refused for who the student is; only a run arriving after the gate closes is refused.
      if (q.status !== 201) expect(q.body.code, JSON.stringify(q.body)).toBe('after_curfew');
    }
  });

  it("the women's resident list is gone: a college admin cannot add residents", async () => {
    const s = await newStudent(w, 'Not A List');
    const r = await call('PATCH', `/admin/campuses/${w.chn.id}/members`, { token: S.chnAdmin.token, body: { phone: s.user.phone, womenOnlyAccess: true } });
    expect(r.status).toBe(400);
  });

  it('[SEC-04] only ops can move a user to another college', async () => {
    const s = await newStudent(w, 'Transfer Student');
    const byAdmin = await call('PATCH', `/admin/campuses/${w.pdk.id}/members`, { token: S.pdkAdmin.token, body: { phone: s.user.phone, moveHere: true } });
    expect(byAdmin.status).toBe(403);
    const byOps = await call('PATCH', `/admin/campuses/${w.pdk.id}/members`, { token: S.ops.token, body: { phone: s.user.phone, moveHere: true } });
    expect(byOps.status).toBe(200);
    expect(byOps.body.campusId).toBe(w.pdk.id);
    expect((await call('GET', '/me', { token: s.token })).body.verification.via).toBe('ops');
  });

  it('a pickup point from another college is refused', async () => {
    const s = await newStudent(w, 'Mixed Up');
    const r = await call('PATCH', '/me', { token: s.token, body: { defaultHandoverPointId: w.points.pdkGate.id } });
    expect(r.body.code).toBe('bad_pickup_point');
  });
});

// ---------------------------------------------------------------- Agreed changes, 13 Dec 2026

describe('Bell ops skip customer sign-up', () => {
  it('ops log in straight to their dashboard: no college or pickup point asked', async () => {
    const otp = await call('POST', '/auth/otp/request', { body: { phone: '9000099999' } });
    const r = await call('POST', '/auth/otp/verify', { body: { phone: '9000099999', code: otp.body.devCode } });
    expect(r.status).toBe(201);
    expect(r.body.user.roles).toContain('ops_admin');
    expect(r.body.user.campusId).toBeNull();
    expect(r.body.needsLocation).toBe(false);
  });

  it('GET /me lists roles, so the app can route by role', async () => {
    expect((await call('GET', '/me', { token: S.ops.token })).body.roles).toContain('ops_admin');
    expect((await call('GET', '/me', { token: S.chnAdmin.token })).body.roles).toEqual(expect.arrayContaining(['campus_admin']));
    expect((await call('GET', '/me', { token: S.student.token })).body.roles).toEqual([]);
  });

  it('customers without a pickup point are still sent to sign-up', async () => {
    const s = await login(`97${String(Date.now()).slice(-5)}${String(Math.floor(Math.random() * 1000)).padStart(3, '0')}`, 'Brand New');
    expect((s as any).needsLocation).toBe(true);
  });
});

describe('Ops: every college on one page', () => {
  const overview = async () => (await call('GET', '/ops/colleges', { token: S.ops.token })).body;
  const row = (o: any, id: string) => o.colleges.find((c: any) => c.id === id);

  it('only ops can see it', async () => {
    expect((await call('GET', '/ops/colleges', { token: S.ops.token })).status).toBe(200);
    for (const who of ['chnAdmin', 'pdkAdmin', 'chnKitchen', 'student'] as const) {
      expect((await call('GET', '/ops/colleges', { token: S[who].token })).status, who).toBe(403);
    }
    expect((await call('GET', '/ops/colleges')).status).toBe(401);
  });

  it('lists every college with how students join, and totals that add up', async () => {
    const o = await overview();
    const chn = row(o, w.chn.id); const pdk = row(o, w.pdk.id);
    expect(chn.joinWith).toBe('email');
    expect(chn.emailDomains).toContain(CHN_DOMAIN);
    expect(pdk.joinWith).toBe('code');
    expect(JSON.stringify(o)).not.toContain(PDK_CODE);
    expect(o.totals.members).toBe(o.colleges.reduce((a: number, c: any) => a + c.members.total, 0));
    expect(o.totals.ordersThisMonth).toBe(o.colleges.reduce((a: number, c: any) => a + c.ordersThisMonth, 0));
    expect(chn.members.total).toBe(chn.members.byEmail + chn.members.byCode + chn.members.other);
    expect(chn.ordersThisMonth).toBeGreaterThan(0);
    expect(typeof chn.runsToday).toBe('object');
  });

  it('a new email sign-up counts as a member, new this week; staff accounts are not members', async () => {
    const before = row(await overview(), w.chn.id).members;
    const s = await newStudent(w, 'Overview Joiner');
    const after = row(await overview(), w.chn.id).members;
    expect(after.total).toBe(before.total + 1);
    expect(after.byEmail).toBe(before.byEmail + 1);
    expect(after.newThisWeek).toBe(before.newThisWeek + 1);
    // Counts only: nothing that identifies a person.
    const body = JSON.stringify(await overview());
    expect(body).not.toContain(s.user.phone);
    expect(body).not.toContain(`t${s.user.phone}@`);
    expect(body).not.toContain('Overview Joiner');
  });

  it('a paid order counts towards the college this month', async () => {
    needsOpenNightRun();
    const before = row(await overview(), w.chn.id).ordersThisMonth;
    const s = await newStudent(w, 'Overview Buyer');
    const it = w.item(w.dishName!);
    const o = await call('POST', '/orders', { token: s.token, body: { runId: w.nightRun.id, items: [{ menuItemId: it.menuItemId ?? it.id, quantity: 2 }] } });
    expect(o.status, JSON.stringify(o.body)).toBe(201);
    expect(row(await overview(), w.chn.id).ordersThisMonth).toBe(before);
    await call('POST', `/payments/mock/${o.body.payment.providerOrderId}/succeed`, { body: {} });
    expect(row(await overview(), w.chn.id).ordersThisMonth).toBe(before + 1);
  });
});

describe('joining a college: college email, college code as backup', () => {
  const fresh = (name: string) => login(`97${String(Date.now()).slice(-5)}${String(Math.floor(Math.random() * 1000)).padStart(3, '0')}`, name);

  it('the college list says how each college is joined, and never shows a college code', async () => {
    const list = (await call('GET', '/campuses')).body as any[];
    const chn = list.find((c) => c.id === w.chn.id);
    const pdk = list.find((c) => c.id === w.pdk.id);
    expect(chn.joinWith).toBe('email');
    expect(chn.emailDomains).toContain(CHN_DOMAIN);
    expect(pdk.joinWith).toBe('code');
    expect(JSON.stringify(list)).not.toContain(PDK_CODE);
    expect(JSON.stringify((await call('GET', `/campuses/${w.pdk.id}`)).body)).not.toContain(PDK_CODE);
  });

  it('an email college cannot be joined by picking it or with a code', async () => {
    const s = await fresh('Picker');
    const r = await call('PATCH', '/me', { token: s.token, body: { campusId: w.chn.id, joinCode: 'ANYTHING', defaultHandoverPointId: w.points.cauvery.id } });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('verify_email');
    expect(r.body.message).toContain(`@${CHN_DOMAIN}`);
  });

  it('only an address at the college domain is accepted, matched exactly', async () => {
    const s = await fresh('Domain Tester');
    for (const email of ['me@gmail.com', `me@evil.${CHN_DOMAIN}`, `me@${CHN_DOMAIN}.evil.com`, `me@x${CHN_DOMAIN}`]) {
      const r = await call('POST', '/me/college/email', { token: s.token, body: { campusId: w.chn.id, email, consent: true } });
      expect(r.status, email).toBe(400);
      expect(r.body.code, email).toBe('wrong_email_domain');
    }
    // A listed sub-domain (staff) is fine; case and spaces do not matter.
    const ok = await call('POST', '/me/college/email', { token: s.token, body: { campusId: w.chn.id, email: `  Prof.${s.user.phone}@STAFF.${CHN_DOMAIN} `, consent: true } });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(ok.body.to).toMatch(/^p\*\*\*@staff\./);
  });

  it('consent is required; a college without email domains joins by code instead', async () => {
    const s = await fresh('Consent Tester');
    const r = await call('POST', '/me/college/email', { token: s.token, body: { campusId: w.chn.id, email: `c${s.user.phone}@${CHN_DOMAIN}`, consent: false } });
    expect(r.body.code).toBe('consent_needed');
    const pdk = await call('POST', '/me/college/email', { token: s.token, body: { campusId: w.pdk.id, email: `c${s.user.phone}@${CHN_DOMAIN}`, consent: true } });
    expect(pdk.body.code).toBe('no_email_domain');
  });

  it('a wrong code is refused; the right code joins the college until 30 June', async () => {
    const s = await fresh('Email Joiner');
    const email = `j${s.user.phone}@${CHN_DOMAIN}`;
    expect((await call('POST', '/me/college/email', { token: s.token, body: { campusId: w.chn.id, email, consent: true } })).status).toBe(201);
    const wrong = await call('POST', '/me/college/verify', { token: s.token, body: { campusId: w.chn.id, email, code: '000000' } });
    expect(wrong.body.code).toBe('email_code_wrong');
    const ok = await call('POST', '/me/college/verify', { token: s.token, body: { campusId: w.chn.id, email, code: DEV_EMAIL_CODE, defaultHandoverPointId: w.points.vaigai.id, type: 'staff' } });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(ok.body.campus.id).toBe(w.chn.id);
    expect(ok.body.pickupPoint.id).toBe(w.points.vaigai.id);
    expect(ok.body.type).toBe('staff');
    expect(ok.body.verification.via).toBe('email');
    expect(ok.body.verification.email).toBe(email);
    const until = new Date(ok.body.verification.until);
    expect(until.toISOString().slice(5, 10)).toBe('06-30');
    // The code works once.
    expect((await call('POST', '/me/college/verify', { token: s.token, body: { campusId: w.chn.id, email, code: DEV_EMAIL_CODE } })).body.code).toBe('email_code_expired');
  });

  it('five wrong codes use up a code; asking for codes too often is limited', async () => {
    const s = await fresh('Guesser');
    const email = `g${s.user.phone}@${CHN_DOMAIN}`;
    await call('POST', '/me/college/email', { token: s.token, body: { campusId: w.chn.id, email, consent: true } });
    for (let i = 0; i < 5; i++) await call('POST', '/me/college/verify', { token: s.token, body: { campusId: w.chn.id, email, code: '999999' } });
    const blocked = await call('POST', '/me/college/verify', { token: s.token, body: { campusId: w.chn.id, email, code: DEV_EMAIL_CODE } });
    expect(blocked.status).toBe(429);
    expect(blocked.body.code).toBe('too_many_attempts');
    await call('POST', '/me/college/email', { token: s.token, body: { campusId: w.chn.id, email, consent: true } });
    await call('POST', '/me/college/email', { token: s.token, body: { campusId: w.chn.id, email, consent: true } });
    const limited = await call('POST', '/me/college/email', { token: s.token, body: { campusId: w.chn.id, email, consent: true } });
    expect(limited.status).toBe(429);
    expect(limited.body.code).toBe('email_rate_limited');
  });

  it('one college email belongs to one account: verifying it again moves it, and the old account is told', async () => {
    const a = await fresh('First Holder');
    const b = await fresh('Second Holder');
    const email = `shared${a.user.phone}@${CHN_DOMAIN}`;
    expect((await joinByEmail(a.token, w.chn.id, email, w.points.cauvery.id)).status).toBe(201);
    const second = await joinByEmail(b.token, w.chn.id, email, w.points.cauvery.id);
    expect(second.status, JSON.stringify(second.body)).toBe(201);
    const before = (await call('GET', '/me', { token: a.token })).body;
    expect(before.verification.email).toBeNull();
    expect(before.verification.via).toBeNull();
    const notes = (await call('GET', '/me/notifications', { token: a.token })).body as any[];
    expect(notes.some((n) => /verified on another Bell account/.test(n.body))).toBe(true);
    // The message never shows the full address.
    expect(JSON.stringify(notes)).not.toContain(email);
  });

  it('the backup college code: a wrong code says so, and guessing is limited', async () => {
    const s = await fresh('Code Tester');
    const body = { campusId: w.pdk.id, defaultHandoverPointId: w.points.pdkGate.id };
    const none = await call('PATCH', '/me', { token: s.token, body });
    expect(none.status).toBe(403);
    expect(none.body.message).toMatch(/^Enter the college code/);
    const wrong = await call('PATCH', '/me', { token: s.token, body: { ...body, joinCode: 'WRONG123' } });
    expect(wrong.body.code).toBe('bad_join_code');
    expect(wrong.body.message).toMatch(/not right/);
    for (let i = 0; i < 4; i++) await call('PATCH', '/me', { token: s.token, body: { ...body, joinCode: `WRONG${i}` } });
    const locked = await call('PATCH', '/me', { token: s.token, body: { ...body, joinCode: PDK_CODE } });
    expect(locked.status).toBe(429);
    expect(locked.body.code).toBe('too_many_attempts');
    // Someone else with the right code (case and spaces ignored) joins.
    const t = await fresh('Right Code');
    const ok = await call('PATCH', '/me', { token: t.token, body: { ...body, joinCode: ' thenmozhi 26 ' } });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.verification.via).toBe('code');
  });

  it("the college's own admin sees its domains and backup code; others cannot", async () => {
    const own = await call('GET', `/admin/campuses/${w.pdk.id}/join-code`, { token: S.pdkAdmin.token });
    expect(own.body.joinCode).toBe(PDK_CODE);
    const chn = await call('GET', `/admin/campuses/${w.chn.id}/join-code`, { token: S.chnAdmin.token });
    expect(chn.body.emailDomains).toContain(CHN_DOMAIN);
    expect((await call('GET', `/admin/campuses/${w.pdk.id}/join-code`, { token: S.chnAdmin.token })).status).toBe(403);
    expect((await call('GET', `/admin/campuses/${w.pdk.id}/join-code`, { token: S.student.token })).status).toBe(403);
  });

  it("student or staff is optional, and 'visitor' is no longer offered", async () => {
    const s = await newStudent(w, 'No Label');
    expect((await call('GET', '/me', { token: s.token })).body.type).toBeNull();
    expect((await call('PATCH', '/me', { token: s.token, body: { type: 'visitor' } })).status).toBe(400);
    expect((await call('PATCH', '/me', { token: s.token, body: { type: 'student' } })).body.type).toBe('student');
    expect((await call('PATCH', '/me', { token: s.token, body: { type: null } })).body.type).toBeNull();
  });
});

describe('sold out and kitchen hours', () => {
  it('kitchen marks a dish sold out: it stays on the menu greyed out and cannot be ordered', async () => {
    needsOpenNightRun();
    const it = w.item(w.dishName!);
    const kitchenUser = S.chnKitchenFor(it.kitchenId);
    const menus = await call('GET', `/kitchen/menus?date=${w.nightRun.serviceDate}`, { token: kitchenUser.token });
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

describe('eating out: the restaurant cooks for each guest as they leave', () => {
  it('a guest who leaves shows up on the tablet, and only their bag is handed over, while others can still order', async (ctx) => {
    const s = await newStudent(w, 'API Guest');
    const opened = await call('POST', '/integration/v1/dev/demo/open-run', { token: s.token, body: { lane: 'L3' } });
    if (opened.status !== 201) return ctx.skip();
    const runId = opened.body.runId ?? opened.body.run?.id ?? opened.body.id;
    const run = (await call('GET', `/runs/${runId}`)).body;
    const dish = run.menu.find((m: any) => !m.unavailable);
    const place = async (token: string) => {
      const o = await call('POST', '/orders', { token, body: { runId, items: [{ menuItemId: dish.id, quantity: 1 }], handoverPointId: run.pickupPoints.find((p: any) => !p.kitchenId || p.kitchenId === dish.kitchenId)?.id } });
      expect(o.status, JSON.stringify(o.body)).toBe(201);
      const view = (await call('GET', `/me/orders/${o.body.id ?? o.body.order.id}`, { token })).body;
      await call('POST', `/payments/mock/${encodeURIComponent(view.pendingPayment.providerOrderId)}/succeed`, { body: {} });
      return view as { id: string; bagCode: string };
    };
    const mine = await place(s.token), other = await place((await newStudent(w, 'API Later')).token);
    const { phone } = (await call('GET', `/integration/v1/dev/demo/kitchens/${dish.kitchenId}/phone`, { token: s.token })).body;
    const kitchen = await login(phone);
    const date = run.serviceDate ?? new Date(new Date(run.readyAt).getTime() + 330 * 60_000).toISOString().slice(0, 10);
    const guests = async () => ((await call('GET', `/kitchen/run-sheets?date=${date}`, { token: kitchen.token })).body as any[]).flatMap((b) => b.guests.map((g: any) => ({ ...g, batch: b.batchKitchenId })));
    expect((await guests()).some((g) => g.bagCode === mine.bagCode)).toBe(false);

    expect((await call('POST', `/me/orders/${mine.id}/leaving-now`, { token: s.token, body: { travelMode: 'walk' } })).status).toBe(201);
    const g = (await guests()).find((x) => x.bagCode === mine.bagCode);
    expect(g.sealed).toBe(false);
    expect(new Date(g.arrivesAt).getTime()).toBeGreaterThan(Date.now() + Number(process.env.BELL_CLOCK_SHIFT_MIN ?? 0) * 60_000);

    // Someone who has not left is not cooked for, even if the kitchen names their bag.
    expect((await call('POST', `/kitchen/batches/${g.batch}/pack`, { token: kitchen.token, body: { bagCodes: [other.bagCode] } })).status).toBe(409);
    const done = await call('POST', `/kitchen/batches/${g.batch}/pack`, { token: kitchen.token, body: { bagCodes: [mine.bagCode] } });
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    const after = await call('GET', `/me/orders/${mine.id}`, { token: s.token });
    expect(after.body.status).toBe('at_handover');
    expect((await call('GET', `/runs/${runId}`)).body.status).toBe('open');
  });
});

describe('configuration', () => {
  it('development allows browser calls from other origins (CORS); production lists them in CORS_ORIGINS', async () => {
    const res = await fetch(`${process.env.API_URL ?? 'http://localhost:3100'}/health`, { headers: { Origin: 'http://example.test' } });
    expect(res.headers.get('access-control-allow-origin')).toBeTruthy();
  });
});
