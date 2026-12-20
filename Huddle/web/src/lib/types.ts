/** Response shapes of the Swiggy Bell API. Money is integer paise; times are ISO strings. */

export type Lane = 'L1' | 'L2' | 'L3';
export type Role = 'rider' | 'kitchen_staff' | 'attendant' | 'campus_admin' | 'college_admin' | 'ops_admin';
export type Temperature = 'hot' | 'cold' | 'frozen' | 'ambient';
export type OrderStatus =
  | 'pending_payment' | 'open' | 'locked' | 'packed' | 'in_transit' | 'at_handover' | 'collected' | 'last_bite' | 'refunded' | 'expired';
export type RunStatus = 'scheduled' | 'open' | 'locked' | 'dispatched' | 'at_handover' | 'closed' | 'cancelled';

export interface OtpRequest { sent: boolean; expiresInSeconds: number; devCode?: string }
export interface LoginResult {
  token: string; isNew: boolean; needsLocation: boolean; expiresIn?: number;
  user: { id: string; name: string; phone: string; campusId: string | null; defaultHandoverPointId: string | null; roles: Role[] };
}

export interface Me {
  /** Optional and self-declared; 'visitor' only on older accounts. */
  id: string; name: string; phone: string; type: 'student' | 'staff' | 'visitor' | null;
  roles: Role[];
  campus: { id: string; name: string } | null;
  pickupPoint: { id: string; name: string; lane: Lane } | null;
  creditBalancePaise: number;
  /** How the user proved they belong to their college; email verification lasts until 30 June. */
  verification: { via: 'email' | 'code' | 'seed' | 'ops' | null; email: string | null; at: string | null; until: string | null };
  /** False once the user has ordered: after that only the college can change it. */
  canChangeCampus: boolean;
}

/** joinWith: how a student proves they belong (college email, college code, or nothing yet). */
export interface CampusListItem { id: string; code: string; name: string; city: string; emailDomains: string[]; joinWith: 'email' | 'code' | 'open' }
export interface EmailCodeSent { sent: true; to: string; expiresInSeconds: number; devCode?: string }
export interface PickupPoint {
  id: string; name: string; type: string; lane: Lane; block: string | null; hasFreezer: boolean; womenOnly: boolean;
  /** Hostel gate or curfew time ('HH:MM'), if the hostel has one. */
  gateClosesAt: string | null;
}
export interface Campus {
  id: string; code: string; name: string; city: string; mode: string; language: string;
  lanes: { lane: Lane; enabled: boolean }[];
  pickupPoints: PickupPoint[];
  kitchens: { id: string; name: string; type: string; opensAt: string | null; closesAt: string | null }[];
  upcoming: { kind: string; label: string; startDate: string; endDate: string }[];
}

export interface RunSummary {
  id: string; name: string; lane: Lane; serviceDate: string; status: RunStatus;
  /** When the run starts taking orders. */
  opensAt: string;
  orderBy: string; readyAt: string; windowEndAt: string; womenOnly: boolean; placesLeft: number; canOrder: boolean;
}
export interface MenuItem {
  id: string; name: string; category: string; pricePaise: number; temperature: Temperature; isLight: boolean; featured: boolean;
  kitchenId: string; kitchenName: string; kitchenType: string;
  /** Why it cannot be ordered on this run: sold out, or the kitchen is closed when the run cooks. */
  unavailable: 'sold_out' | 'kitchen_closed' | null;
  kitchenHours: { opensAt: string; closesAt: string } | null;
}
export interface RunDetail extends RunSummary {
  menu: MenuItem[];
  pickupPoints: { id: string; name: string; type: string; hasFreezer: boolean; womenOnly: boolean; kitchenId: string | null }[];
  /** Canteen runs with pickup slots (SYS-056): each slot is capped so pre-orders never jam the counter. */
  slots: PickupSlot[] | null;
}
export interface PickupSlot { at: string; endsAt: string; cap: number; left: number }
export interface SnapResult { run: RunSummary | null; alternative: string; snappedFrom: string }
export interface Activity { ordersAtYourPoint: number; topDish: string | null }

