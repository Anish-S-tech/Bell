/**
 * Matches dish names between Bell and Swiggy without any AI: lower-case words, a few spelling
 * variants folded together, and word overlap. "Chicken 65 (half)" matches "Chicken 65 (Half)";
 * "Paneer butter masala bowl" matches "Paneer Butter Masala Bowl"; "Gulab jamun (2)" matches
 * "Gulab Jamun (2 Pcs)". Pure functions, unit-tested.
 */

const FOLD: Record<string, string> = {
  biriyani: 'biryani', briyani: 'biryani', dosai: 'dosa', dose: 'dosa', parota: 'parotta', paratha: 'parotta', porotta: 'parotta',
  kothu: 'kothu', kotthu: 'kothu', chapathi: 'chapati', chappati: 'chapati', panner: 'paneer', chiken: 'chicken', chkn: 'chicken',
  lassi: 'lassi', lasi: 'lassi', coffe: 'coffee', kaapi: 'coffee', kapi: 'coffee', kulfee: 'kulfi', milkshake: 'shake',
};
/** Words that say nothing about which dish it is. */
const NOISE = new Set(['the', 'a', 'and', 'with', 'of', 'special', 'spl', 'combo', 'pcs', 'pc', 'piece', 'pieces', 'plate', 'full', 'regular', 'new', 'stand', 'in']);

export function dishWords(name: string): string[] {
  return name.toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => FOLD[w] ?? w)
    .filter((w) => !NOISE.has(w));
}

/** 0..1: how sure we are these name the same dish. */
export function dishSimilarity(a: string, b: string): number {
  const A = new Set(dishWords(a));
  const B = new Set(dishWords(b));
  if (!A.size || !B.size) return 0;
  let common = 0;
  for (const w of A) if (B.has(w)) common++;
  // Numbers (65, 2, 500) must agree when both names have them.
  const numsA = [...A].filter((w) => /^\d+$/.test(w));
  const numsB = [...B].filter((w) => /^\d+$/.test(w));
  if (numsA.length && numsB.length && !numsA.some((n) => B.has(n))) return 0;
  // Dice coefficient: fair to both short and long names.
  return (2 * common) / (A.size + B.size);
}

export const SAME_DISH = 0.75;

/** The best candidate for `name`, or null when nothing is close enough. */
export function bestDish<T extends { name: string }>(name: string, candidates: T[], min = SAME_DISH): (T & { score: number }) | null {
  let best: (T & { score: number }) | null = null;
  for (const c of candidates) {
    const score = dishSimilarity(name, c.name);
    if (score >= min && (!best || score > best.score)) best = { ...c, score };
  }
  return best;
}
