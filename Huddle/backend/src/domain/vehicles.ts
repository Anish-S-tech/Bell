/**
 * SYS-030/032, lean build: batches ride Swiggy's existing fleet. One kitchen per job; a
 * delivery partner's standard insulated bag carries up to 8 sealed orders, so 9+ bags from
 * one kitchen become several bike jobs with the same pickup and the same drop point. No autos.
 */
export const BIKE_CAPACITY = 8;

/**
 * What a group spends on food to get a bike to itself, instead of waiting for the hostel's batch.
 * Money, not people: three friends with a party order pay for a trip as well as eight with fried rice.
 * The same food value as a full bike of ₹150 biryanis.
 */
export const OWN_BIKE_PAISE = BIKE_CAPACITY * 15_000;
/** The most bags one group can send: two bikes' worth. */
export const OWN_BIKE_MAX_BAGS = BIKE_CAPACITY * 2;

export function planVehicles(orderCount: number): { vehicleType: 'bike'; orderCount: number }[] {
  if (orderCount <= 0) return [];
  const jobs = Math.ceil(orderCount / BIKE_CAPACITY);
  // Spread evenly so no partner gets a near-empty bag (17 -> 6, 6, 5, not 8, 8, 1).
  const base = Math.floor(orderCount / jobs);
  const extra = orderCount % jobs;
  return Array.from({ length: jobs }, (_, i) => ({ vehicleType: 'bike' as const, orderCount: base + (i < extra ? 1 : 0) }));
}

/**
 * Food safety without probes (SYS-043, lean build): the Ledger already records when a kitchen
 * packed a batch and when it reached the desk. Food must be at the desk within 45 minutes of
 * packing (else everyone in that batch is credited) and leaves the desk and the Last-Bite shelf
 * 60 minutes after packing.
 */
export const FOOD_AGE_READY_MIN = 45;
export const FOOD_AGE_MAX_MIN = 60;
export const FOOD_AGE_CREDIT_PAISE = 2000;

export function foodAgeMinutes(packedAt: Date, at: Date): number {
  return Math.round((+at - +packedAt) / 60_000);
}

/** L2 runs carry only what survives a rider's bag: hot and ambient restaurant food. */
export function rideTemperatureOk(lane: 'L1' | 'L2' | 'L3', temperature: string, kitchenType: string): boolean {
  if (lane !== 'L2') return true;
  if (kitchenType === 'instamart') return temperature !== 'frozen'; // Instamart's own bag and batch
  return temperature === 'hot' || temperature === 'ambient';
}