export interface OrderInput {
  runId: string; handoverPointId?: string; shareLinkCode?: string; useCredits?: boolean;
  /** Canteen runs with pickup slots: the slot start; omitted, the earliest with space. */
  slotAt?: string;
  items: { menuItemId: string; quantity: number }[];
}
export interface Quote {
  run: { id: string; name: string; lane: Lane; readyAt: string; windowEndAt: string; orderBy: string };
  pickupPoint: { id: string; name: string };
  kitchen: { id: string; name: string };
  lines: { menuItemId: string; name: string; quantity: number; unitPricePaise: number; kitchen: string }[];
  foodPaise: number; feePaise: number; creditUsedPaise: number; totalPaise: number; onDemandFeePaise: number; youSavePaise: number;
  notes: string[];
  slot: { at: string; endsAt: string; cap?: number; left?: number } | null;
}
export interface GatewayPayment {
  /** 'swiggy_pay' (Bell inside the Swiggy app), or the legacy standalone rails 'razorpay' and 'mock'. */
  provider: string; providerOrderId: string; amountPaise: number;
  checkout: {
    receipt?: string; upiIntent?: string; confirmUrl?: string; key?: string; order_id?: string; amount?: number; currency?: string; paidByCredit?: boolean;
    /** Swiggy Pay: only the id goes to the Swiggy app; Swiggy reads the amount from Bell. `simulated` on a development server. */
    kind?: 'swiggy_pay'; checkoutId?: string; amountPaise?: number; simulated?: boolean;
  };
}
/** How this Bell server runs inside Swiggy (GET /integration/v1/config). */
export interface PlatformConfig {
  platform: 'swiggy';
  /** 'phone' appears only on development servers (demo accounts, tests). */
  customerSignIn: ('swiggy' | 'phone')[];
  payments: string;
  simulatedSwiggy: boolean;
  swiggyMcp: 'off' | 'stand-in' | 'staging' | 'production';
}
export interface OrderView {
  id: string; bagCode: string; status: OrderStatus; lane: Lane;
  run: { id: string; name: string; orderBy: string; readyAt: string; windowEndAt: string };
  pickupPoint: { id: string; name: string }; kitchen: { id: string; name: string };
  /** Everyone on this run going to the same desk: counts only. */
  batch: { ordersInBatch: number; placesLeftOnRun: number; runStatus: RunStatus };
  /** When the bag reaches the desk: the timetable, then the rider's departure, then the desk scan. */
  arrival: { at: string; basis: 'timetable' | 'rider' | 'arrived'; riderLeftAt: string | null; riderName: string | null };
  /** Hostel runs: the live map (kitchen, desk, Swiggy partner). */
  tracking: OrderTracking | null;
  /** Canteen runs: the pickup slot this order collects in. */
  slot: { at: string; endsAt: string } | null;
  canCancel: boolean;
  groupOrder: boolean; isHost: boolean;
  items: { name: string; quantity: number; unitPricePaise: number }[];
  packages: { label: string; temperature: Temperature; status: string }[];
  receipt: {
    foodPaise: number; feePaise: number; creditUsedPaise: number; totalPaise: number; paidAt: string | null; payment: string | null;
    refunds: { amountPaise: number; reason: string; status: string }[];
    creditsEarned: { amountPaise: number; reason: string }[];
  };
  leavingAt: string | null; expectedArrivalAt: string | null; collectedAt: string | null; collectedBySomeoneElse: boolean;
  /** Set while the order waits for payment, e.g. one placed from an AI assistant over MCP: pay it here. */
  pendingPayment: (GatewayPayment & { payBy: string }) | null;
}
export interface CreatedOrder { order: OrderView; payment: GatewayPayment }
export interface OrderListItem {
  id: string; bagCode: string; status: OrderStatus; lane: Lane; run: string; kitchen: string; pickupPoint: string;
  readyAt: string; windowEndAt: string; totalPaise: number; createdAt: string;
}
export interface DelegateCode { bagCode: string; delegateCode: string; validUntil: string; maxAttempts: number }
export interface CollectResult { bagCode: string; collectedAt: string; how: string }

export interface ShareLinkCreated { code: string; url: string; run: string; kitchen: string; pickupPoint: string; orderBy: string }
export interface ShareLinkView {
  code: string; status: string; host: string; youAreHost: boolean;
  run: { id: string; name: string; orderBy: string; readyAt: string; windowEndAt: string };
  kitchen: string; pickupPoint: string;
  members: { name: string; paid: boolean }[];
  paidMembers: number; hostFreeAt: number; hostRidesFree: boolean;
  menu: MenuItem[];
}

