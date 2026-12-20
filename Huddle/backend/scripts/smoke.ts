/**
 * End-to-end smoke test against a running, seeded API (npm start).
 * Walks a new user from signup to a paid order, a group link, the kitchen, rider and desk
 * steps of tonight's runs, and the college's reports. Exits non-zero on the first failure.
 *
 *   npm run smoke            (API_URL defaults to http://localhost:3000)
 */
const API = process.env.API_URL ?? 'http://localhost:3000';
let passed = 0;

async function call(method: string, path: string, opts: { token?: string; body?: unknown; expect?: number } = {}) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}) },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : null;
  const expect = opts.expect ?? (method === 'POST' ? 201 : 200);
  if (res.status !== expect) throw new Error(`${method} ${path} -> ${res.status} (expected ${expect}): ${text.slice(0, 400)}`);
  return json;
}

function check(label: string, cond: unknown, detail?: unknown) {
  if (!cond) throw new Error(`FAILED: ${label} ${detail ? JSON.stringify(detail).slice(0, 300) : ''}`);
  passed++;
  console.log(`  ✓ ${label}`);
}

async function login(phone: string, name?: string) {
  await call('POST', '/auth/otp/request', { body: { phone } });
  return call('POST', '/auth/otp/verify', { body: { phone, code: '123456', name } });
}

const rupees = (p: number) => `₹${p / 100}`;

