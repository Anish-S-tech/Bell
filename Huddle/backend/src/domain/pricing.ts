/**
 * Pricing engine (SS-7, Section 12). Fees depend only on basket, lane and host status,
 * never on who the person is (SYS-080), and are fixed at checkout.
 */
export interface FeeRule {
  lane: 'L1' | 'L2' | 'L3';
  percentBp: number;
  minFeePaise: number;
  maxFeePaise: number;
  hostFreeMinMembers: number;
  smallItemPricePaise: number;
  smallItemMinBasketPaise: number;
  onDemandFeePaise: number;
}

/** Defaults from the architecture: L2 8% (4-15), L1 5% (1-5), L3 no fee. */
export const DEFAULT_RULES: Record<FeeRule['lane'], FeeRule> = {
  // The small-item rule applies to riding lanes; L1 is a walk-up shelf, so it is off.
  L1: { lane: 'L1', percentBp: 500, minFeePaise: 100, maxFeePaise: 500, hostFreeMinMembers: 5, smallItemPricePaise: 0, smallItemMinBasketPaise: 0, onDemandFeePaise: 2600 },
  L2: { lane: 'L2', percentBp: 800, minFeePaise: 400, maxFeePaise: 1500, hostFreeMinMembers: 5, smallItemPricePaise: 4000, smallItemMinBasketPaise: 4000, onDemandFeePaise: 2600 },
  L3: { lane: 'L3', percentBp: 0, minFeePaise: 0, maxFeePaise: 0, hostFreeMinMembers: 5, smallItemPricePaise: 0, smallItemMinBasketPaise: 0, onDemandFeePaise: 2600 },
};

export interface FeeQuote {
  feePaise: number;
  atCap: boolean;
  hostPerkApplied: boolean;
  note: string | null;
}

/**
 * @param feeBasePaise food from the main kitchen only (Instamart add-ons carry no fee)
 * @param hostPerk true when this is the host and the link already has enough paid members
 */
export function quoteFee(rule: FeeRule, feeBasePaise: number, hostPerk: boolean): FeeQuote {
  if (hostPerk) return { feePaise: 0, atCap: false, hostPerkApplied: true, note: 'Host perk: no fee on your own order.' };
  if (rule.percentBp === 0) return { feePaise: 0, atCap: false, hostPerkApplied: false, note: null };
  // Whole rupees: nobody should have to read ₹5.52 on a bill.
  const raw = Math.round((feeBasePaise * rule.percentBp) / 1_000_000) * 100;
  const fee = Math.min(rule.maxFeePaise, Math.max(rule.minFeePaise, raw));
  const atCap = raw >= rule.maxFeePaise;
  return {
    feePaise: fee,
    atCap,
    hostPerkApplied: false,
    note: atCap ? 'Your fee has hit the cap: extra items carry no extra fee.' : null,
  };
}

/** Items under ₹40 ride runs only in a basket (or group) of ₹40 or more. */
export function smallItemViolation(rule: FeeRule, itemPrices: number[], basketPaise: number, inGroup: boolean): boolean {
  if (inGroup || rule.smallItemPricePaise === 0) return false;
  return itemPrices.some((p) => p < rule.smallItemPricePaise) && basketPaise < rule.smallItemMinBasketPaise;
}
