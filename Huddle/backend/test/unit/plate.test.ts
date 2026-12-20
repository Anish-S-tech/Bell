import { describe, expect, it } from 'vitest';
import { CAMPUSES } from '../../seed/data';
import { plateFor, plateMode, sameDish } from '../../src/domain/plate';
import { buildRunMessage, pickRule, validateMessage } from '../../src/domain/triggers';
import { istAt } from '../../src/domain/time';

const kit = CAMPUSES[0], night = kit.schedules.find((s) => s.name === 'Night run')!;
const items = night.menu.map((m) => { const [k, name] = m.split(':'); const i = kit.kitchens.find((x) => x.key === k)!.items.find((x) => x.name === name)!; return { id: m, name, category: i.category as string, pricePaise: i.price * 100, mrpPaise: i.mrp ? i.mrp * 100 : null }; });
const on = (weekday: number) => { const [, dinner, menuFactor] = kit.messWeek[weekday - 1]; return plateFor({ menuFactor, served: dinner.split(',').map((d) => d.trim()), vending: kit.vending ?? [], items }); };
const names = (ids: string[]) => ids.map((i) => i.split(':')[1]);

describe('the plate rule: sell what the college is not already serving', () => {
  it('reads the night from how the same dinner moved orders before', () => {
    expect([1.4, 1.2, 1, 0.85, 0.7].map(plateMode)).toEqual(['replace', 'replace', 'usual', 'alongside', 'alongside']);
  });
  it('biryani Sunday: no biryani and no meals, only what goes with one', () => {
    const p = on(7), show = names(p.show);
    expect(p.mode).toBe('alongside');
    expect(show).toEqual(expect.arrayContaining(['Chicken 65 (side)', 'Gulab jamun (2)', 'Iced coffee', 'Masala buttermilk']));
    expect(show.some((n) => /biryani|bowl|parotta|wrap|roll|noodle/i.test(n))).toBe(false);
  });
  it('upma Thursday: full dinners are on', () => {
    const p = on(4);
    expect(p.mode).toBe('replace');
    expect(names(p.show)).toEqual(expect.arrayContaining(['Egg bhurji bowl', 'Egg roll', 'Iced coffee']));
  });
  it('never sells what the vending machine sells, on any day', () => {
    for (let d = 1; d <= 7; d++) for (const v of kit.vending!) expect(names(on(d).show)).not.toContain(v);
    expect(on(4).hidden.filter((h) => h.why === 'vending_machine')).toHaveLength(3);
  });
  it('the same dish is a match; a shared ingredient is not', () => {
    expect(sameDish('Veg biryani', ['Chicken biryani'])).toBe(true);
    expect(sameDish('Chicken 65 (side)', ['Chicken biryani', 'raita'])).toBe(false);
  });
  it('a kitchen that only cooks meals keeps its menu', () => {
    const p = plateFor({ menuFactor: 0.7, served: ['Chicken biryani'], vending: [], items: [{ id: 'a', name: 'Parotta with salna', category: 'meal' }, { id: 'b', name: 'Egg dosa', category: 'meal' }] });
    expect(p.show).toEqual(['a', 'b']);
  });
  it('the Sunday message offers a sweet and the drink that saves most, and never says why', () => {
    const show = new Set(on(7).show), list = items.filter((i) => show.has(i.id)).sort((a, b) => a.pricePaise - b.pricePaise);
    const input = { runName: 'Night run', lane: 'L2' as const, readyAt: istAt('2026-12-20', '22:15'), windowEndAt: istAt('2026-12-20', '22:25'), lockAt: istAt('2026-12-20', '21:00'), menuFactor: 0.7, examWeek: true, dayOfMonth: 20, isoWeekday: 7, items: list };
    expect(pickRule(input)).toBe('desserts_and_drinks');
    const { body } = buildRunMessage(input);
    expect(body).toContain('Gulab jamun (2) ₹30 and Iced coffee ₹45, at your hostel by 10:15 PM. Order by 9:00 PM.');
    expect(validateMessage(body, ['Chicken biryani', 'raita'])).toEqual({ ok: true });
  });
  it('any other night leads with biryani and a cold drink in one order', () => {
    const item = (name: string, category: string, pricePaise: number) => ({ name, category, pricePaise });
    const input = { runName: 'Night run', lane: 'L2' as const, readyAt: istAt('2026-12-22', '22:15'), windowEndAt: istAt('2026-12-22', '22:25'), lockAt: istAt('2026-12-22', '21:00'), menuFactor: 0.9, examWeek: true, dayOfMonth: 22, isoWeekday: 2,
      items: [item('Masala buttermilk', 'drink', 1500), item('Egg roll', 'meal', 4900), item('Energy drink', 'drink', 8900), item('Veg biryani', 'meal', 11000), item('Chicken biryani', 'meal', 15000)] };
    expect(pickRule(input)).toBe('meal_and_drink');
    expect(buildRunMessage(input).body).toBe('Chicken biryani ₹150 + Energy drink ₹89 in one order, at your hostel by 10:15 PM. Order by 9:00 PM.');
    expect(pickRule({ ...input, items: input.items.filter((x) => x.category !== 'drink') })).toBe('exam_late_run');
  });
});
