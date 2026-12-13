/**
 * SS-3 trigger engine (rules first). Signals are internal; the message never names the
 * mess, its dishes or its quality (SYS-070) and shows prices only, no budget labels.
 */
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
  items: { name: string; pricePaise: number; category: string }[];
  /** Orders already placed at the reader's pickup point for this run (counts only). */
  pointCount?: number;
  topDish?: string | null;
}

export type TriggerRule = 'replacement_meals' | 'desserts_and_drinks' | 'exam_late_run' | 'month_end_bowls' | 'pickup_point_activity' | 'weekend_outing' | 'default';

export function pickRule(i: TriggerInput): TriggerRule {
  if (i.lane === 'L3') return 'weekend_outing';
  // "Late" in IST: from 6 PM through the small hours (the 12:15 AM exam run counts).
  const h = istHour(i.readyAt);
  if (i.examWeek && (h >= 18 || h < 5)) return 'exam_late_run';
  if (i.menuFactor >= 1.2) return 'replacement_meals';
  if (i.menuFactor <= 0.85) return 'desserts_and_drinks';
  if (i.dayOfMonth >= 25) return 'month_end_bowls';
  if ((i.pointCount ?? 0) >= 10 && i.topDish) return 'pickup_point_activity';
  return 'default';
}

export function buildRunMessage(i: TriggerInput): { rule: TriggerRule; body: string } {
  const rule = pickRule(i);
  const lockBy = istClock(i.lockAt);
  const window = `${istClock(i.readyAt)}–${istClock(i.windowEndAt)}`;
  const meals = i.items.filter((x) => x.category === 'meal');
  const sweets = i.items.filter((x) => x.category === 'dessert' || x.category === 'drink');
  const fmt = (x: { name: string; pricePaise: number }) => `${x.name} ${rupees(x.pricePaise)}`;
  let body: string;
  switch (rule) {
    case 'replacement_meals':
      body = `Tonight's ${i.runName} is open: ${meals.slice(0, 2).map(fmt).join(', ') || fmt(i.items[0])}. Order by ${lockBy} for ${window}.`;
      break;
    case 'desserts_and_drinks':
      body = `${sweets.slice(0, 2).map(fmt).join(' and ') || fmt(i.items[0])} on the ${i.runName}. Order by ${lockBy}.`;
      break;
    case 'exam_late_run':
      body = `${i.runName} open: ${i.items.slice(0, 2).map(fmt).join(', ')}. Order by ${lockBy}.`;
      break;
    case 'month_end_bowls':
      body = `Bowls from ${rupees(Math.min(...i.items.map((x) => x.pricePaise)))} on the ${i.runName}. Order by ${lockBy} for ${window}.`;
      break;
    case 'pickup_point_activity':
      body = `${i.pointCount} at your pickup point ordered; top pick: ${i.topDish}. Order by ${lockBy}.`;
      break;
    case 'weekend_outing':
      body = `Going out? Pre-order ${i.items[0] ? fmt(i.items[0]) : 'your meal'}, walk in, eat.`;
      break;
    default:
      body = `${i.runName} is open: ${i.items.slice(0, 3).map(fmt).join(', ')}. Order by ${lockBy} for ${window}.`;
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
