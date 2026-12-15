import type * as T from './types';

/**
 * API base URL. Empty means same origin: in development Vite proxies API paths to :3000,
 * and in production the backend serves this app. Set VITE_API_URL to call another host.
 */
const BASE = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') ?? '';
const TOKEN_KEY = 'bell.token';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public body?: unknown) {
    super(message);
  }
}

let token: string | null = readToken();
const listeners = new Set<() => void>();

function readToken(): string | null {
  try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
}
export function getToken() { return token; }
export function setToken(t: string | null) {
  token = t;
  try { if (t) localStorage.setItem(TOKEN_KEY, t); else localStorage.removeItem(TOKEN_KEY); } catch { /* storage blocked */ }
  listeners.forEach((l) => l());
}
/** Called when the server rejects the session, so the app can return to login. */
export function onTokenChange(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; }

async function request<R>(method: string, path: string, body?: unknown): Promise<R> {
  let res: Response;
  try {
    res = await fetch(BASE + path, {
      method,
      headers: { Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'network', 'We could not reach Bell. Check your connection and try again.');
  }
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  if (!res.ok) {
    let msg = json?.message ?? `Request failed (${res.status})`;
    if (Array.isArray(msg)) msg = msg.join('; ');
    if (res.status === 401 && token && !path.startsWith('/auth')) setToken(null);
    throw new ApiError(res.status, json?.code ?? `http_${res.status}`, String(msg), json);
  }
  return json as R;
}
const get = <R>(p: string) => request<R>('GET', p);
const post = <R>(p: string, b?: unknown) => request<R>('POST', p, b);
const patch = <R>(p: string, b?: unknown) => request<R>('PATCH', p, b);
const q = (o: Record<string, string | undefined>) => {
  const s = new URLSearchParams(Object.entries(o).filter(([, v]) => v) as [string, string][]).toString();
  return s ? `?${s}` : '';
};
const enc = encodeURIComponent;

export const api = {
  health: () => get<{ ok: boolean }>('/health'),
  requestOtp: (phone: string) => post<T.OtpRequest>('/auth/otp/request', { phone }),
  verifyOtp: (phone: string, code: string, name?: string) => post<T.LoginResult>('/auth/otp/verify', { phone, code, ...(name ? { name } : {}) }),

  campuses: () => get<T.CampusListItem[]>('/campuses'),
  campus: (id: string) => get<T.Campus>(`/campuses/${id}`),
  runs: (campusId: string, o: { lane?: T.Lane; date?: string } = {}) => get<T.RunSummary[]>(`/campuses/${campusId}/runs${q(o)}`),
  snap: (campusId: string, lane: T.Lane, time: string) => get<T.SnapResult>(`/campuses/${campusId}/snap${q({ lane, time })}`),
  run: (id: string) => get<T.RunDetail>(`/runs/${id}`),
  activity: (runId: string, pointId: string) => get<T.Activity>(`/runs/${runId}/activity${q({ pickupPointId: pointId })}`),
  lastBite: (pointId: string) => get<T.LastBiteListing[]>(`/pickup-points/${pointId}/last-bite`),

  me: () => get<T.Me>('/me'),
  updateMe: (b: Partial<{ name: string; type: 'student' | 'staff' | null; campusId: string; joinCode: string; defaultHandoverPointId: string }>) => patch<T.Me>('/me', b),
  sendCollegeEmail: (b: { campusId: string; email: string; consent: boolean }) => post<T.EmailCodeSent>('/me/college/email', b),
  verifyCollegeEmail: (b: { campusId: string; email: string; code: string; defaultHandoverPointId?: string; name?: string; type?: 'student' | 'staff' | null }) => post<T.Me>('/me/college/verify', b),
  credits: () => get<T.Credits>('/me/credits'),
  savings: () => get<T.Savings>('/me/savings'),
  notifications: () => get<T.Notification[]>('/me/notifications'),

  quote: (b: T.OrderInput) => post<T.Quote>('/orders/quote', b),
  createOrder: (b: T.OrderInput) => post<T.CreatedOrder>('/orders', b),
  orders: () => get<T.OrderListItem[]>('/me/orders'),
  order: (id: string) => get<T.OrderView>(`/me/orders/${id}`),
  delegate: (id: string) => post<T.DelegateCode>(`/me/orders/${id}/delegate`),
  cancelOrder: (id: string) => post<T.CancelResult>(`/me/orders/${id}/cancel`),
  leavingNow: (id: string, travelMode: 'walk' | 'bike') => post<{ expectedArrivalAt: string; readyWithinMinutesOfArrival: number }>(`/me/orders/${id}/leaving-now`, { travelMode }),
  waitlist: (runId: string) => post<{ waiting: number; vehicleAddedAt: number }>(`/runs/${runId}/waitlist`),
  createShareLink: (b: { runId: string; kitchenId: string; handoverPointId: string }) => post<T.ShareLinkCreated>('/share-links', b),
  shareLink: (code: string) => get<T.ShareLinkView>(`/share-links/${enc(code)}`),
  collect: (bagCode: string, delegateCode?: string) => post<T.CollectResult>('/collect', { bagCode, ...(delegateCode ? { delegateCode } : {}) }),
  buyLastBite: (id: string) => post<{ payment: T.GatewayPayment; pricePaise: number }>(`/last-bite/${id}/buy`),

  mockPay: (providerOrderId: string, payerVpa?: string) => post<{ status: string }>(`/payments/mock/${enc(providerOrderId)}/succeed`, payerVpa ? { payerVpa } : {}),
  mockFail: (providerOrderId: string) => post<{ status: string }>(`/payments/mock/${enc(providerOrderId)}/fail`),

  // Partner
  runSheets: (date: string) => get<T.RunSheet[]>(`/kitchen/run-sheets${q({ date })}`),
  kitchenMenus: (date: string) => get<T.KitchenMenuRow[]>(`/kitchen/menus${q({ date })}`),
  setSoldOut: (runId: string, itemId: string, soldOut: boolean) => patch<{ soldOut: boolean }>(`/kitchen/runs/${runId}/items/${itemId}`, { soldOut }),
  pack: (id: string, b: { hotContainerCodes?: string[]; coldContainerCodes?: string[] }) => post<T.PackResult>(`/kitchen/batches/${id}/pack`, b),
  riderAssignments: (date: string) => get<T.RiderAssignment[]>(`/rider/assignments${q({ date })}`),
  pickup: (id: string) => post<{ departedAt: string; packages?: number; alreadyDeparted?: boolean }>(`/rider/assignments/${id}/pickup`),
  leaveDesk: (id: string) => post<{ leftDeskAt: string; minutesAtDesk: number }>(`/rider/assignments/${id}/leave-desk`),
  deskBatches: (date: string) => get<T.DeskBatch[]>(`/desk/batches${q({ date })}`),
  deskBags: (batchId: string) => get<T.DeskBags>(`/desk/batches/${batchId}/bags`),
  arrival: (batchId: string, b: { vehicleAssignmentId: string; probes: { containerCode: string; temperatureC: number }[] }) =>
    post<T.ArrivalResult>(`/desk/batches/${batchId}/arrival`, b),

  setLane: (campusId: string, lane: T.Lane, enabled: boolean) => patch<{ lane: T.Lane; enabled: boolean }>(`/admin/campuses/${campusId}/lanes/${lane}`, { enabled }),
  schedules: (campusId: string) => get<T.Schedule[]>(`/admin/campuses/${campusId}/schedules`),
  updateSchedule: (campusId: string, id: string, b: Partial<{ capacity: number; active: boolean }>) => patch<unknown>(`/admin/campuses/${campusId}/schedules/${id}`, b),
  adminRuns: (campusId: string, date: string) => get<T.AdminRunSummary[]>(`/admin/campuses/${campusId}/runs${q({ date })}`),
  cancelRun: (runId: string, reason: string) => post<{ cancelled: boolean; refundedOrders: number }>(`/admin/runs/${runId}/cancel`, { reason }),
  monthly: (campusId: string, month: string) => get<T.MonthlyReport>(`/reports/campuses/${campusId}/monthly${q({ month })}`),
  onTime: (campusId: string) => get<T.KitchenOnTime[]>(`/reports/campuses/${campusId}/kitchens/on-time`),
  density: (campusId: string) => get<T.DensityRow[]>(`/reports/campuses/${campusId}/density`),
  waste: (campusId: string, date: string) => get<T.WasteRow[]>(`/reports/campuses/${campusId}/waste${q({ date })}`),
  payouts: (campusId: string, month: string) => get<T.PayoutRow[]>(`/reports/campuses/${campusId}/attendant-payouts${q({ month })}`),
  traceBag: (code: string) => get<T.BagTrace>(`/reports/bags/${enc(code)}`),
  tick: () => post<T.TickResult>('/ops/tick'),
  opsColleges: () => get<T.OpsOverview>('/ops/colleges'),
  joinCode: (campusId: string) => get<{ campusId: string; joinCode: string | null; emailDomains: string[] }>(`/admin/campuses/${campusId}/join-code`),
  rotateJoinCode: (campusId: string) => post<{ campusId: string; joinCode: string }>(`/admin/campuses/${campusId}/join-code/rotate`),
};

/** Friendly copy for the API's stable error codes. */
const FRIENDLY: Record<string, string> = {
  network: 'We could not reach Bell. Check your connection and try again.',
  run_full: 'This run just filled up. Try the next one, or join the waitlist.',
  run_closed: 'Orders for this run have closed.',
  run_locked: 'This run is locked and can no longer change.',
  lane_off: 'Your college has paused this service for now.',
  one_kitchen: 'One order takes food from one kitchen (plus Instamart add-ons).',
  small_basket: 'Add a little more: small items ride only in a bigger basket or a group.',
  after_curfew: 'This run reaches your hostel after curfew. Pick an earlier run.',
  no_freezer: 'Your pickup point has no freezer for frozen items.',
  not_ready: 'Your bag has not reached the pickup point yet.',
  already_collected: 'This bag has already been collected.',
  incomplete: 'Part of this order has not reached the pickup point yet.',
  link_closed: 'This group link is closed.',
  otp_rate_limited: 'Too many codes requested. Try again in 10 minutes.',
  otp_expired: 'That code has expired. Request a new one.',
  instamart_lane: 'Instamart add-ons ride night runs only.',
  kitchen_too_far: 'That kitchen is too far for this run.',
  campus_locked: 'Your college is set. Ask your college to move your account.',
  sold_out: 'A dish in your cart just sold out. Remove it to continue.',
  kitchen_closed: 'That kitchen is closed when this run is cooked. Pick another run or kitchen.',
  past_cutoff: 'The kitchen has started cooking, so this order can no longer be cancelled.',
  not_cancellable: 'This order can no longer be cancelled.',
  not_your_bag: "This is someone else's bag. Ask its owner for their delegate code.",
};
export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return FRIENDLY[e.code] ?? e.message;
  return e instanceof Error ? e.message : 'Something went wrong';
}
