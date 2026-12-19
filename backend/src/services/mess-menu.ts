/**
 * Mess menu helpers shared by the MCP tools and the "read a menu photo" feature.
 *
 * The menu factor tells the forecast and the trigger engine how a mess meal moves Bell orders
 * (1.0 = a normal day, 1.3 = 30% more orders, 0.8 = fewer). Ops used to guess it. Here it is
 * learnt from Bell's own history: on past days with the same dishes, how many orders came in
 * during that meal's runs compared with an average day.
 */
import { and, eq, gte, inArray, lte } from 'drizzle-orm';
import { sql } from 'drizzle-orm';
import type { Db } from '../db/client';
import { messMenuDays } from '../db/schema';

export type Meal = 'breakfast' | 'lunch' | 'dinner';
export const MEALS: Meal[] = ['breakfast', 'lunch', 'dinner'];

/** Which runs a mess meal competes with, by ready time in IST. */
const MEAL_HOURS: Record<Meal, [number, number]> = { breakfast: [5, 11], lunch: [11, 16], dinner: [16, 29] };

const STOP = new Set(['with', 'and', 'curry', 'rice', 'veg', 'special', 'mess']);
export function dishTokens(dishes: string): string[] {
  return [...new Set(dishes.toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 4 && !STOP.has(w)))];
}

const clampFactor = (x: number) => Math.min(2, Math.max(0.5, Math.round(x / 0.05) * 0.05));

export async function menuFactorHint(db: Db, campusId: string, meal: Meal, dishes: string, today: string) {
  const tokens = dishTokens(dishes);
  const [h0, h1] = MEAL_HOURS[meal];
  // Orders per service date in this meal's window, last 60 days.
  const perDay = (await db.execute(sql`
    select r.service_date::text as day, count(o.id)::int as n
    from runs r left join orders o on o.run_id = r.id and o.status not in ('pending_payment','expired')
    where r.campus_id = ${campusId} and r.service_date < ${today}::date and r.service_date >= ${today}::date - 60
      and r.status <> 'cancelled'
      and (extract(hour from r.ready_at at time zone 'Asia/Kolkata') + case when (r.ready_at at time zone 'Asia/Kolkata')::date > r.service_date then 24 else 0 end) >= ${h0}
      and (extract(hour from r.ready_at at time zone 'Asia/Kolkata') + case when (r.ready_at at time zone 'Asia/Kolkata')::date > r.service_date then 24 else 0 end) < ${h1}
    group by r.service_date`)).rows as { day: string; n: number }[];
  const counts = new Map(perDay.map((d) => [d.day, d.n]));
  const avg = perDay.length ? perDay.reduce((a, d) => a + d.n, 0) / perDay.length : 0;

  const past = await db.select().from(messMenuDays)
    .where(and(eq(messMenuDays.campusId, campusId), eq(messMenuDays.meal, meal), lte(messMenuDays.menuDate, today)));
  const matches = past
    .map((row) => ({ row, shared: dishTokens(row.dishes).filter((t) => tokens.includes(t)) }))
    .filter((m) => m.shared.length && counts.has(m.row.menuDate) && avg > 0)
    .map((m) => ({ date: m.row.menuDate, dishes: m.row.dishes, shared: m.shared, orders: counts.get(m.row.menuDate)!, ratio: Math.round((counts.get(m.row.menuDate)! / avg) * 100) / 100 }))
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 8);

  if (!matches.length) {
    return { meal, dishes, suggestedFactor: 1, basis: 'no_history' as const, averageOrdersPerDay: Math.round(avg * 10) / 10, matches: [] };
  }
  const mean = matches.reduce((a, m) => a + m.ratio, 0) / matches.length;
  return { meal, dishes, suggestedFactor: clampFactor(mean), basis: 'history' as const, averageOrdersPerDay: Math.round(avg * 10) / 10, matches };
}

export interface MenuDayInput { menuDate: string; meal: string; dishes: string; menuFactor?: number }

/**
 * What saving these days would do, without saving: cleaned rows, a factor for each (given,
 * learnt from history, or the default 1.0), what they replace, and anything that looks wrong.
 */
export async function previewMessMenu(db: Db, campusId: string, days: MenuDayInput[], today: string) {
  const problems: string[] = [];
  const seen = new Set<string>();
  const dates = [...new Set(days.map((d) => d.menuDate))];
  const existing = dates.length
    ? await db.select().from(messMenuDays).where(and(eq(messMenuDays.campusId, campusId), inArray(messMenuDays.menuDate, dates)))
    : [];
  const out = [];
  for (const d of days) {
    const meal = d.meal.trim().toLowerCase() as Meal;
    const dishes = d.dishes.replace(/\s+/g, ' ').trim();
    const warnings: string[] = [];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d.menuDate) || Number.isNaN(Date.parse(d.menuDate))) { problems.push(`"${d.menuDate}" is not a date (YYYY-MM-DD)`); continue; }
    if (!MEALS.includes(meal)) { problems.push(`${d.menuDate}: meal must be breakfast, lunch or dinner, not "${d.meal}"`); continue; }
    if (dishes.length < 2) { problems.push(`${d.menuDate} ${meal}: dishes are missing`); continue; }
    const key = `${d.menuDate}|${meal}`;
    if (seen.has(key)) { problems.push(`${d.menuDate} ${meal} appears twice`); continue; }
    seen.add(key);
    if (d.menuDate < today) warnings.push('in the past: saving changes history, not the forecast');
    if (Date.parse(d.menuDate) - Date.parse(today) > 45 * 86_400_000) warnings.push('more than 45 days ahead');

    let menuFactor: number; let factorSource: 'given' | 'history' | 'default';
    if (typeof d.menuFactor === 'number') {
      if (d.menuFactor < 0.3 || d.menuFactor > 3) { problems.push(`${d.menuDate} ${meal}: factor ${d.menuFactor} is outside 0.3–3`); continue; }
      menuFactor = Math.round(d.menuFactor * 100) / 100; factorSource = 'given';
    } else {
      const hint = await menuFactorHint(db, campusId, meal, dishes, today);
      menuFactor = hint.suggestedFactor; factorSource = hint.basis === 'history' ? 'history' : 'default';
    }
    const before = existing.find((e) => e.menuDate === d.menuDate && e.meal === meal);
    out.push({
      menuDate: d.menuDate, meal, dishes, menuFactor, factorSource,
      replaces: before ? { dishes: before.dishes, menuFactor: Number(before.menuFactor) } : null,
      warnings,
    });
  }
  out.sort((a, b) => a.menuDate.localeCompare(b.menuDate) || MEALS.indexOf(a.meal) - MEALS.indexOf(b.meal));
  return { days: out, problems, canSave: !problems.length && out.length > 0 };
}

/** Saved mess menu between two dates, for the College screen. */
export async function messMenuBetween(db: Db, campusId: string, from: string, to: string) {
  const rows = await db.select().from(messMenuDays)
    .where(and(eq(messMenuDays.campusId, campusId), gte(messMenuDays.menuDate, from), lte(messMenuDays.menuDate, to)));
  return rows
    .map((r) => ({ menuDate: r.menuDate, meal: r.meal, dishes: r.dishes, menuFactor: Number(r.menuFactor) }))
    .sort((a, b) => a.menuDate.localeCompare(b.menuDate) || MEALS.indexOf(a.meal as Meal) - MEALS.indexOf(b.meal as Meal));
}
