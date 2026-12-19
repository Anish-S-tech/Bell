/**
 * SS-2 forecast: expected orders = base × weekday × day of month × mess-menu factor ×
 * exam flag × weather. Used only to book riders and stock, never to cook.
 */
export interface ForecastInput {
  base: number;
  isoWeekday: number;
  dayOfMonth: number;
  menuFactor: number;
  examWeek: boolean;
  weatherFactor?: number;
}

const WEEKDAY: Record<number, number> = { 1: 1.0, 2: 1.0, 3: 1.05, 4: 1.05, 5: 0.9, 6: 0.8, 7: 0.95 };

export function forecastOrders(i: ForecastInput): number {
  const dom = i.dayOfMonth >= 25 ? 0.85 : i.dayOfMonth <= 5 ? 1.1 : 1.0; // money runs low at month end
  const exam = i.examWeek ? 1.3 : 1.0;
  return Math.round(i.base * (WEEKDAY[i.isoWeekday] ?? 1) * dom * i.menuFactor * exam * (i.weatherFactor ?? 1));
}
