import { describe, expect, it } from 'vitest';
import { call, login } from './support';

/** "Your favourites" and "Most ordered": counted from paid orders, never made up, never about one person. */
describe('what to suggest', () => {
  it('counts the student\'s own orders, most ordered first', async () => {
    const s = await login('9000010001'), t = (await call('GET', '/me/taste', { token: s.token })).body;
    const n = t.mine.map((x: any) => x.orders);
    expect(n.length).toBeGreaterThan(0);
    expect(n).toEqual([...n].sort((a, b) => b - a));
    const placed = (await call('GET', '/me/orders', { token: s.token })).body;
    expect(Math.max(...n)).toBeLessThanOrEqual(placed.length);
  });
  it('shows the college only dishes that at least three orders had', async () => {
    const [a, b] = await Promise.all(['9000010001', '9000010002'].map((p) => login(p)));
    const [x, y] = await Promise.all([a, b].map(async (s) => (await call('GET', '/me/taste', { token: s.token })).body));
    expect(x.popular.length).toBeGreaterThan(5);
    expect(x.popular.every((d: any) => d.orders >= 3 && !('userId' in d))).toBe(true);
    expect(x.popular.map((d: any) => d.menuItemId)).toEqual(y.popular.map((d: any) => d.menuItemId));
  });
  it('is private: no sign-in, no favourites', async () => { expect((await call('GET', '/me/taste')).status).toBe(401); });
  it('never mixes colleges', async () => {
    const [a, b] = await Promise.all(['9000010001', '9000020001'].map((p) => login(p)));
    const [x, y] = await Promise.all([a, b].map(async (s) => (await call('GET', '/me/taste', { token: s.token })).body.popular.map((d: any) => d.menuItemId)));
    expect(x.filter((id: string) => y.includes(id))).toEqual([]);
  });
});