export interface LastBiteListing { id: string; pricePaise: number; listedAt: string; items: string[] }
export interface Credits { balancePaise: number; entries: { amountPaise: number; reason: string; orderId: string | null; at: string }[] }
export interface SavingsPeriod { orders: number; feesPaidPaise: number; onDemandFeesPaise: number; savedPaise: number }
export interface Savings { thisMonth: SavingsPeriod; allTime: SavingsPeriod }
export interface Notification { id: string; kind: string; body: string; at: string; orderId: string | null }

// ---- Partner ----
export interface RunSheet {
  batchKitchenId: string; kitchen: string; run: string; lane: Lane; pickupPoint: string; status: string;
  lockAt: string; packBy: string; readyAt: string;
  sheet: null | {
    version: number; lockedAt: string; orderCount: number; bagCodes: string[];
    lines: { item: string; temperature: Temperature; quantity: number }[];
  };
}
export interface PackResult { batchKitchenId: string; packages: number; packedAt: string; late: boolean }
/** One Swiggy bike job: one kitchen, one desk, at most 8 sealed bags. */
export interface RiderAssignment {
  assignmentId: string; batchId: string; run: string; vehicleType: 'bike'; orderCount: number; bagCodes: string[];
  kitchen: { name: string; rideMinutes: number }; deliverTo: string; pickUpBy: string; atDeskBy: string; batchStatus: string;
  dispatch: { ref: string | null; sentAt: string | null; riderName: string | null };
  departedAt: string | null; arrivedAt: string | null; deliveredPhotoUrl: string | null;
}
export interface DeskDelivery { assignmentId: string; kitchen: string; bags: number; riderName: string | null; departedAt: string | null; arrivedAt: string | null }
export interface DeskBatch {
  batchId: string; run: string; lane: Lane; pickupPoint: string; readyAt: string; windowEndAt: string; arrivedAt: string | null; readySentAt: string | null;
  deliveries: DeskDelivery[];
}
export interface DeskBags { bags: { bagCode: string; status: OrderStatus }[]; counts: Record<string, number> }
export interface ArrivalResult { batchId: string; alreadyArrived: boolean; foodAgeMinutes: number | null; credited: number; packages: number; readySent: number }

export interface MonthlyReport {
  month: string; delivered: number; collected: number; last_bite: number; refunded: number; food_paise: number; fee_paise: number;
  avg_basket_paise: number; people: number; group_orders: number;
  byLane: { lane: Lane; runs: number; orders: number }[];
  onTime: { batches: number; at_point_by_t: number; ready_in_window: number; pct: number | null };
  /** Minutes from packing to the desk, per Swiggy drop (the promise is 45). */
  foodAge: { deliveries: number; over_limit: number; avg_minutes: number | null };
  creditsIssued: { issued_paise: number; count: number };
  failedDeliveries: number;
  payouts: { attendantPaise: number; hostelFundPaise: number };
}
export interface KitchenOnTime {
  kitchen: string; type: string; batches: number; packed_on_time: number; late_notices: number; avg_minutes_late: number;
  food_age_breaches: number; onTimePct: number | null;
}
export interface DensityRow {
  id: string; name: string; type: string; block: string | null; orders: number; runs: number; people: number; ordersPerRun: number; proposal: string | null;
}
export interface WasteRow {
  run: string; lane: Lane; delivered: number; last_bite_listed: number; last_bite_sold: number; wasted: number; wasted_food_paise: number;
}
export interface PayoutRow { pickup_point: string; attendants: string | null; orders: number; payout_paise: number }
export interface BagTrace {
  order: { id: string; bag_code: string; status: string; lane: Lane; run: string; service_date: string; ready_at: string; pickup_point: string; kitchen: string };
  events: { type: string; occurred_at: string; actor: string | null; meta: Record<string, unknown> | null }[];
  lastScan: { type: string; occurred_at: string } | null;
}
export interface AdminRunSummary {
  run: { id: string; name: string; lane: Lane; status: RunStatus; ready_at: string; lock_at: string; capacity: number; campus: string };
  statuses: { status: OrderStatus; n: number }[];
  kitchens: { kitchen: string; pickup_point: string; status: string; packed_at: string | null; arrived_at: string | null; bags: number }[];
}
export interface Schedule {
  id: string; name: string; lane: Lane; readyTime: string; lockOffsetMin: number; windowMin: number; daysOfWeek: number[];
  examOnly: boolean; womenOnly: boolean; capacity: number; active: boolean; menu: { id: string; name: string }[];
}
export type TickResult = Record<string, number>;
/** Ops: one row per college. Counts and totals only. */
export interface OpsCollege {
  id: string; code: string; name: string; city: string; active: boolean;
  joinWith: 'email' | 'code' | 'open'; emailDomains: string[];
  members: { total: number; byEmail: number; byCode: number; other: number; newThisWeek: number };
  ordersThisMonth: number; valueThisMonthPaise: number; lastBiteThisMonth: number;
  onTimePct: number | null; runsToday: Record<string, number>;
}
export interface OpsOverview {
  month: string; today: string;
  totals: { colleges: number; members: number; newThisWeek: number; ordersThisMonth: number; valueThisMonthPaise: number; onTimePct: number | null };
  colleges: OpsCollege[];
}

