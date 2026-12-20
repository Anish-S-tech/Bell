import { beforeAll, describe, expect, it } from 'vitest';
import { call, login } from './support';

/** Batches: fixed ones, extra ones when one fills, and a group's own bike (which can join the hostel's instead). */
const open = async (token: string, body: object) => (await call('POST', '/integration/v1/dev/demo/open-run', { token, body })).body;
const batchesOf = async (runId: string) => (await call('GET', `/runs/${runId}/batches`)).body as any[];
const THURSDAY = 4;

describe('batches of a night', () => {
  let s: any, runId: string;
  beforeAll(async () => { s = await login('9000010041'); runId = (await open(s.token, { lane: 'L2', weekday: THURSDAY })).runId; });

  it('gives a skipped-dinner night one more batch than an ordinary night', async () => {
    const thu = await batchesOf(runId);
    expect(thu.map((b) => b.kind)).toEqual(expect.arrayContaining(['fixed', 'menu', 'fixed']));
    expect(thu.map((b) => +new Date(b.readyAt))).toEqual([...thu.map((b) => +new Date(b.readyAt))].sort((a, b) => a - b));
    const tue = await batchesOf((await open(s.token, { lane: 'L2', weekday: 2 })).runId);
    expect(tue.some((b) => b.kind === 'menu')).toBe(false);
  });

  it('opens an extra batch only once a batch is 80% full, and only one', async () => {
    const before = await batchesOf(runId);
    const last = before[before.length - 1];
    if (last.kind === 'extra') return; // already filled by an earlier pass on this database
    const r = await call('POST', '/integration/v1/dev/demo/rush', { token: s.token, body: { runId: last.id } });
    expect(r.status).toBe(201);
    const after = await batchesOf(runId), full = after.find((b) => b.id === last.id);
    expect(full.ordered).toBeGreaterThanOrEqual(full.capacity * 0.8);
    expect(full.bikes).toBeGreaterThanOrEqual(Math.ceil(full.ordered / 8));
    const extra = after.filter((b) => b.kind === 'extra');
    expect(extra).toHaveLength(1);
    expect(+new Date(extra[0].readyAt)).toBeGreaterThan(+new Date(last.readyAt));
    expect((await call('GET', `/runs/${extra[0].id}`)).body.menu.length).toBeGreaterThan(10);
    expect((await call('POST', '/integration/v1/dev/demo/rush', { token: s.token, body: { runId: last.id } })).body.extra).toBe(0);
  });
});

