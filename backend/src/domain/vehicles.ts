/** SYS-032: bikes carry up to 8 orders; 19 or more from one kitchen go by auto. */
export const BIKE_CAPACITY = 8;
export const AUTO_THRESHOLD = 19;
export const AUTO_CAPACITY = 40;

export function planVehicles(orderCount: number): { vehicleType: 'bike' | 'auto'; orderCount: number }[] {
  if (orderCount <= 0) return [];
  const plan: { vehicleType: 'bike' | 'auto'; orderCount: number }[] = [];
  if (orderCount >= AUTO_THRESHOLD) {
    let left = orderCount;
    while (left > 0) { const n = Math.min(AUTO_CAPACITY, left); plan.push({ vehicleType: 'auto', orderCount: n }); left -= n; }
    return plan;
  }
  let left = orderCount;
  while (left > 0) { const n = Math.min(BIKE_CAPACITY, left); plan.push({ vehicleType: 'bike', orderCount: n }); left -= n; }
  return plan;
}
