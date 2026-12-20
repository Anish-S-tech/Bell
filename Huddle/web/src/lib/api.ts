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

/** Bell's MCP server, to add as a connector in Claude or another AI assistant (sign-in is by phone OTP). */
export const mcpUrl = () => `${BASE || window.location.origin}/mcp`;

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

  platformConfig: () => get<T.PlatformConfig>('/integration/v1/config'),
  /** Development only: what Swiggy's backend does for a signed-in Swiggy user (host preview, demos). */
  devSwiggySession: (phone: string) => post<T.LoginResult>('/integration/v1/dev/session', { phone }),
  mockPay: (providerOrderId: string, payerVpa?: string) => post<{ status: string }>(`/payments/mock/${enc(providerOrderId)}/succeed`, payerVpa ? { payerVpa } : {}),
  mockFail: (providerOrderId: string) => post<{ status: string }>(`/payments/mock/${enc(providerOrderId)}/fail`),

  // Partner
  runSheets: (date: string) => get<T.RunSheet[]>(`/kitchen/run-sheets${q({ date })}`),
  kitchenMenus: (date: string) => get<T.KitchenMenuRow[]>(`/kitchen/menus${q({ date })}`),
  setSoldOut: (runId: string, itemId: string, soldOut: boolean) => patch<{ soldOut: boolean }>(`/kitchen/runs/${runId}/items/${itemId}`, { soldOut }),
  pack: (id: string, b: { bagCodes?: string[] } = {}) => post<T.PackResult>(`/kitchen/batches/${id}/pack`, b),
  riderAssignments: (date: string) => get<T.RiderAssignment[]>(`/rider/assignments${q({ date })}`),
  pickup: (id: string) => post<{ departedAt: string; packages?: number; alreadyDeparted?: boolean }>(`/rider/assignments/${id}/pickup`),
  /** Development stand-in for Swiggy's delivery app: bags left at the desk, with photo proof. */
  delivered: (id: string, photoUrl?: string) => post<T.ArrivalResult>(`/rider/assignments/${id}/delivered`, photoUrl ? { photoUrl } : {}),
  leaveDesk: (id: string) => post<{ leftDeskAt: string; minutesAtDesk: number }>(`/rider/assignments/${id}/leave-desk`),
  deskBatches: (date: string) => get<T.DeskBatch[]>(`/desk/batches${q({ date })}`),
  deskBags: (batchId: string) => get<T.DeskBags>(`/desk/batches/${batchId}/bags`),
  arrival: (batchId: string, b: { vehicleAssignmentId: string; photoUrl?: string }) =>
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
  // The student's own Swiggy account (Bell is an MCP client of Swiggy; nothing is stored)
  swiggy: () => get<T.SwiggyStatus>('/me/swiggy'),
  swiggyLink: (returnTo: string) => post<{ authorizeUrl: string }>('/me/swiggy/link', { returnTo }),
  swiggyUnlink: () => request<{ linked: false }>('DELETE', '/me/swiggy'),
  swiggyAddresses: () => get<T.SwiggyAddresses>('/me/swiggy/addresses'),
  swiggyNearby: (addressId: string, query: string) => get<{ restaurants: T.SwiggyRestaurant[]; query: string }>(`/me/swiggy/restaurants${q({ addressId, q: query })}`),
  swiggyMenu: (restaurantId: string, addressId: string) => get<T.SwiggyMenu>(`/me/swiggy/restaurants/${enc(restaurantId)}/menu${q({ addressId })}`),
  swiggyFillCart: (b: { addressId: string; restaurantId: string; restaurantName?: string; items: { menuItemId: string; quantity: number }[]; replace?: boolean }) => post<T.SwiggyCart>('/me/swiggy/cart', b),
  swiggySaveDesk: (postalCode: string) => post<{ address: { id: string; label: string; line: string }; created: boolean }>('/me/swiggy/addresses/desk', { postalCode }),
  swiggyDishes: (addressId: string, query: string) => get<{ dishes: T.SwiggyDish[] }>(`/me/swiggy/dishes${q({ addressId, q: query })}`),
  swiggyCoupons: (restaurantId: string, addressId: string) => get<{ coupons: T.SwiggyCoupon[] }>(`/me/swiggy/restaurants/${enc(restaurantId)}/coupons${q({ addressId })}`),
  swiggyApplyCoupon: (addressId: string, code: string) => post<T.SwiggyCart>('/me/swiggy/cart/coupon', { addressId, code }),
  swiggyCompare: (runId: string, addressId: string) => get<T.SwiggyCompare>(`/me/swiggy/compare/${enc(runId)}${q({ addressId })}`),
  swiggySavings: (b: { runId: string; addressId: string; handoverPointId?: string; items: { menuItemId: string; quantity: number }[] }) => post<T.SwiggySavings>('/me/swiggy/savings', b),
  swiggyUsual: (runId: string) => get<T.SwiggyUsual>(`/me/swiggy/usual/${enc(runId)}`),
  swiggyPaymentOptions: (addressId: string, store: 'food' | 'im' = 'food') => get<{ methods: T.SwiggyPayMethod[] }>(`/me/swiggy/payment-options${q({ addressId, store })}`),
  swiggyPlaceOrder: (b: { addressId: string; paymentMethod: string; expectedToPayPaise: number }) => post<T.SwiggyPlaced>('/me/swiggy/orders', { ...b, confirm: true }),
  swiggyPayment: (orderId: string, paymentRef: string) => post<T.SwiggyPaymentState>(`/me/swiggy/orders/${enc(orderId)}/payment`, { paymentRef }),
  swiggyOrders: () => get<{ orders: T.SwiggyOrderCard[] }>('/me/swiggy/orders'),
  swiggyTrack: (orderId: string) => get<T.SwiggyTrack>(`/me/swiggy/orders/${enc(orderId)}`),
  instamartProducts: (addressId: string, query?: string) => get<{ products: T.InstamartProduct[] }>(`/me/swiggy/instamart/products${q({ addressId, ...(query ? { q: query } : {}) })}`),
  instamartCart: () => get<T.InstamartCart>('/me/swiggy/instamart/cart'),
  instamartUpdate: (addressId: string, items: { spinId: string; skuId: string; quantity: number }[]) => request<T.InstamartCart>('PUT', '/me/swiggy/instamart/cart', { addressId, items }),
  instamartCheckout: (b: { addressId: string; paymentMethod: string; expectedToPayPaise: number; confirmDuplicate?: boolean }) => post<T.SwiggyPlaced>('/me/swiggy/instamart/checkout', { ...b, confirm: true }),
  instamartOrders: () => get<{ orders: T.SwiggyOrderCard[] }>('/me/swiggy/instamart/orders'),
  dineoutSearch: (query: string) => get<{ restaurants: T.DineoutRestaurant[] }>(`/me/swiggy/dineout/restaurants${q({ q: query })}`),
  dineoutSlots: (restaurantId: string, date: string) => get<{ slots: T.DineoutSlot[] }>(`/me/swiggy/dineout/restaurants/${enc(restaurantId)}/slots${q({ date })}`),
  dineoutBook: (b: { restaurantId: string; date: string; slotId: string; guests: number }) => post<T.DineoutBooking>('/me/swiggy/dineout/bookings', { ...b, confirm: true }),
  suggest: (text: string) => get<T.SuggestResult>(`/me/suggest${q({ q: text })}`),
  opsScout: (b: { campusId: string; q: string }) => get<T.ScoutResult>(`/ops/swiggy/scout${q(b)}`),
  opsLinkKitchen: (kitchenId: string, swiggyRestaurantId: string | null) => request<{ kitchenId: string; swiggyRestaurantId: string | null }>('PUT', `/ops/swiggy/kitchens/${kitchenId}`, { swiggyRestaurantId }),
  opsRunDesks: (runId: string) => get<{ campus: string | null; points: { id: string; name: string }[] }>(`/ops/swiggy/runs/${runId}/desks`),

  messMenu: (campusId: string) => get<T.MessMenu>(`/admin/campuses/${campusId}/mess-menu`),
  saveMessMenu: (campusId: string, days: T.MessMenuDay[]) => request<{ saved: number }>('PUT', `/admin/campuses/${campusId}/mess-menu`, { days }),
  readMenuPhoto: (campusId: string, imageBase64: string, mediaType: string) =>
    post<T.MenuPhotoResult>(`/admin/campuses/${campusId}/mess-menu/read-photo`, { imageBase64, mediaType }),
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
  needs_cold_chain: "Night runs ride in a Swiggy partner's hot bag, so chilled dishes aren't on them. Add a chilled drink from Instamart instead.",
  slot_full: 'That pickup slot just filled up. Pick another slot.',
  bad_slot: 'That pickup slot is not on this run. Pick one of the slots shown.',
  no_slots: 'This run has no pickup slots.',
  student_rewards_required: 'Your college has Bell for Swiggy Student Rewards members. Verify your student ID in the Swiggy app, then try again.',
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
  ai_unavailable: 'Reading photos is not switched on for this Bell server. Type the menu in instead.',
  ai_declined: 'That photo could not be read. Type the menu in instead.',
  unreadable: 'No menu could be read from that photo. Try a sharper photo, or type it in.',
  image_too_large: 'That photo is too large. Try a smaller one.',
  swiggy_not_linked: 'Your Swiggy session needs refreshing.',
  swiggy_managed: 'Bell uses the Swiggy account you are signed in with.',
  use_swiggy_app: 'Open Swiggy Bell from the Swiggy app.',
  swiggy_busy: 'Swiggy did not answer. Try again in a minute.',
  swiggy_off: 'Swiggy is not connected to this Bell server.',
  swiggy_slow_down: 'Too many Swiggy look-ups. Wait a minute.',
  swiggy_ordering_off: 'Ordering through Swiggy from Bell is switched off. Pay in the Swiggy app instead.',
  swiggy_not_allowed: 'Swiggy has not opened this to Bell for your account.',
  swiggy_changed: 'Swiggy changed something Bell relies on. Use the Swiggy app for this one.',
  swiggy_placing: 'Your order is already on its way to Swiggy.',
  swiggy_outcome_unknown: 'Swiggy did not say whether the order went through. Check your orders in the Swiggy app before trying again.',
  swiggy_cart_too_big: 'This is more than Swiggy lets Bell order at once. Pay for it in the Swiggy app.',
  payment_ref: 'This payment cannot be checked here. See your orders in the Swiggy app.',
  swiggy_price_changed: "Swiggy's total changed. Check the new amount.",
  ai_busy: 'The free AI models are busy right now. Try again in a minute, or type the menu in.',
};
export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return FRIENDLY[e.code] ?? e.message;
  return e instanceof Error ? e.message : 'Something went wrong';
}
