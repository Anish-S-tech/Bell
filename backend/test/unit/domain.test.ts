/** T-11: time, codes, vehicles, forecast and trigger rules. */
import { afterEach, describe, expect, it } from 'vitest';
import { addDays, addMin, istAt, istClock, istDate, istHour, isoWeekday, rupees } from '../../src/domain/time';
import { bagCode, digits, hashSecret, randomCode, secretMatches, shareCode } from '../../src/domain/codes';
import { BIKE_CAPACITY, FOOD_AGE_READY_MIN, foodAgeMinutes, planVehicles, rideTemperatureOk } from '../../src/domain/vehicles';
import { forecastOrders } from '../../src/domain/forecast';
import { academicYearEnd, emailDomainAllowed, maskEmail, normaliseEmail } from '../../src/domain/college';
import { buildRunMessage, pickRule, validateMessage, type TriggerInput } from '../../src/domain/triggers';

describe('time (IST, UTC+05:30)', () => {
  it('istAt converts a local IST time to the right instant', () => {
    expect(istAt('2026-12-12', '22:15').toISOString()).toBe('2026-12-12T16:45:00.000Z');
    expect(istAt('2026-12-12', '00:00').toISOString()).toBe('2026-12-11T18:30:00.000Z');
  });
  it('istAt with a day offset handles the midnight exam run', () => {
    expect(istAt('2026-12-12', '00:15', 1).toISOString()).toBe('2026-12-12T18:45:00.000Z');
  });
  it('istDate rolls over at IST midnight, not UTC midnight', () => {
    expect(istDate(new Date('2026-12-12T18:29:59Z'))).toBe('2026-12-12');
    expect(istDate(new Date('2026-12-12T18:30:00Z'))).toBe('2026-12-13');
  });
  it('istClock prints 12-hour IST times', () => {
    expect(istClock(istAt('2026-12-12', '00:15'))).toBe('12:15 AM');
    expect(istClock(istAt('2026-12-12', '12:45'))).toBe('12:45 PM');
    expect(istClock(istAt('2026-12-12', '22:05'))).toBe('10:05 PM');
  });
  it('addDays crosses month and year ends', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2027-03-01', -1)).toBe('2027-02-28');
  });
  it('istHour reads the hour in IST', () => {
    expect(istHour(istAt('2026-12-12', '22:15'))).toBe(22);
    expect(istHour(istAt('2026-12-12', '00:15'))).toBe(0);
    expect(istHour(new Date('2026-12-12T18:29:00Z'))).toBe(23);
  });
  it('isoWeekday is 1=Mon..7=Sun', () => {
    expect(isoWeekday('2026-12-14')).toBe(1);
    expect(isoWeekday('2026-12-13')).toBe(7);
  });
  it('addMin and rupees', () => {
    expect(addMin(new Date('2026-01-01T00:00:00Z'), -75).toISOString()).toBe('2025-12-31T22:45:00.000Z');
    expect(rupees(13_000)).toBe('₹130');
    expect(rupees(1_496)).toBe('₹14.96');
  });
});