export interface KitchenMenuRow { runId: string; run: string; lockAt: string; status: RunStatus; menuItemId: string; item: string; kitchen: string; soldOut: boolean }
export interface CancelResult { id: string; status: OrderStatus; refundPaise: number; creditReturnedPaise: number }

/** Mess menu (College screen). menuFactor: how the meal moves Bell orders (1.0 = a normal day). */
export interface MessMenuDay { menuDate: string; meal: 'breakfast' | 'lunch' | 'dinner'; dishes: string; menuFactor: number }
export interface MessMenu { days: MessMenuDay[]; canReadPhoto: boolean }
export interface MenuPhotoResult {
  days: (MessMenuDay & { factorSource: 'given' | 'history' | 'default'; replaces: { dishes: string; menuFactor: number } | null; warnings: string[] })[];
  problems: string[];
  notes: string;
  /** How the form was filled: the Bell MCP tools the model called. */
  mcp: { endpoint: string; calls: { tool: string; ok: boolean }[] };
  /** The free model(s) that answered (a fallback when the first was busy). */
  models: string[];
}

/** The student's own Swiggy account, read live through Swiggy's MCP (never stored by Bell). */
export interface SwiggyStatus {
  available: boolean; linked: boolean;
  /** The Swiggy account comes with the person's Swiggy session: no connect or disconnect in Bell. */
  managed?: boolean;
  /** stand-in (local test server), staging (Swiggy test data) or production (real orders, real money). */
  environment: 'off' | 'stand-in' | 'staging' | 'production';
  /** Bell may place Swiggy orders / Instamart checkouts / Dineout bookings for the student. */
  ordering: boolean;
  /** Ops may order a run batch through Bell's own Swiggy account. */
}
export interface SwiggyAddresses { addresses: { id: string; label: string; line: string }[]; defaultAddressId: string | null }
export interface SwiggyRestaurant {
  id: string; name: string; cuisines: string[]; rating: number | null; ratings: string | null;
  etaMinutes: number | null; etaRange: string | null; costForTwo: string | null; distanceKm: number | null; offer: string | null; imageUrl: string | null; veg: boolean;
}
export interface SwiggyMenu {
  restaurant: { id: string; name: string; area: string | null; isOpen: boolean; eta: string | null; rating: string | null; costForTwo: string | null };
  categories: { title: string; items: { id: string; name: string; description: string | null; pricePaise: number | null; veg: boolean; inStock: boolean; bestseller: boolean; imageUrl: string | null; customisable: boolean }[] }[];
  page: number; hasMore: boolean;
}
export interface SwiggyCart {
  empty: boolean; restaurant: { id: string | null; name: string | null } | null;
  items: { menuItemId: string | null; name: string; quantity: number; totalPaise: number | null; veg: boolean | null }[];
  pricing: { itemTotalPaise: number | null; deliveryPaise: number | null; deliveryStrikeoffPaise: number | null; taxesAndChargesPaise: number | null; couponDiscountPaise: number | null; toPayPaise: number | null };
  couponApplied: string | null;
}
export interface SwiggyDish { id: string; name: string; pricePaise: number | null; veg: boolean; inStock: boolean; customisable: boolean; restaurant: { id: string; name: string } }
export interface SwiggyCoupon { code: string; description: string; applicable: boolean }
/** One of Swiggy's payment methods for this order, as Swiggy names it. */
export interface SwiggyPayMethod { id: string; name: string; kind: 'upi_app' | 'upi_qr' | 'cash' | 'wallet' }
/** `paymentRef` (sealed by Bell) is what a waiting UPI payment is checked with. */
export interface SwiggyPlaced { orderId: string; state: 'awaiting_payment' | 'placed'; paymentUrl: string | null; toPayPaise: number | null; message: string | null; paymentRef: string | null; pollMs: number | null }
export interface SwiggyPaymentState { orderId: string; state: 'awaiting_payment' | 'placed' | 'payment_failed' | 'cancelled' | 'cart_changed' | 'refunding' | 'unknown' }
export interface SwiggyOrderCard {
  orderId: string; restaurantName: string | null; items: { name: string; quantity: number }[]; toPayPaise: number | null;
  status: string; statusMessage: string | null; etaMinutes: number | null; placedAt: string | null; active: boolean;
}
export interface SwiggyTrack { orderId: string; status: string; statusMessage: string | null; detail: string | null; etaMinutes: number | null; active: boolean; pollSeconds: number }
export interface SwiggyCompare {
  runId: string; checkedAt: string;
  dishes: { menuItemId: string; name: string; kitchenName: string; bellPricePaise: number; source: 'same_kitchen' | 'search' | null
    swiggy: { restaurantId: string; restaurantName: string; itemId: string; name: string; pricePaise: number | null; inStock: boolean; customisable: boolean } | null }[];
}
export type SwiggySavings =
  | { comparable: false; reason: string; unmatched: string[] }
  | { comparable: true; restaurantName: string; bell: { foodPaise: number; feePaise: number; totalPaise: number }; swiggy: SwiggyCart['pricing']; savePaise: number | null;
      lines: { name: string; quantity: number; bellPaise: number; swiggyPaise: number | null }[]; unmatched: string[] };
