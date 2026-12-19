/**
 * The plate rule: what a night run should sell, given what the college is already serving.
 *
 *   - Students skip tonight's dinner (factor 1.2 or more): lead with meals that replace it.
 *   - Students like tonight's dinner (0.85 or less): sell no meals at all, only what goes with it.
 *   - Any night: never the dish the college is serving, and never what its vending machine sells.
 *
 * Internal only. It decides what is on the menu; nothing a student reads ever names the mess (SYS-070).
 */
export type PlateMode = 'replace' | 'alongside' | 'usual';
export type HiddenWhy = 'same_dish' | 'dinner_is_covered' | 'vending_machine';
export interface PlateItem { id: string; name: string; category: string }
export interface Plate { mode: PlateMode; show: string[]; hidden: { id: string; name: string; why: HiddenWhy }[] }

export const ALONGSIDE_AT = 0.85, REPLACE_AT = 1.2;
export const plateMode = (menuFactor: number): PlateMode => (menuFactor >= REPLACE_AT ? 'replace' : menuFactor <= ALONGSIDE_AT ? 'alongside' : 'usual');

/** Words that do not make two dishes the same dish: chicken biryani is not chicken 65. */
const COMMON = new Set(['rice', 'plain', 'chicken', 'mutton', 'paneer', 'with', 'side', 'masala', 'curry', 'bowl', 'half', 'special', 'butter', 'milk', 'fried', 'chutney']);
const words = (s: string) => s.toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 4 && !COMMON.has(w));
export const sameDish = (name: string, served: string[]) => { const w = words(name); return served.some((d) => words(d).some((x) => w.includes(x))); };

/** A side, a sweet or a drink goes with a good dinner. Meals and packet noodles do not. */
const GOES_WITH = new Set(['snack', 'dessert', 'drink']);

export function plateFor(input: { menuFactor: number; served: string[]; vending: string[]; items: PlateItem[] }): Plate {
  const mode = plateMode(input.menuFactor);
  const sold = new Set(input.vending.map((v) => v.trim().toLowerCase()));
  const hidden: Plate['hidden'] = [];
  const show = input.items.filter((i) => {
    const why: HiddenWhy | null = sold.has(i.name.toLowerCase()) ? 'vending_machine'
      : sameDish(i.name, input.served) ? 'same_dish'
        : mode === 'alongside' && !GOES_WITH.has(i.category) ? 'dinner_is_covered' : null;
    if (why) hidden.push({ id: i.id, name: i.name, why });
    return !why;
  });
  // A kitchen that only cooks meals still runs: a thin menu is worse than a repeated one.
  if (show.length < 2) return { mode, show: input.items.map((i) => i.id), hidden: [] };
  return { mode, show: show.map((i) => i.id), hidden };
}