describe('codes', () => {
  const ALPHABET = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]+$/;
  it('bag codes look like K7Q-2M4 with no look-alike characters (0, O, 1, I, L)', () => {
    for (let i = 0; i < 500; i++) {
      const c = bagCode();
      expect(c).toMatch(/^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{3}-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{3}$/);
    }
  });
  it('share codes are 8 characters and random codes use the safe alphabet', () => {
    expect(shareCode()).toMatch(/^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/);
    expect(randomCode(40)).toMatch(ALPHABET);
  });
  it('digits gives the requested number of digits, leading zeros allowed', () => {
    for (let i = 0; i < 200; i++) expect(digits(6)).toMatch(/^\d{6}$/);
  });
  it('bag codes rarely collide in a run-sized sample', () => {
    const seen = new Set(Array.from({ length: 5_000 }, () => bagCode()));
    expect(seen.size).toBeGreaterThan(4_990);
  });

  const saved = process.env.JWT_SECRET;
  afterEach(() => { process.env.JWT_SECRET = saved; });
  it('hashed secrets match only the right value', () => {
    process.env.JWT_SECRET = 'test-pepper-aaaaaaaaaaaaaaaaaaaaaaaa';
    const h = hashSecret('123456');
    expect(h).not.toContain('123456');
    expect(secretMatches('123456', h)).toBe(true);
    expect(secretMatches('123457', h)).toBe(false);
    expect(secretMatches('', h)).toBe(false);
  });
  it('changing JWT_SECRET invalidates stored codes (pepper)', () => {
    process.env.JWT_SECRET = 'pepper-one-aaaaaaaaaaaaaaaaaaaaaaaaa';
    const h = hashSecret('654321');
    process.env.JWT_SECRET = 'pepper-two-aaaaaaaaaaaaaaaaaaaaaaaaa';
    expect(secretMatches('654321', h)).toBe(false);
  });
  it('a malformed stored hash does not throw', () => {
    expect(secretMatches('123456', 'not-hex')).toBe(false);
  });
});

describe('planVehicles (lean: Swiggy bikes only, 8 bags each)', () => {
  it('no orders, no jobs', () => {
    expect(planVehicles(0)).toEqual([]);
    expect(planVehicles(-3)).toEqual([]);
  });
  it('8 orders fit one bike; 9 need two, split evenly', () => {
    expect(planVehicles(BIKE_CAPACITY)).toEqual([{ vehicleType: 'bike', orderCount: 8 }]);
    expect(planVehicles(9)).toEqual([{ vehicleType: 'bike', orderCount: 5 }, { vehicleType: 'bike', orderCount: 4 }]);
  });
  it('never an auto, never more than 8 in a bag', () => {
    for (let n = 1; n <= 120; n++) {
      const plan = planVehicles(n);
      expect(plan.every((v) => v.vehicleType === 'bike' && v.orderCount <= BIKE_CAPACITY && v.orderCount > 0)).toBe(true);
      expect(plan.length).toBe(Math.ceil(n / BIKE_CAPACITY));
      expect(plan.reduce((s, v) => s + v.orderCount, 0)).toBe(n);
    }
  });
});

describe('food age and ride temperature (no probes, no cold boxes)', () => {
  it('counts whole minutes from packing', () => {
    expect(foodAgeMinutes(new Date('2026-12-12T16:20:00Z'), new Date('2026-12-12T17:05:00Z'))).toBe(FOOD_AGE_READY_MIN);
  });
  it('night runs carry hot and ambient restaurant food; Instamart anything but frozen', () => {
    expect(rideTemperatureOk('L2', 'hot', 'restaurant')).toBe(true);
    expect(rideTemperatureOk('L2', 'ambient', 'restaurant')).toBe(true);
    expect(rideTemperatureOk('L2', 'cold', 'restaurant')).toBe(false);
    expect(rideTemperatureOk('L2', 'frozen', 'restaurant')).toBe(false);
    expect(rideTemperatureOk('L2', 'cold', 'instamart')).toBe(true);
    expect(rideTemperatureOk('L2', 'frozen', 'instamart')).toBe(false);
    expect(rideTemperatureOk('L1', 'frozen', 'canteen')).toBe(true);
  });
});

describe('forecastOrders', () => {
  const base = { base: 100, isoWeekday: 1, dayOfMonth: 15, menuFactor: 1, examWeek: false };
  it('a plain Monday mid-month returns the base', () => {
    expect(forecastOrders(base)).toBe(100);
  });
  it('applies month-end, start-of-month, exam and menu factors', () => {
    expect(forecastOrders({ ...base, dayOfMonth: 25 })).toBe(85);
    expect(forecastOrders({ ...base, dayOfMonth: 5 })).toBe(110);
    expect(forecastOrders({ ...base, examWeek: true })).toBe(130);
    expect(forecastOrders({ ...base, menuFactor: 1.2 })).toBe(120);
  });
  it('weather defaults to 1.0 (not built yet)', () => {
    expect(forecastOrders({ ...base, weatherFactor: undefined })).toBe(100);
  });
});

