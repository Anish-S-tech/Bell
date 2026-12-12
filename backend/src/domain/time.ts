/** Campus clocks are Asia/Kolkata (UTC+05:30, no daylight saving). */
const IST_OFFSET_MIN = 330;

export const MIN = 60_000;

export function addMin(d: Date, minutes: number): Date {
  return new Date(d.getTime() + minutes * MIN);
}

/** 'YYYY-MM-DD' of the given instant in IST. */
export function istDate(d: Date = new Date()): string {
  return new Date(d.getTime() + IST_OFFSET_MIN * MIN).toISOString().slice(0, 10);
}

/** Instant for a local IST date and 'HH:MM[:SS]' time, plus whole days. */
export function istAt(dateStr: string, hhmm: string, dayOffset = 0): Date {
  const [h, m] = hhmm.split(':').map(Number);
  const utc = Date.parse(`${dateStr}T00:00:00Z`) + dayOffset * 86_400_000 + (h * 60 + m - IST_OFFSET_MIN) * MIN;
  return new Date(utc);
}

export function addDays(dateStr: string, days: number): string {
  return new Date(Date.parse(`${dateStr}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** ISO weekday 1=Mon..7=Sun for a date string. */
export function isoWeekday(dateStr: string): number {
  const d = new Date(`${dateStr}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

/** 'HH:MM' in IST, for messages. */
export function istClock(d: Date): string {
  const x = new Date(d.getTime() + IST_OFFSET_MIN * MIN);
  let h = x.getUTCHours();
  const m = x.getUTCMinutes().toString().padStart(2, '0');
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${h}:${m} ${ampm}`;
}

export function rupees(paise: number): string {
  const r = paise / 100;
  return `₹${Number.isInteger(r) ? r : r.toFixed(2)}`;
}
