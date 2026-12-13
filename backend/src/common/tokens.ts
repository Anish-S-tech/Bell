export const DB = Symbol('DB');
export const CLOCK = Symbol('CLOCK');
export const GATEWAY = Symbol('GATEWAY');

/** All business time comes from a Clock, so the seed can replay past days through real code. */
export interface Clock { now(): Date }
export class SystemClock implements Clock {
  now() { return new Date(Date.now() + clockShiftMs()); }
}

/**
 * Development only: BELL_CLOCK_SHIFT_MIN moves business time (runs, cut-offs, orders) by that
 * many minutes, so testers can rehearse the 7-9 PM ordering window at any hour. Seed and API
 * must use the same value. Ignored outside NODE_ENV=development/test.
 */
export function clockShiftMs(): number {
  const dev = process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test';
  const min = Number(process.env.BELL_CLOCK_SHIFT_MIN ?? 0);
  return dev && Number.isFinite(min) ? Math.round(min) * 60_000 : 0;
}
export class ManualClock implements Clock {
  constructor(private t: Date) {}
  now() { return new Date(this.t); }
  set(t: Date) { this.t = new Date(t); }
}