export interface SwiggyUsual { suggestions: { menuItemId: string; name: string; pricePaise: number; kitchenName: string; timesOrdered: number; onSwiggyAs: string }[]; lookedAt: number }
export interface InstamartProduct { spinId: string; skuId: string; name: string; brand: string | null; pack: string | null; pricePaise: number | null; mrpPaise: number | null; inStock: boolean; maxQuantity: number | null; imageUrl: string | null }
/** The bill's lines are Instamart's own words; `notices` say what Instamart changed (out of stock, fewer left). */
export interface InstamartCart {
  items: { spinId: string; skuId: string; name: string; pack: string | null; quantity: number; totalPaise: number | null; inStock: boolean }[];
  bill: { lines: { label: string; value: string; paise: number | null }[]; toPayPaise: number | null }; notices: string[];
}
export interface DineoutRestaurant { id: string; name: string; cuisines: string[]; rating: number | null; costForTwo: string | null; area: string | null; distanceKm: number | null }
export interface DineoutSlot { slotId: string; time: string; free: boolean; deal: string | null }
export interface DineoutBooking { bookingId: string; restaurantName: string | null; date: string; time: string; guests: number; status: string }
export interface ScoutResult { location: { latitude: number; longitude: number }; restaurants: (SwiggyRestaurant & { kitchenId: string | null })[]; kitchens: { id: string; name: string; swiggyRestaurantId: string | null }[] }
export interface SuggestResult {
  understood: { maxPaise: number | null; veg: boolean | null; tastes: string[]; kinds: string[]; when: string | null; words: string[] };
  runsLookedAt: number;
  dishes: { menuItemId: string; name: string; category: string; pricePaise: number; kitchenName: string; runId: string; runName: string; readyAt: string; orderBy: string; why: string[] }[];
}

export interface OrderTracking {
  phase: 'preparing' | 'assigned' | 'riding' | 'delivered';
  kitchen: { name: string; lat: number; lng: number };
  desk: { name: string; lat: number; lng: number };
  partner: { name: string | null; dispatchRef: string | null; vehicle: string; bags: number; departedAt: string | null; arrivedAt: string | null; photoUrl: string | null } | null;
  rider: { lat: number; lng: number; at: string | null } | null;
  etaAt: string | null;
}