describe('a group with its own bike', () => {
  const start = async (phone: string, weekday: number) => {
    const s = await login(phone), me = (await call('GET', '/me', { token: s.token })).body;
    const run = (await open(s.token, { lane: 'L2', weekday })).runId, detail = (await call('GET', `/runs/${run}`)).body;
    const dish = detail.menu.find((m: any) => m.name === 'Chicken wrap') ?? detail.menu.find((m: any) => m.kitchenType === 'restaurant' && !m.unavailable);
    const point = me.user?.defaultHandoverPointId ?? me.defaultHandoverPointId ?? me.defaultPickupPoint?.id ?? detail.pickupPoints[0].id;
    const link = await call('POST', '/share-links', { token: s.token, body: { runId: run, kitchenId: dish.kitchenId, handoverPointId: point, ownBike: true } });
    expect(link.status, JSON.stringify(link.body)).toBe(201);
    return { s, run, dish, link: link.body };
  };
  const join = (g: any, count: number, spendPaise?: number) => call('POST', '/integration/v1/dev/demo/join', { token: g.s.token, body: { runId: g.link.runId, kitchenId: g.dish.kitchenId, code: g.link.code, count, spendPaise } });
  const view = async (g: any) => (await call('GET', `/share-links/${g.link.code}`, { token: g.s.token })).body;

  it('is private, comes sooner than the hostel batch, and leaves once the money is there, however few they are', async () => {
    const g = await start('9000010042', 1);
    expect(g.link.runId).not.toBe(g.run);
    expect((await batchesOf(g.run)).some((b) => b.id === g.link.runId)).toBe(false);
    const shared = (await call('GET', `/runs/${g.run}`)).body;
    expect(+new Date(g.link.readyAt)).toBeLessThan(+new Date(shared.readyAt));
    expect((await join(g, 1)).body.joined).toHaveLength(1);
    const little = (await view(g)).ownBike;
    expect(little).toMatchObject({ needsPaise: 120_000, ready: false });
    expect(little.paidPaise).toBeGreaterThan(0);
    const early = await call('POST', `/share-links/${g.link.code}/send`, { token: g.s.token });
    expect([early.status, early.body.error?.code ?? early.body.code]).toEqual([409, 'group_small']);
    // Two more people with a party's worth of food: three bags, not eight.
    expect((await join(g, 2, 60_000)).body.joined).toHaveLength(2);
    const v = await view(g);
    expect(v.ownBike.ready).toBe(true);
    expect(v.members.every((m: any) => Object.keys(m).sort().join() === 'name,paid')).toBe(true);
    const other = await login('9000010044');
    expect((await call('POST', `/share-links/${g.link.code}/send`, { token: other.token })).status).toBe(404);
    const sent = await call('POST', `/share-links/${g.link.code}/send`, { token: g.s.token });
    expect(sent.body).toMatchObject({ bags: 3, bikes: 1 });
    // Closed to students, still on the college's list for the day.
    expect((await batchesOf(g.link.runId)).some((b) => b.id === g.link.runId)).toBe(false);
    expect(((await call('GET', `/runs/${g.link.runId}/batches?all=1`)).body as any[]).find((b) => b.id === g.link.runId)?.ordered).toBe(3);
    expect((await call('POST', `/share-links/${g.link.code}/send`, { token: g.s.token })).status).toBe(409);
  });

  it('can join the hostel batch instead, with every bag and payment kept', async () => {
    const g = await start('9000010043', 3);
    await join(g, 3);
    const before = (await batchesOf(g.run)).find((b) => b.id === g.run).ordered;
    const merged = await call('POST', `/share-links/${g.link.code}/merge`, { token: g.s.token });
    expect(merged.body.runId).toBe(g.run);
    expect((await batchesOf(g.run)).find((b) => b.id === g.run).ordered).toBe(before + 3);
    const v = await view(g);
    expect(v.ownBike).toBeNull();
    expect(v.run.id).toBe(g.run);
    expect((await call('POST', `/share-links/${g.link.code}/merge`, { token: g.s.token })).status).toBe(409);
  });
});

describe('canteen pickup time', () => {
  it('needs no pickup point: the dish is collected where it is cooked', async () => {
    const s = await login('9000010046'), { runId } = await open(s.token, { lane: 'L1' });
    const run = (await call('GET', `/runs/${runId}`)).body;
    const dishes = [...new Map(run.menu.filter((m: any) => m.kitchenType !== 'instamart' && !m.unavailable).map((m: any) => [m.kitchenId, m])).values()] as any[];
    for (const dish of dishes) {
      const q = await call('POST', '/orders/quote', { token: s.token, body: { runId, items: [{ menuItemId: dish.id, quantity: 1 }] } });
      expect(q.status, JSON.stringify(q.body)).toBe(201);
      expect(run.pickupPoints.find((p: any) => p.id === q.body.pickupPoint.id).kitchenId).toBe(dish.kitchenId);
    }
  });

  it('keeps the time the student chose', async () => {
    const s = await login('9000010045'), { runId } = await open(s.token, { lane: 'L1' });
    const run = (await call('GET', `/runs/${runId}`)).body, slot = run.slots.filter((x: any) => !x.full).at(-1);
    const dish = run.menu.find((m: any) => m.kitchenType === 'canteen' && !m.unavailable);
    const point = run.pickupPoints.find((p: any) => p.kitchenId === dish.kitchenId) ?? run.pickupPoints[0];
    const o = await call('POST', '/orders', { token: s.token, body: { runId, handoverPointId: point.id, slotAt: slot.startsAt ?? slot.at, items: [{ menuItemId: dish.id, quantity: 1 }] } });
    expect(o.status, JSON.stringify(o.body)).toBe(201);
    const full = (await call('GET', `/me/orders/${(o.body.order ?? o.body).id}`, { token: s.token })).body;
    expect(JSON.stringify(full)).toContain(new Date(slot.startsAt ?? slot.at).toISOString());
  });
});
