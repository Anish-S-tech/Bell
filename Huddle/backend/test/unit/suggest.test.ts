import { describe, expect, it } from 'vitest';
import { isVegDish, rankDishes, readWish, runsForWhen, type Candidate } from '../../src/services/suggest';

describe('"Ask Bell" reads plain words (no AI)', () => {
  it('reads budget, taste and time', () => {
    const w = readWish('something spicy under ₹150 for tonight');
    expect(w).toMatchObject({ maxPaise: 15000, veg: null, tastes: ['spicy'], when: 'tonight', words: [] });
  });
  it('reads veg, kinds, clock times and dish words', () => {
    expect(readWish('veg dinner below 100 at 11 tonight')).toMatchObject({ maxPaise: 10000, veg: true, kinds: ['meal'], when: '23:00' });
    expect(readWish('cold coffee asap')).toMatchObject({ tastes: ['cold'], when: 'now', words: ['coffee'] });
    expect(readWish('chicken biryani')).toMatchObject({ veg: false, words: ['chicken', 'biryani'] });
    expect(readWish('non-veg rolls 10:30 pm')).toMatchObject({ veg: false, when: '22:30', words: ['rolls'] });
    expect(readWish('anything sweet for 60 rs')).toMatchObject({ maxPaise: 6000, tastes: ['sweet'] });
  });
  it('tells veg dishes from non-veg by name', () => {
    expect(isVegDish('Paneer wrap')).toBe(true);
    expect(isVegDish('Egg bhurji bowl')).toBe(false);
  });

  const c = (name: string, pricePaise: number, extra: Partial<Candidate> = {}): Candidate => ({
    menuItemId: name, name, category: 'meal', temperature: 'hot', isLight: false, pricePaise, kitchenName: 'K', runId: 'r', runName: 'Night run', readyAt: '2026-12-17T16:45:00Z', orderBy: '2026-12-17T15:30:00Z', ...extra,
  });
  const menu = [c('Chicken 65 rice bowl', 9900), c('Curd rice bowl', 5900, { temperature: 'cold', isLight: true }), c('Mutton biryani', 22000), c('Kulfi', 4000, { category: 'dessert', temperature: 'frozen' }), c('Paneer wrap', 6900)];

  it('ranks by the wish and says why', () => {
    const spicy = rankDishes(readWish('something spicy under ₹150'), menu);
    expect(spicy.map((d) => d.name)).toEqual(['Chicken 65 rice bowl']);
    expect(spicy[0].why).toEqual(['under ₹150', 'spicy (65)']);
    expect(rankDishes(readWish('something sweet'), menu).map((d) => d.name)).toEqual(['Kulfi']);
    expect(rankDishes(readWish('light veg'), menu).map((d) => d.name)).toEqual(['Curd rice bowl']);
    expect(rankDishes(readWish('veg under 100'), menu).map((d) => d.name)).toEqual(['Kulfi', 'Curd rice bowl', 'Paneer wrap']);
  });

  it('keeps runs that fit the time', () => {
    const runs = [{ readyAt: '2026-12-17T05:00:00Z' }, { readyAt: '2026-12-17T16:45:00Z' }, { readyAt: '2026-12-17T18:45:00Z' }]; // 10:30, 22:15, 00:15 IST
    expect(runsForWhen('now', runs)).toEqual([runs[0]]);
    expect(runsForWhen('tonight', runs)).toEqual([runs[1], runs[2]]);
    expect(runsForWhen('22:00', runs)).toEqual([runs[1]]);
  });
});