describe('trigger messages (SYS-070: never name the mess)', () => {
  const input = (o: Partial<TriggerInput> = {}): TriggerInput => ({
    runName: 'Night run', lane: 'L2',
    readyAt: istAt('2026-12-14', '22:15'), windowEndAt: istAt('2026-12-14', '22:25'), lockAt: istAt('2026-12-14', '21:00'),
    menuFactor: 1, examWeek: false, dayOfMonth: 14, isoWeekday: 1,
    items: [{ name: 'Egg Bhurji', pricePaise: 6_000, category: 'meal' }, { name: 'Kulfi', pricePaise: 4_000, category: 'dessert' }],
    ...o,
  });
  it('picks rules in priority order', () => {
    expect(pickRule(input({ lane: 'L3' }))).toBe('weekend_outing');
    expect(pickRule(input({ menuFactor: 1.3 }))).toBe('replacement_meals');
    expect(pickRule(input({ menuFactor: 0.8 }))).toBe('desserts_and_drinks');
    expect(pickRule(input({ dayOfMonth: 27 }))).toBe('month_end_bowls');
    expect(pickRule(input({ pointCount: 12, topDish: 'Kulfi' }))).toBe('pickup_point_activity');
    expect(pickRule(input())).toBe('default');
  });
  it('[BUG-01] exam-week runs at 10:15 PM and 12:15 AM IST use the exam message', () => {
    // 10:15 PM IST is 16:45 UTC: judging "late" by the UTC hour missed it.
    expect(pickRule(input({ examWeek: true }))).toBe('exam_late_run');
    expect(pickRule(input({ examWeek: true, readyAt: istAt('2026-12-15', '00:15') }))).toBe('exam_late_run');
  });
  it('[BUG-01] daytime runs in exam week keep their normal message', () => {
    expect(pickRule(input({ examWeek: true, readyAt: istAt('2026-12-14', '12:45') }))).toBe('default');
    expect(pickRule(input({ examWeek: true, readyAt: istAt('2026-12-14', '17:59') }))).toBe('default');
  });
  it('builds messages with IST times and prices', () => {
    const m = buildRunMessage(input());
    expect(m.body).toContain('Order by 9:00 PM');
    // One time to remember, not a window.
    expect(m.body).toContain('at 10:15 PM');
    expect(m.body).not.toContain('–');
    expect(m.body).toContain('Egg Bhurji ₹60');
  });
  it('every rule produces a message that passes the wording check', () => {
    const variants = [input(), input({ lane: 'L3' }), input({ menuFactor: 1.3 }), input({ menuFactor: 0.8 }), input({ dayOfMonth: 27 }), input({ pointCount: 12, topDish: 'Kulfi' })];
    for (const v of variants) expect(validateMessage(buildRunMessage(v).body, ['Sambar rice'])).toEqual({ ok: true });
  });
  it('rejects messages that name the mess, its dishes or call food cheap', () => {
    expect(validateMessage('Skip the mess tonight', []).ok).toBe(false);
    expect(validateMessage('Better than sambar rice', ['Sambar rice']).ok).toBe(false);
    expect(validateMessage('Cheap eats tonight', []).ok).toBe(false);
    expect(validateMessage('Kulfi ₹40 on the night run', ['Sambar rice']).ok).toBe(true);
  });
});

