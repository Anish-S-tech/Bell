/** T-10: pricing engine (design SS-7, section 12). */
import { describe, expect, it } from 'vitest';
import { DEFAULT_RULES, quoteFee, smallItemViolation } from '../../src/domain/pricing';

const L1 = DEFAULT_RULES.L1;
const L2 = DEFAULT_RULES.L2;
const L3 = DEFAULT_RULES.L3;

describe('quoteFee', () => {
  it('L2 charges 8% of the basket', () => {
    expect(quoteFee(L2, 13_000, false)).toMatchObject({ feePaise: 1_000, atCap: false, hostPerkApplied: false, note: null });
  });

  it('L2 never charges less than the ₹4 minimum', () => {
    expect(quoteFee(L2, 2_000, false).feePaise).toBe(400); // 8% would be ₹1.60
    expect(quoteFee(L2, 5_000, false).feePaise).toBe(400); // exactly ₹4
    expect(quoteFee(L2, 5_100, false).feePaise).toBe(400);
  });

  it('L2 caps the fee at ₹15 and says so', () => {
    const below = quoteFee(L2, 17_500, false); // 8% = ₹14.00
    expect(below).toMatchObject({ feePaise: 1_400, atCap: false });
    const at = quoteFee(L2, 18_750, false); // 8% = ₹15.00
    expect(at).toMatchObject({ feePaise: 1_500, atCap: true });
    expect(at.note).toMatch(/cap/);
    const above = quoteFee(L2, 100_000, false);
    expect(above).toMatchObject({ feePaise: 1_500, atCap: true });
  });

  it('L1 charges 5% between ₹1 and ₹5', () => {
    expect(quoteFee(L1, 1_000, false).feePaise).toBe(100); // 5% = ₹0.50, raised to ₹1
    expect(quoteFee(L1, 6_000, false).feePaise).toBe(300);
    expect(quoteFee(L1, 50_000, false).feePaise).toBe(500);
  });

  it('L3 (outside pickup) has no fee', () => {
    expect(quoteFee(L3, 50_000, false)).toMatchObject({ feePaise: 0, atCap: false, hostPerkApplied: false });
  });

  it('host perk makes the host fee zero on every lane', () => {
    for (const rule of [L1, L2, L3]) {
      expect(quoteFee(rule, 30_000, true)).toMatchObject({ feePaise: 0, hostPerkApplied: true });
    }
  });

  it('rounds to whole rupees', () => {
    const q = quoteFee(L2, 12_345, false); // 8% = ₹9.88
    expect(Number.isInteger(q.feePaise / 100)).toBe(true);
    expect(q.feePaise).toBe(1_000);
  });

  it('fee for an empty basket is the minimum, not zero or negative', () => {
    expect(quoteFee(L2, 0, false).feePaise).toBe(400);
  });
});

describe('smallItemViolation (items under ₹40 need a ₹40 basket or a group)', () => {
  it('flags a single ₹39.99 item alone', () => {
    expect(smallItemViolation(L2, [3_999], 3_999, false)).toBe(true);
  });
  it('allows the same item in a basket of exactly ₹40', () => {
    expect(smallItemViolation(L2, [3_999, 1], 4_000, false)).toBe(false);
  });
  it('an item at exactly ₹40 is not a small item', () => {
    expect(smallItemViolation(L2, [4_000], 4_000, false)).toBe(false);
  });
  it('allows small items in a group order', () => {
    expect(smallItemViolation(L2, [1_000], 1_000, true)).toBe(false);
  });
  it('is switched off for the L1 walk-up shelf and L3', () => {
    expect(smallItemViolation(L1, [1_000], 1_000, false)).toBe(false);
    expect(smallItemViolation(L3, [1_000], 1_000, false)).toBe(false);
  });
});
