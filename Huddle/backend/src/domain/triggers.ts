/**
 * SS-3 trigger engine (rules first). Signals are internal; the message never names the
 * mess, its dishes or its quality (SYS-070) and shows prices only, no budget labels.
 */
import { ALONGSIDE_AT, REPLACE_AT } from './plate';
import { istClock, istHour, rupees } from './time';

export interface TriggerInput {
  runName: string;
  lane: 'L1' | 'L2' | 'L3';
  readyAt: Date;
  windowEndAt: Date;
  lockAt: Date;
  menuFactor: number;
  examWeek: boolean;
  dayOfMonth: number;
  isoWeekday: number;
  /** Run menu items, cheapest first. */
  items: { name: string; pricePaise: number; category: string; mrpPaise?: number | null }[];
  /** Orders already placed at the reader's pickup point for this run (counts only). */
  pointCount?: number;
  topDish?: string | null;
}

export type TriggerRule = 'meal_and_drink' | 'replacement_meals' | 'desserts_and_drinks' | 'exam_late_run' | 'month_end_bowls' | 'pickup_point_activity' | 'weekend_outing' | 'default';

/** Biryani and something cold, from two counters in one order: the pair a hostel run is for. Null when the run lacks either. */
function pair(i: TriggerInput) {
  if (i.lane !== 'L2') return null;
  const meals = i.items.filter((x) => x.category === 'meal' && /biryani/i.test(x.name)), meal = meals.find((x) => /chicken/i.test(x.name)) ?? meals[0];
  const drink = i.items.filter((x) => x.category === 'drink').sort((a, b) => b.pricePaise - a.pricePaise)[0];
  return meal && drink ? [meal, drink] : null;
}

export function pickRule(i: TriggerInput): TriggerRule {
  if (i.lane === 'L3') return 'weekend_outing';
  // "Late" in IST: from 6 PM through the small hours (the 12:15 AM exam run counts).
  const h = istHour(i.readyAt);
  // A dinner students like is still eaten in exam week; the 12:15 AM run is about studying, not dinner.
  const covered = i.menuFactor <= ALONGSIDE_AT;
  if (!covered && pair(i)) return 'meal_and_drink';
  if (i.examWeek && (h < 5 || (h >= 18 && !covered))) return 'exam_late_run';
  if (i.menuFactor >= REPLACE_AT) return 'replacement_meals';
  if (covered) return 'desserts_and_drinks';
  if (i.dayOfMonth >= 25) return 'month_end_bowls';
  if ((i.pointCount ?? 0) >= 10 && i.topDish) return 'pickup_point_activity';
  return 'default';
}

export function buildRunMessage(i: TriggerInput): { rule: TriggerRule; body: string } {
  const rule = pickRule(i);
  const lockBy = istClock(i.lockAt);
  // Said the way a person would: what, where, when. Never the run's internal name.
  const ready = istClock(i.readyAt), where = i.lane === 'L1' ? 'at the canteen' : 'at your hostel';
  const meals = i.items.filter((x) => x.category === 'meal');
  // One sweet and one drink read better than two sweets; the drink is the one that saves most on its printed price.
  const saves = (x: { pricePaise: number; mrpPaise?: number | null }) => (x.mrpPaise ?? x.pricePaise) - x.pricePaise;
  const sweet = i.items.find((x) => x.category === 'dessert'), drink = i.items.filter((x) => x.category === 'drink').sort((a, b) => saves(b) - saves(a))[0];
  const sweets = [sweet, drink].filter((x) => !!x);
  // Lead with dinner, not the cheapest packet of chips; canteen runs have no meals, so snacks lead there.
  const lead = meals.length ? meals : i.items;
  const fmt = (x: { name: string; pricePaise: number }) => `${x.name} ${rupees(x.pricePaise)}`;
  let body: string;
  switch (rule) {
    case 'meal_and_drink':
      body = `${pair(i)!.map(fmt).join(' + ')} in one order, ${where} by ${ready}. Order by ${lockBy}.`;
      break;
    case 'replacement_meals':
      body = `Dinner ${where}, ${ready}: ${meals.slice(0, 2).map(fmt).join(', ') || fmt(i.items[0])}. Order by ${lockBy}.`;
      break;
    case 'desserts_and_drinks':
      body = `${sweets.slice(0, 2).map(fmt).join(' and ') || fmt(i.items[0])}, ${where} by ${ready}. Order by ${lockBy}.`;
      break;
    case 'exam_late_run':
      body = `Up late? ${lead.slice(0, 2).map(fmt).join(', ')}, ${where} at ${ready}. Order by ${lockBy}.`;
      break;
    case 'month_end_bowls':
      body = `Bowls from ${rupees(Math.min(...i.items.map((x) => x.pricePaise)))}, ${where} at ${ready}. Order by ${lockBy}.`;
      break;
    case 'pickup_point_activity':
      body = `${i.pointCount} at your pickup point ordered; top pick: ${i.topDish}. Order by ${lockBy}.`;
      break;
    case 'weekend_outing':
      body = `Going out? Pre-order ${i.items[0] ? fmt(i.items[0]) : 'your meal'}, walk in, eat.`;
      break;
    default:
      body = `${lead.slice(0, 3).map(fmt).join(', ')}, ${where} at ${ready}. Order by ${lockBy}.`;
  }
  return { rule, body };
}

const BANNED = [/\bmess\b/i, /\bhostel food\b/i, /\b(bad|awful|terrible|worst|disgusting|boring)\b/i, /\bbudget\b/i, /\bcheap\b/i];

/** Rejects a message that names the mess, its dishes or its quality. */
export function validateMessage(body: string, messDishes: string[]): { ok: boolean; reason?: string } {
  for (const re of BANNED) if (re.test(body)) return { ok: false, reason: `contains banned wording (${re.source})` };
  const lower = body.toLowerCase();
  for (const dish of messDishes) {
    const d = dish.trim().toLowerCase();
    if (d.length >= 4 && lower.includes(d)) return { ok: false, reason: `names a mess dish (${dish})` };
  }
  return { ok: true };
}
