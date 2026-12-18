import { describe, expect, it } from 'vitest';
import { bestDish, dishSimilarity, dishWords } from '../../src/swiggy/match';

describe('dish name matching (no AI)', () => {
  it('folds case, punctuation, spelling variants and filler words', () => {
    expect(dishWords('Gulab Jamun (2 Pcs)')).toEqual(['gulab', 'jamun', '2']);
    expect(dishWords('Chicken Biriyani')).toEqual(['chicken', 'biryani']);
    expect(dishWords('Madras Wraps & Rolls (stand-in)')).toEqual(['madras', 'wraps', 'rolls']);
  });

  it('matches the same dish written differently', () => {
    expect(dishSimilarity('Gulab jamun (2)', 'Gulab Jamun (2 Pcs)')).toBe(1);
    expect(dishSimilarity('Chicken 65 (half)', 'Chicken 65 (Half)')).toBe(1);
    expect(dishSimilarity('Paneer butter masala bowl', 'Paneer Butter Masala Bowl')).toBe(1);
    expect(dishSimilarity('Masala dosai', 'Masala Dosa')).toBe(1);
  });

  it('keeps different dishes apart', () => {
    expect(dishSimilarity('Chicken 65 rice bowl', 'Chicken 65 (Half)')).toBeLessThan(0.75);
    expect(dishSimilarity('Veg biryani', 'Chicken Biryani')).toBeLessThan(0.75);
    expect(dishSimilarity('Chicken 65', 'Chicken 555')).toBe(0); // numbers must agree
  });

  it('picks the closest candidate, or none', () => {
    const menu = [{ id: 'a', name: 'Chicken Biryani' }, { id: 'b', name: 'Mutton Biryani' }, { id: 'c', name: 'Veg Biryani' }];
    expect(bestDish('Chicken biryani', menu)?.id).toBe('a');
    expect(bestDish('Kothu parotta', menu)).toBeNull();
  });
});
