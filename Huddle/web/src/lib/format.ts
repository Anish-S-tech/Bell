const TZ = 'Asia/Kolkata';

export const rupees = (paise: number | null | undefined) => {
  const v = (paise ?? 0) / 100;
  return '₹' + v.toLocaleString('en-IN', { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 });
};

export const time = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleTimeString('en-IN', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }).replace(/\s?([ap])\.?m\.?/i, (_, x) => ` ${x.toUpperCase()}M`) : '—';

export const dateTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString('en-IN', { timeZone: TZ, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '—';

export const dayLabel = (iso: string) => {
  const d = istDate(new Date(iso));
  const today = istDate(new Date());
  const tomorrow = istDate(new Date(Date.now() + 86_400_000));
  if (d === today) return 'Today';
  if (d === tomorrow) return 'Tomorrow';
  return new Date(iso).toLocaleDateString('en-IN', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short' });
};

/** YYYY-MM-DD in campus time. */
export const istDate = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(d);

export function minutesUntil(iso: string, now = Date.now()) {
  return Math.round((new Date(iso).getTime() - now) / 60_000);
}
export function countdown(iso: string, now = Date.now()) {
  const m = minutesUntil(iso, now);
  if (m <= 0) return 'closed';
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : `${h}h ${m % 60}m`;
}

export const titleCase = (s: string) => s.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
export const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';

export const LANE_LABEL: Record<string, string> = { L1: 'Canteen pickup', L2: 'Hostel desk', L3: 'Outing pickup' };
export const LANE_SHORT: Record<string, string> = { L1: 'Canteen', L2: 'Hostel desk', L3: 'Outing' };