describe('opening hours (kitchens and gates)', () => {
  it('normal hours: open from opening time up to (not including) closing time, in IST', async () => {
    const { openAt } = await import('../../src/domain/time');
    expect(openAt('07:30', '17:00', istAt('2026-12-14', '07:30'))).toBe(true);
    expect(openAt('07:30', '17:00', istAt('2026-12-14', '16:59'))).toBe(true);
    expect(openAt('07:30', '17:00', istAt('2026-12-14', '17:00'))).toBe(false);
    expect(openAt('07:30:00', '17:00:00', istAt('2026-12-14', '07:29'))).toBe(false);
  });
  it('hours past midnight, and no hours at all', async () => {
    const { openAt } = await import('../../src/domain/time');
    expect(openAt('18:00', '02:00', istAt('2026-12-14', '23:30'))).toBe(true);
    expect(openAt('18:00', '02:00', istAt('2026-12-15', '01:59'))).toBe(true);
    expect(openAt('18:00', '02:00', istAt('2026-12-15', '02:00'))).toBe(false);
    expect(openAt(null, null, istAt('2026-12-14', '03:00'))).toBe(true);
    expect(openAt('00:00', '00:00', istAt('2026-12-14', '03:00'))).toBe(true);
  });
});

describe('why a dish cannot be ordered', () => {
  it('sold out first, then kitchen closed when the run packs (ready minus 25 minutes); Instamart never closes', async () => {
    const { CatalogService } = await import('../../src/services/catalog.service');
    const c = new CatalogService(null as any, null as any);
    const run = { packBy: istAt('2026-12-14', '21:50') } as any;
    expect(c.unavailableReason({ soldOut: true, opensAt: null, closesAt: null, kitchenType: 'restaurant' }, run)).toBe('sold_out');
    expect(c.unavailableReason({ soldOut: false, opensAt: '07:30:00', closesAt: '17:00:00', kitchenType: 'canteen' }, run)).toBe('kitchen_closed');
    expect(c.unavailableReason({ soldOut: false, opensAt: '07:30:00', closesAt: '17:00:00', kitchenType: 'instamart' }, run)).toBeNull();
    expect(c.unavailableReason({ soldOut: false, opensAt: null, closesAt: null, kitchenType: 'restaurant' }, run)).toBeNull();
  });
});

describe('college email (who belongs to a college)', () => {
  it('normalises addresses and rejects things that are not one address', () => {
    expect(normaliseEmail('  Ram.K@SECE.ac.in ')).toBe('ram.k@sece.ac.in');
    for (const bad of ['ram', 'ram@', '@sece.ac.in', 'ram@sece', 'a b@sece.ac.in', 'ram@sece.ac.in,x@y.com']) expect(normaliseEmail(bad), bad).toBeNull();
  });
  it('matches the domain exactly; sub-domains only when listed', () => {
    const d = ['sece.ac.in', 'staff.sece.ac.in'];
    expect(emailDomainAllowed('ram@sece.ac.in', d)).toBe(true);
    expect(emailDomainAllowed('prof@staff.sece.ac.in', d)).toBe(true);
    expect(emailDomainAllowed('x@alumni.sece.ac.in', d)).toBe(false);
    expect(emailDomainAllowed('x@sece.ac.in.evil.com', d)).toBe(false);
    expect(emailDomainAllowed('x@notsece.ac.in', d)).toBe(false);
    expect(emailDomainAllowed('x@sece.ac.in', [])).toBe(false);
  });
  it('verification lasts until the next 30 June, 23:59 IST', () => {
    expect(academicYearEnd(istAt('2026-12-15', '10:00')).toISOString()).toBe(istAt('2027-06-30', '23:59').toISOString());
    expect(academicYearEnd(istAt('2027-03-01', '10:00')).toISOString()).toBe(istAt('2027-06-30', '23:59').toISOString());
    expect(academicYearEnd(istAt('2027-06-30', '23:58')).toISOString()).toBe(istAt('2027-06-30', '23:59').toISOString());
    expect(academicYearEnd(istAt('2027-07-01', '00:00')).toISOString()).toBe(istAt('2028-06-30', '23:59').toISOString());
  });
  it('masks the address in messages', () => {
    expect(maskEmail('ramesh@sece.ac.in')).toBe('r***@sece.ac.in');
  });
});