async function main() {
  const unique = String(Date.now()).slice(-4);
  console.log('\n1. Signup and location');
  const a = await login(`98765${unique}1`.slice(0, 10), 'Smoke Tester');
  check('new user gets a token and is asked for a location', a.token && a.isNew && a.needsLocation);
  await call('POST', '/auth/otp/verify', { body: { phone: `98765${unique}1`.slice(0, 10), code: '000000' }, expect: 400 });
  check('wrong or reused OTP is refused', true);

  const campuses = await call('GET', '/campuses');
  const kit = campuses.find((c: any) => c.code === 'KIT-CHN');
  const profile = await call('GET', `/campuses/${kit.id}`);
  check('campus profile lists lanes and pickup points', profile.lanes.length === 3 && profile.pickupPoints.length >= 5);
  const cauvery = profile.pickupPoints.find((p: any) => p.name === 'Cauvery Hostel desk');
  // Kaveri joins by college email (seeded domain kaveri.test; the dev email code is 123456).
  await call('PATCH', '/me', { token: a.token, body: { campusId: kit.id, defaultHandoverPointId: cauvery.id }, expect: 403 });
  check('picking a college is not enough: it asks for the college email', true);
  await call('POST', '/me/college/email', { token: a.token, body: { campusId: kit.id, email: `smoke${unique}@gmail.com`, consent: true }, expect: 400 });
  check('an email outside the college domain is refused', true);
  const sent = await call('POST', '/me/college/email', { token: a.token, body: { campusId: kit.id, email: `smoke${unique}@staff.kaveri.test`, consent: true } });
  const me = await call('POST', '/me/college/verify', { token: a.token, body: { campusId: kit.id, email: `smoke${unique}@staff.kaveri.test`, code: sent.devCode, defaultHandoverPointId: cauvery.id, type: 'staff' } });
  check('college email verified; college and pickup point saved (staff can order too)', me.pickupPoint?.name === 'Cauvery Hostel desk' && me.verification?.via === 'email', me);

  console.log('\n2. Browse tonight');
  const runs = await call('GET', `/campuses/${kit.id}/runs?lane=L2`);
  let night = runs.find((r: any) => r.name === 'Night run' && r.canOrder);
  check('tonight\'s night run is open with places left', night && night.placesLeft > 0, runs);
  const snap = await call('GET', `/campuses/${kit.id}/snap?lane=L2&time=22:00`);
  check('time-snap puts 22:00 on a run', !!snap.run, snap);
  let detail = await call('GET', `/runs/${night.id}`);
  if (!detail.menu.some((m: any) => m.name === 'Egg bhurji bowl')) {
    // Biryani night at the college: the run leaves full dinners out. The rest needs an ordinary night, so open Monday's.
    check('on the college\'s biryani night the run sells no full dinners', detail.menu.every((m: any) => m.category !== 'meal'), detail.menu);
    const monday = await call('POST', '/integration/v1/dev/demo/open-run', { token: a.token, body: { lane: 'L2', weekday: 1 } });
    night = { ...night, id: monday.runId };
    detail = await call('GET', `/runs/${night.id}`);
  }
  const item = (n: string) => detail.menu.find((m: any) => m.name === n);
  check('run menu has desserts and Instamart, and nothing the vending machine sells', item('Gulab jamun (2)') && item('Iced coffee') && !item('Potato chips'));
  check('night run carries hot or ambient restaurant food only (a Swiggy hot bag, no cold boxes)', detail.menu.filter((m: any) => m.kitchenType !== 'instamart').every((m: any) => ['hot', 'ambient'].includes(m.temperature)));

  console.log('\n3. Rules');
  await call('POST', '/orders/quote', { token: a.token, body: { runId: night.id, items: [{ menuItemId: item('Egg bhurji bowl').id, quantity: 1 }, { menuItemId: item('Kothu parotta').id, quantity: 1 }] }, expect: 400 });
  check('two restaurants in one order is refused (one kitchen per vehicle)', true);
  await call('POST', '/orders/quote', { token: a.token, body: { runId: night.id, items: [{ menuItemId: item('Gulab jamun (2)').id, quantity: 1 }] }, expect: 400 });
  check('a ₹30 item alone is refused (small-basket rule)', true);

  console.log('\n4. Quote, order and pay');
  const basket = { runId: night.id, items: [{ menuItemId: item('Egg bhurji bowl').id, quantity: 1 }, { menuItemId: item('Chicken 65 rice bowl').id, quantity: 1 }, { menuItemId: item('Chocolate brownie').id, quantity: 1 }] };
  const q = await call('POST', '/orders/quote', { token: a.token, body: basket });
  check(`fee is 8% of the restaurant food only, capped: ${rupees(q.foodPaise)} food -> ${rupees(q.feePaise)} fee`, q.feePaise === Math.min(1500, Math.max(400, Math.round((5900 + 9900) * 0.0008) * 100)), q);
  check(`savings vs on-demand shown: ${rupees(q.youSavePaise)}`, q.youSavePaise === 2600 - q.feePaise);
  const created = await call('POST', '/orders', { token: a.token, body: basket });
  check(`order created, awaiting UPI payment (bag ${created.order.bagCode})`, created.order.status === 'pending_payment' && created.payment.providerOrderId);
  const pay = await call('POST', `/payments/mock/${created.payment.providerOrderId}/succeed`, { body: { payerVpa: 'smoke@okaxis' } });
  check('payment captured', pay.status === 'captured');
  const again = await call('POST', `/payments/mock/${created.payment.providerOrderId}/succeed`, { body: {} });
  check('a repeated payment callback is ignored', again.status === 'already_captured');
  const o = await call('GET', `/me/orders/${created.order.id}`, { token: a.token });
  check('order is open, with receipt and two packages (hot bowl, Instamart brownie)', o.status === 'open' && o.packages.length === 2 && o.receipt.totalPaise === q.totalPaise, o);
  await call('POST', '/collect', { token: a.token, body: { bagCode: o.bagCode }, expect: 409 });
  check('collecting before the food arrives is refused', true);
  const del = await call('POST', `/me/orders/${o.id}/delegate`, { token: a.token });
  check('delegate code issued (6 digits)', /^\d{6}$/.test(del.delegateCode));

  console.log('\n5. Bell Share group link');
  const link = await call('POST', '/share-links', { token: a.token, body: { runId: night.id, kitchenId: item('Kothu parotta').kitchenId, handoverPointId: cauvery.id } });
  const b = await login(`98765${unique}2`.slice(0, 10), 'Smoke Friend');
  await call('POST', '/me/college/email', { token: b.token, body: { campusId: kit.id, email: `friend${unique}@kaveri.test`, consent: true } });
  await call('POST', '/me/college/verify', { token: b.token, body: { campusId: kit.id, email: `friend${unique}@kaveri.test`, code: '123456', defaultHandoverPointId: cauvery.id } });
  const fb = await call('POST', '/orders', { token: b.token, body: { runId: night.id, shareLinkCode: link.code, items: [{ menuItemId: item('Kothu parotta').id, quantity: 1 }] } });
  await call('POST', `/payments/mock/${fb.payment.providerOrderId}/succeed`, { body: { payerVpa: 'friend@oksbi' } });
  const view = await call('GET', `/share-links/${link.code}`, { token: b.token });
  check('link shows members and paid count, never amounts', view.members.length === 1 && view.paidMembers === 1 && !JSON.stringify(view.members).includes('Paise'), view);
  await call('POST', '/orders', { token: b.token, body: { runId: night.id, shareLinkCode: link.code, items: [{ menuItemId: item('Egg bhurji bowl').id, quantity: 1 }] }, expect: 400 });
  check('a link orders from one kitchen only', true);

  console.log('\n6. Account');
  const savings = await call('GET', '/me/savings', { token: a.token });
  check('savings page', savings.allTime.orders === 1);
  const notifs = await call('GET', '/me/notifications', { token: a.token });
  check('order confirmation in notifications', notifs.some((n: any) => n.kind === 'order_confirmed'));
  const seeded = await login('9000010001');
  const hist = await call('GET', '/me/orders', { token: seeded.token });
  check(`seeded student has order history (${hist.length} orders)`, hist.length > 0);
  const credits = await call('GET', '/me/credits', { token: seeded.token });
  check('credits endpoint', typeof credits.balancePaise === 'number');

  console.log('\n7. Permissions');
  await call('GET', `/admin/campuses/${kit.id}/schedules`, { token: a.token, expect: 403 });
  check('a customer cannot open admin', true);
  await call('GET', '/kitchen/run-sheets', { token: a.token, expect: 403 });
  check('a customer cannot open kitchen screens', true);
  await call('GET', '/me', { expect: 401 });
  check('no token, no account', true);

  console.log('\n8. Tonight\'s women\'s run: kitchen -> Swiggy partner -> desk');
  const opsLogin = await login('9000099999');
  const bowls = await login('9000110013'); // Bowl Theory packer
  const sheets = await call('GET', '/kitchen/run-sheets', { token: bowls.token });
  const womens = sheets.find((s: any) => s.run === "Women's hostel run" && s.status === 'sheet_sent');
  if (womens) {
    check(`kitchen sees run sheet: ${womens.sheet.lines.map((l: any) => `${l.quantity} × ${l.item}`).join(', ')}`, womens.sheet.orderCount > 0);
    const packed = await call('POST', `/kitchen/batches/${womens.batchKitchenId}/pack`, { token: bowls.token, body: {} });
    check(`packed ${packed.packages} packages in the kitchen's own sealed packaging (no crates)`, packed.packages > 0);
    const assignments = await call('GET', '/rider/assignments', { token: opsLogin.token });
    const va = assignments.find((x: any) => x.run === "Women's hostel run" && x.kitchen.name === 'Bowl Theory Kitchen');
    check(`Swiggy job booked: ${va.vehicleType}, ${va.orderCount} bags (8 at most)`, !!va && va.vehicleType === 'bike' && va.orderCount <= 8 && va.bagCodes.length === va.orderCount, va);
    await call('POST', `/rider/assignments/${va.assignmentId}/pickup`, { token: opsLogin.token });
    check('delivery partner picks up the sealed bags', true);
    const warden = await login('9000110009'); // Lakshmi, warden desk
    const desk = await call('GET', '/desk/batches', { token: warden.token });
    const batch = desk.find((d: any) => d.run === "Women's hostel run");
    const arrival = await call('POST', `/desk/batches/${batch.batchId}/arrival`, { token: warden.token, body: { vehicleAssignmentId: va.assignmentId } });
    check(`desk confirms the drop (food age ${arrival.foodAgeMinutes} min); "Ready" waits for T (${arrival.readySent} sent before 8:15 PM)`, arrival.packages > 0 && arrival.readySent === 0, arrival);
    const bags = await call('GET', `/desk/batches/${batch.batchId}/bags`, { token: warden.token });
    check('desk sees bag codes only, no prices or items', bags.bags.length > 0 && !JSON.stringify(bags).match(/paise|price|item/i), bags);
  } else {
    console.log('  (women\'s run is not at the packing stage right now; skipped)');
  }

  console.log('\n9. College reports and controls');
  const lead = await login('9000110001');
  const month = new Date().toISOString().slice(0, 7);
  const monthly = await call('GET', `/reports/campuses/${kit.id}/monthly?month=${month}`, { token: lead.token });
  check(`monthly page: ${monthly.delivered} delivered, ${monthly.onTime.pct}% ready in window, food age avg ${monthly.foodAge.avg_minutes} min, ${monthly.foodAge.over_limit} over 45`, monthly.delivered > 0);
  const onTime = await call('GET', `/reports/campuses/${kit.id}/kitchens/on-time`, { token: lead.token });
  check(`kitchen on-time scores: ${onTime.map((k: any) => `${k.kitchen} ${k.onTimePct}%`).join(', ')}`, onTime.length > 0);
  const dens = await call('GET', `/reports/campuses/${kit.id}/density`, { token: lead.token });
  check('density map by pickup point', dens.length > 0);
  const trace = await call('GET', `/reports/bags/${hist.find((h: any) => h.status === 'collected')?.bagCode ?? hist[0].bagCode}`, { token: lead.token });
  check(`bag trace has ${trace.events.length} Ledger scans, last: ${trace.lastScan?.type}`, trace.events.length >= 3);
  const dean = await login('9000110002');
  const off = await call('PATCH', `/admin/campuses/${kit.id}/lanes/L3`, { token: dean.token, body: { enabled: false } });
  check('dean switches the outside lane off from the next run', off.enabled === false);
  await call('PATCH', `/admin/campuses/${kit.id}/lanes/L3`, { token: dean.token, body: { enabled: true } });
  const other = campuses.find((c: any) => c.code === 'TCE-PDK');
  await call('PATCH', `/admin/campuses/${other.id}/lanes/L1`, { token: dean.token, body: { enabled: false }, expect: 403 });
  check('a dean cannot touch another college', true);
  const tick = await call('POST', '/ops/tick', { token: opsLogin.token });
  check('ops can run the scheduler on demand', typeof tick.locked === 'number');

  console.log(`\nAll ${passed} checks passed.`);
}

main().catch((e) => { console.error(`\n${e.message}`); process.exit(1); });
