export const DB = Symbol('DB');
export const CLOCK = Symbol('CLOCK');
export const GATEWAY = Symbol('GATEWAY');

/** All business time comes from a Clock, so the seed can replay past days through real code. */
export interface Clock { now(): Date }
export class SystemClock implements Clock { now() { return new Date(); } }
export class ManualClock implements Clock {
  constructor(private t: Date) {}
  now() { return new Date(this.t); }
  set(t: Date) { this.t = new Date(t); }
}
