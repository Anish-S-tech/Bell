/**
 * Swiggy Bell 9.2 database schema (Entity Register v4, corrected).
 *
 * Changes from the v4 plan:
 *  - STUDENT -> users. Anyone can order (students, staff, visitors); no verification.
 *    Each user saves one default pickup point instead.
 *  - ACTOR folded into users + staff_roles, so riders, kitchen staff, attendants and
 *    admins log in the same way.
 *  - Per-person bag codes (SYS-052) and one-time delegate codes (SYS-005) instead of one
 *    4-digit code per group. Group pickup stays possible: any member can collect the
 *    whole share link's bags.
 *  - Added: lane switches, merchant whitelist, campus calendar, run schedules, L1 slot
 *    caps (runs.capacity), L3 "leaving now", Last-Bite, Instamart items, waitlist,
 *    payer phone/VPA for the host perk.
 *  - Lean build, no Bell hardware: batches ride Swiggy's existing fleet (bikes, 8 bags each,
 *    the rider's own insulated bag) as batched pickup jobs. No crates, cold boxes or probes;
 *    food safety is a time rule (food age) checked from the Ledger's own timestamps.
 *
 * Money is always integer paise. Times are timestamptz; campus clocks are Asia/Kolkata.
 */
import { sql } from 'drizzle-orm';
import {
  pgTable, pgEnum, uuid, text, integer, boolean, timestamp, date, time, numeric, jsonb,
  primaryKey, uniqueIndex, index, unique, foreignKey, check,
} from 'drizzle-orm/pg-core';

const id = () => uuid('id').primaryKey().defaultRandom();
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const ts = (name: string) => timestamp(name, { withTimezone: true });

// ---------- Enums ----------
export const campusMode = pgEnum('campus_mode', ['A', 'B', 'C', 'D', 'E']);
export const lane = pgEnum('lane', ['L1', 'L2', 'L3']);
export const blockKind = pgEnum('block_kind', ['hostel_men', 'hostel_women', 'academic', 'staff', 'gate', 'canteen']);
export const handoverType = pgEnum('handover_type', ['N1_canteen_shelf', 'N2_drop_desk', 'N3_restaurant_counter', 'N4_inside_outlet']);
export const userType = pgEnum('user_type', ['student', 'staff', 'visitor']);
export const staffRole = pgEnum('staff_role', ['rider', 'kitchen_staff', 'attendant', 'campus_admin', 'college_admin', 'ops_admin']);
export const kitchenType = pgEnum('kitchen_type', ['restaurant', 'canteen', 'inside_outlet', 'instamart']);
export const itemCategory = pgEnum('item_category', ['meal', 'snack', 'drink', 'dessert', 'grocery']);
export const temperature = pgEnum('temperature', ['hot', 'cold', 'frozen', 'ambient']);
export const runStatus = pgEnum('run_status', ['scheduled', 'open', 'locked', 'dispatched', 'at_handover', 'closed', 'cancelled']);
export const batchKitchenStatus = pgEnum('batch_kitchen_status', ['pending', 'sheet_sent', 'packed', 'late', 'picked_up', 'at_desk', 'cancelled']);
export const orderStatus = pgEnum('order_status', [
  'pending_payment', 'open', 'locked', 'packed', 'in_transit', 'at_handover', 'collected', 'last_bite', 'refunded', 'expired',
]);
export const shareLinkStatus = pgEnum('share_link_status', ['open', 'locked', 'cancelled']);
export const paymentStatus = pgEnum('payment_status', ['created', 'captured', 'failed', 'refunded']);
export const paymentPurpose = pgEnum('payment_purpose', ['order', 'last_bite']);
export const refundStatus = pgEnum('refund_status', ['pending', 'processed', 'failed']);
/** probe_out_of_range is historical (9.2 crates); the lean build credits food_age instead. */
export const creditReason = pgEnum('credit_reason', ['late_kitchen', 'probe_out_of_range', 'missing_bag', 'goodwill', 'redeemed', 'food_age']);
export const packageStatus = pgEnum('package_status', ['created', 'packed', 'in_transit', 'at_handover', 'handed_over', 'last_bite']);
/** Swiggy delivery partners on bikes only. 'auto' is kept for old rows; nothing new uses it. */
export const vehicleType = pgEnum('vehicle_type', ['bike', 'auto']);
export const travelMode = pgEnum('travel_mode', ['walk', 'bike']);
export const lastBiteStatus = pgEnum('last_bite_status', ['listed', 'sold', 'expired']);
export const notifChannel = pgEnum('notif_channel', ['push', 'whatsapp', 'sms']);
export const notifKind = pgEnum('notif_kind', ['run_open', 'ready', 'reminder', 'late_kitchen', 'credit', 'order_confirmed', 'run_sheet', 'general']);
export const notifStatus = pgEnum('notif_status', ['queued', 'sent', 'failed', 'suppressed']);
export const calendarKind = pgEnum('calendar_kind', ['exam', 'fest', 'holiday']);
export const outboxStatus = pgEnum('outbox_status', ['pending', 'done', 'failed']);

// ---------- A. Campus and identity ----------
export const campuses = pgTable('campuses', {
  id: id(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  city: text('city').notNull(),
  mode: campusMode('mode').notNull(),
  language: text('language').notNull().default('English'),
  timezone: text('timezone').notNull().default('Asia/Kolkata'),
  /** Minutes in the L2 promise window; drops to 5 after 2 weeks at 95% on time. */
  l2WindowMinutes: integer('l2_window_minutes').notNull().default(10),
  /**
   * College code students enter to join this campus (posted on the notice board or the
   * class WhatsApp group). Proves a user was given access by the college. Null: no code.
   */
  joinCode: text('join_code'),
  /**
   * Email domains of the college (e.g. sece.ac.in). When set, users join by verifying an
   * address at one of them; the college code is then only a backup for colleges without email.
   */
  emailDomains: text('email_domains').array().notNull().default(sql`'{}'::text[]`),
  /** SYS-006: when true, only Swiggy Student Rewards-verified users can order (flag comes in the session handover). */
  requireStudentRewards: boolean('require_student_rewards').notNull().default(false),
  /** What the college's own vending machines sell: runs never offer the same things. */
  vendingItems: text('vending_items').array().notNull().default(sql`'{}'::text[]`),
  active: boolean('active').notNull().default(true),
  createdAt: createdAt(),
});

/** SYS-060: each lane switchable off by an authorised college user from the next run. */
export const laneSwitches = pgTable('lane_switches', {
  campusId: uuid('campus_id').notNull().references(() => campuses.id),
  lane: lane('lane').notNull(),
  enabled: boolean('enabled').notNull().default(true),
  changedBy: uuid('changed_by'),
  changedAt: ts('changed_at').notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.campusId, t.lane] })]);

export const campusBlocks = pgTable('campus_blocks', {
  id: id(),
  campusId: uuid('campus_id').notNull().references(() => campuses.id),
  name: text('name').notNull(),
  kind: blockKind('kind').notNull(),
  /** Women's hostel curfew; the women's run must reach the warden desk before it. */
  curfew: time('curfew'),
}, (t) => [unique().on(t.campusId, t.name)]);

export const kitchens = pgTable('kitchens', {
  id: id(),
  campusId: uuid('campus_id').notNull().references(() => campuses.id),
  name: text('name').notNull(),
  type: kitchenType('type').notNull(),
  onSwiggy: boolean('on_swiggy').notNull().default(true),
  /**
   * The kitchen's public Swiggy restaurant id, set by ops after scouting. Lets Bell show the
   * kitchen's live Swiggy menu and prices next to the run. A public id, not Swiggy user data.
   */
  swiggyRestaurantId: text('swiggy_restaurant_id'),
  /** Hotels not on Swiggy get the run sheet on WhatsApp (SS-6). */
  whatsappPhone: text('whatsapp_phone'),
  /** SYS-031: kitchens used for runs must be within a 12-minute ride. */
  rideMinutes: integer('ride_minutes').notNull().default(0),
  /** Pickup location for Swiggy's dispatch job and the student's live map. */
  lat: numeric('lat', { precision: 9, scale: 6 }),
  lng: numeric('lng', { precision: 9, scale: 6 }),
  maxBatch: integer('max_batch').notNull().default(40),
  opensAt: time('opens_at'),
  closesAt: time('closes_at'),
  /** SYS-062: only whitelisted merchants are orderable. */
  whitelisted: boolean('whitelisted').notNull().default(true),
  commissionBp: integer('commission_bp').notNull().default(2000),
  active: boolean('active').notNull().default(true),
}, (t) => [
  check('ride_minutes_nonneg', sql`${t.rideMinutes} >= 0`),
]);

export const handoverPoints = pgTable('handover_points', {
  id: id(),
  campusId: uuid('campus_id').notNull().references(() => campuses.id),
  blockId: uuid('block_id').references(() => campusBlocks.id),
  /** Set for N1/N3/N4 (the kitchen whose counter or shelf this is). */
  kitchenId: uuid('kitchen_id').references(() => kitchens.id),
  name: text('name').notNull(),
  type: handoverType('type').notNull(),
  lane: lane('lane').notNull(),
  hasFreezer: boolean('has_freezer').notNull().default(false),
  /** Women's hostel warden desk: handled by women staff, reached before curfew. */
  womenOnly: boolean('women_only').notNull().default(false),
  /** Walking distance from the main gate, for the density map. */
  lat: numeric('lat', { precision: 9, scale: 6 }),
  lng: numeric('lng', { precision: 9, scale: 6 }),
  active: boolean('active').notNull().default(true),
}, (t) => [unique().on(t.campusId, t.name)]);

export const users = pgTable('users', {
  id: id(),
  /**
   * The person's Swiggy account. Bell is a feature of the Swiggy app, so customers arrive
   * through Swiggy's session exchange and are keyed by this id. Null only for partner staff
   * who sign in to the partner console with a phone code, and for development accounts.
   */
  swiggyUserId: text('swiggy_user_id').unique(),
  phone: text('phone').notNull().unique(),
  name: text('name').notNull(),
  /** Self-declared and optional: for college reports only, never used to allow or refuse anything. */
  type: userType('type'),
  campusId: uuid('campus_id').references(() => campuses.id),
  defaultHandoverPointId: uuid('default_handover_point_id').references(() => handoverPoints.id),
  /** Verified college email. One account at a time holds a given address. */
  email: text('email').unique(),
  /** How membership of campusId was proved: email, college code, the seed, or an ops move. */
  verifiedVia: text('verified_via', { enum: ['email', 'code', 'seed', 'ops'] }),
  verifiedAt: ts('verified_at'),
  /** Email verification lasts until the end of the academic year (30 June). */
  verifiedUntil: ts('verified_until'),
  /** Swiggy Student Rewards verification, as Swiggy's session handover reports it (SYS-006). */
  studentRewardsVerified: boolean('student_rewards_verified').notNull().default(false),
  pushToken: text('push_token'),
  createdAt: createdAt(),
});

export const staffRoles = pgTable('staff_roles', {
  id: id(),
  userId: uuid('user_id').notNull().references(() => users.id),
  role: staffRole('role').notNull(),
  campusId: uuid('campus_id').references(() => campuses.id),
  kitchenId: uuid('kitchen_id').references(() => kitchens.id),
  handoverPointId: uuid('handover_point_id').references(() => handoverPoints.id),
}, (t) => [index('staff_roles_user_idx').on(t.userId)]);

export const otpCodes = pgTable('otp_codes', {
  id: id(),
  phone: text('phone').notNull(),
  codeHash: text('code_hash').notNull(),
  expiresAt: ts('expires_at').notNull(),
  attempts: integer('attempts').notNull().default(0),
  usedAt: ts('used_at'),
  createdAt: createdAt(),
}, (t) => [index('otp_phone_idx').on(t.phone)]);

/** 6-digit codes sent to a college email to prove the user belongs to that college. */
export const emailCodes = pgTable('email_codes', {
  id: id(),
  userId: uuid('user_id').notNull().references(() => users.id),
  campusId: uuid('campus_id').notNull().references(() => campuses.id),
  email: text('email').notNull(),
  codeHash: text('code_hash').notNull(),
  expiresAt: ts('expires_at').notNull(),
  attempts: integer('attempts').notNull().default(0),
  usedAt: ts('used_at'),
  createdAt: createdAt(),
}, (t) => [index('email_codes_user_idx').on(t.userId), index('email_codes_email_idx').on(t.email)]);

/** Wrong college codes, so a code cannot be guessed by trying again and again. */
export const joinCodeFailures = pgTable('join_code_failures', {
  id: id(),
  userId: uuid('user_id').notNull().references(() => users.id),
  campusId: uuid('campus_id').notNull().references(() => campuses.id),
  createdAt: createdAt(),
}, (t) => [index('join_code_failures_user_idx').on(t.userId)]);

export const campusCalendar = pgTable('campus_calendar', {
  id: id(),
  campusId: uuid('campus_id').notNull().references(() => campuses.id),
  kind: calendarKind('kind').notNull(),
  label: text('label').notNull(),
  startDate: date('start_date').notNull(),
  endDate: date('end_date').notNull(),
}, (t) => [check('calendar_range', sql`${t.endDate} >= ${t.startDate}`)]);

// ---------- B. Kitchen and menu ----------
export const menuItems = pgTable('menu_items', {
  id: id(),
  kitchenId: uuid('kitchen_id').notNull().references(() => kitchens.id),
  name: text('name').notNull(),
  category: itemCategory('category').notNull(),
  pricePaise: integer('price_paise').notNull(),
  /** Printed price of a packaged item, shown struck through when the run's batch price is lower. */
  mrpPaise: integer('mrp_paise'),
  temperature: temperature('temperature').notNull(),
  /** Minutes the item holds heat; under 25 cannot ride runs (SYS-045). */
  holdMinutes: integer('hold_minutes').notNull().default(60),
  isLight: boolean('is_light').notNull().default(false),
  whitelisted: boolean('whitelisted').notNull().default(true),
  active: boolean('active').notNull().default(true),
}, (t) => [
  check('price_positive', sql`${t.pricePaise} > 0`),
  unique().on(t.kitchenId, t.name),
]);

/**
 * Mess menu calendar, entered by hand by ops (no OCR). menu_factor is the historical lift
 * on night orders for this menu: >1 means students replace dinner, <1 means a good menu.
 * Internal only: never shown or named in a message (SYS-070).
 */
export const messMenuDays = pgTable('mess_menu_days', {
  campusId: uuid('campus_id').notNull().references(() => campuses.id),
  menuDate: date('menu_date').notNull(),
  meal: text('meal').notNull(),
  dishes: text('dishes').notNull(),
  menuFactor: numeric('menu_factor', { precision: 4, scale: 2 }).notNull().default('1.00'),
}, (t) => [primaryKey({ columns: [t.campusId, t.menuDate, t.meal] })]);

// ---------- C. Scheduling and ordering ----------
/** Fixed runs per campus (SS-2), materialised into runs each day. */
export const runSchedules = pgTable('run_schedules', {
  id: id(),
  campusId: uuid('campus_id').notNull().references(() => campuses.id),
  name: text('name').notNull(),
  lane: lane('lane').notNull(),
  /** Start of the ready window T, campus local time. */
  readyTime: time('ready_time').notNull(),
  /** 1 when T falls after midnight of the service date (the 12:15 AM exam run). */
  readyDayOffset: integer('ready_day_offset').notNull().default(0),
  lockOffsetMin: integer('lock_offset_min').notNull(),
  windowMin: integer('window_min').notNull(),
  /** Minutes before T when the run opens and the trigger message goes out. */
  openOffsetMin: integer('open_offset_min').notNull().default(195),
  /** ISO weekdays 1=Mon..7=Sun. */
  daysOfWeek: integer('days_of_week').array().notNull(),
  examOnly: boolean('exam_only').notNull().default(false),
  /** Women's hostel run: only women-only handover points. */
  womenOnly: boolean('women_only').notNull().default(false),
  capacity: integer('capacity').notNull(),
  /**
   * SYS-056: L1 pre-orders are capped per pickup slot so they never jam the counter. Null: no
   * slots. The window [T, T + windowMin) is cut into slots of this many minutes.
   */
  slotMinutes: integer('slot_minutes'),
  slotCap: integer('slot_cap'),
  /** 'fixed': every day it is scheduled for. 'menu': added only on nights students skip the college dinner. */
  kind: text('kind', { enum: ['fixed', 'menu'] }).notNull().default('fixed'),
  active: boolean('active').notNull().default(true),
}, (t) => [unique().on(t.campusId, t.name)]);

export const runs = pgTable('runs', {
  id: id(),
  campusId: uuid('campus_id').notNull().references(() => campuses.id),
  scheduleId: uuid('schedule_id').references(() => runSchedules.id),
  name: text('name').notNull(),
  lane: lane('lane').notNull(),
  serviceDate: date('service_date').notNull(),
  opensAt: ts('opens_at').notNull(),
  lockAt: ts('lock_at').notNull(),
  /** T-25: kitchens must have food packed (SYS-024). */
  packBy: ts('pack_by').notNull(),
  readyAt: ts('ready_at').notNull(),
  windowEndAt: ts('window_end_at').notNull(),
  /** T+30: unclaimed bags go to Last-Bite. */
  lastBiteAt: ts('last_bite_at').notNull(),
  capacity: integer('capacity').notNull(),
  slotMinutes: integer('slot_minutes'),
  slotCap: integer('slot_cap'),
  womenOnly: boolean('women_only').notNull().default(false),
  isLastOfNight: boolean('is_last_of_night').notNull().default(false),
  /** 'extra': opened because the batch before it filled up. 'group': one group's own bike. Both name their parent run. */
  kind: text('kind', { enum: ['fixed', 'menu', 'extra', 'group'] }).notNull().default('fixed'),
  parentRunId: uuid('parent_run_id'),
  forecastOrders: integer('forecast_orders'),
  status: runStatus('status').notNull().default('scheduled'),
  triggerSentAt: ts('trigger_sent_at'),
  reminderSentAt: ts('reminder_sent_at'),
  createdAt: createdAt(),
}, (t) => [
  unique('runs_schedule_date_uq').on(t.scheduleId, t.serviceDate),
  index('runs_campus_ready_idx').on(t.campusId, t.readyAt),
  check('runs_timeline', sql`${t.opensAt} <= ${t.lockAt} AND ${t.lockAt} < ${t.readyAt} AND ${t.readyAt} < ${t.windowEndAt}`),
]);

/** Default Run Menu for a schedule; copied onto each run, which ops can then edit. */
export const scheduleMenuItems = pgTable('schedule_menu_items', {
  scheduleId: uuid('schedule_id').notNull().references(() => runSchedules.id),
  menuItemId: uuid('menu_item_id').notNull().references(() => menuItems.id),
}, (t) => [primaryKey({ columns: [t.scheduleId, t.menuItemId] })]);

/** Items offered on a run (3-4 dishes at 59-99 from one or two anchor kitchens). */
export const runMenuItems = pgTable('run_menu_items', {
  runId: uuid('run_id').notNull().references(() => runs.id),
  menuItemId: uuid('menu_item_id').notNull().references(() => menuItems.id),
  featured: boolean('featured').notNull().default(false),
  available: boolean('available').notNull().default(true),
  /** Kitchen ran out for this run: still shown on the menu, greyed out, and cannot be ordered. */
  soldOut: boolean('sold_out').notNull().default(false),
}, (t) => [primaryKey({ columns: [t.runId, t.menuItemId] })]);

/** One delivery window at exactly one HandoverPoint. */
export const deliveryBatches = pgTable('delivery_batches', {
  id: id(),
  runId: uuid('run_id').notNull().references(() => runs.id),
  handoverPointId: uuid('handover_point_id').notNull().references(() => handoverPoints.id),
  arrivedAt: ts('arrived_at'),
  readySentAt: ts('ready_sent_at'),
}, (t) => [unique('batch_run_point_uq').on(t.runId, t.handoverPointId)]);

export const batchKitchens = pgTable('batch_kitchens', {
  id: id(),
  batchId: uuid('batch_id').notNull().references(() => deliveryBatches.id),
  kitchenId: uuid('kitchen_id').notNull().references(() => kitchens.id),
  status: batchKitchenStatus('status').notNull().default('pending'),
  packedAt: ts('packed_at'),
  pickedUpAt: ts('picked_up_at'),
  lateNoticeAt: ts('late_notice_at'),
}, (t) => [
  unique('bk_batch_kitchen_uq').on(t.batchId, t.kitchenId),
  unique('bk_id_batch_uq').on(t.id, t.batchId),
]);

/** Bell Share: one kitchen, one run, one handover point (SYS-011). */
export const shareLinks = pgTable('share_links', {
  id: id(),
  code: text('code').notNull().unique(),
  runId: uuid('run_id').notNull().references(() => runs.id),
  kitchenId: uuid('kitchen_id').notNull().references(() => kitchens.id),
  handoverPointId: uuid('handover_point_id').notNull().references(() => handoverPoints.id),
  hostUserId: uuid('host_user_id').notNull().references(() => users.id),
  status: shareLinkStatus('status').notNull().default('open'),
  createdAt: createdAt(),
});

/** A Slot: one person's prepaid order (SYS-001). */
export const orders = pgTable('orders', {
  id: id(),
  userId: uuid('user_id').notNull().references(() => users.id),
  runId: uuid('run_id').notNull().references(() => runs.id),
  batchId: uuid('batch_id').notNull().references(() => deliveryBatches.id),
  batchKitchenId: uuid('batch_kitchen_id').notNull(),
  kitchenId: uuid('kitchen_id').notNull().references(() => kitchens.id),
  shareLinkId: uuid('share_link_id').references(() => shareLinks.id),
  lane: lane('lane').notNull(),
  status: orderStatus('status').notNull().default('pending_payment'),
  /** Bag code printed on the bag and in its QR; nothing else is on the bag (SYS-053). */
  bagCode: text('bag_code').notNull().unique(),
  foodPaise: integer('food_paise').notNull(),
  /** Food from the main kitchen only; Instamart add-ons carry no fee. */
  feeBasePaise: integer('fee_base_paise').notNull(),
  feePaise: integer('fee_paise').notNull(),
  creditUsedPaise: integer('credit_used_paise').notNull().default(0),
  totalPaise: integer('total_paise').notNull(),
  /** Fee as normal on-demand delivery would charge, to show savings. */
  onDemandFeePaise: integer('on_demand_fee_paise').notNull().default(0),
  isHost: boolean('is_host').notNull().default(false),
  feeRuleSnapshot: jsonb('fee_rule_snapshot').notNull(),
  delegateCodeHash: text('delegate_code_hash'),
  delegateExpiresAt: ts('delegate_expires_at'),
  delegateAttempts: integer('delegate_attempts').notNull().default(0),
  collectedByUserId: uuid('collected_by_user_id').references(() => users.id),
  collectedAt: ts('collected_at'),
  /** L3: "leaving now" tap and travel mode set the finish time. */
  leavingAt: ts('leaving_at'),
  travelMode: travelMode('travel_mode'),
  expectedArrivalAt: ts('expected_arrival_at'),
  /** L1 with slots: start of this order's pickup slot (SYS-056). */
  slotAt: ts('slot_at'),
  paidAt: ts('paid_at'),
  createdAt: createdAt(),
}, (t) => [
  // An order's batch kitchen must belong to the order's own batch.
  foreignKey({ columns: [t.batchKitchenId, t.batchId], foreignColumns: [batchKitchens.id, batchKitchens.batchId], name: 'orders_bk_same_batch_fk' }),
  index('orders_user_idx').on(t.userId, t.createdAt),
  index('orders_run_idx').on(t.runId, t.status),
  index('orders_bk_idx').on(t.batchKitchenId),
  check('orders_amounts', sql`${t.foodPaise} > 0 AND ${t.feePaise} >= 0 AND ${t.totalPaise} >= 0 AND ${t.creditUsedPaise} >= 0`),
]);

export const orderItems = pgTable('order_items', {
  id: id(),
  orderId: uuid('order_id').notNull().references(() => orders.id),
  menuItemId: uuid('menu_item_id').notNull().references(() => menuItems.id),
  kitchenId: uuid('kitchen_id').notNull().references(() => kitchens.id),
  nameSnapshot: text('name_snapshot').notNull(),
  unitPricePaise: integer('unit_price_paise').notNull(),
  quantity: integer('quantity').notNull(),
  temperature: temperature('temperature').notNull(),
}, (t) => [
  index('order_items_order_idx').on(t.orderId),
  check('qty_positive', sql`${t.quantity} > 0`),
]);

/** SYS-022: when the night's last run is full, waiting requests can add a vehicle. */
export const runWaitlist = pgTable('run_waitlist', {
  id: id(),
  runId: uuid('run_id').notNull().references(() => runs.id),
  userId: uuid('user_id').notNull().references(() => users.id),
  createdAt: createdAt(),
  notifiedAt: ts('notified_at'),
}, (t) => [unique().on(t.runId, t.userId)]);

// ---------- D. Kitchen preparation ----------
export const runSheets = pgTable('run_sheets', {
  id: id(),
  batchKitchenId: uuid('batch_kitchen_id').notNull().references(() => batchKitchens.id).unique(),
  version: integer('version').notNull().default(1),
  lockedAt: ts('locked_at').notNull(),
  sentVia: text('sent_via').notNull(),
  sentAt: ts('sent_at'),
  orderCount: integer('order_count').notNull(),
  /** Bag codes on this sheet, in packing order. Immutable once locked. */
  bagCodes: text('bag_codes').array().notNull(),
});

export const runSheetLines = pgTable('run_sheet_lines', {
  id: id(),
  runSheetId: uuid('run_sheet_id').notNull().references(() => runSheets.id),
  menuItemId: uuid('menu_item_id').notNull().references(() => menuItems.id),
  name: text('name').notNull(),
  temperature: temperature('temperature').notNull(),
  totalQuantity: integer('total_quantity').notNull(),
}, (t) => [unique().on(t.runSheetId, t.menuItemId)]);

// ---------- E. Financial ----------
export const pricingRules = pgTable('pricing_rules', {
  id: id(),
  /** Null = default for every campus. */
  campusId: uuid('campus_id').references(() => campuses.id),
  lane: lane('lane').notNull(),
  percentBp: integer('percent_bp').notNull(),
  minFeePaise: integer('min_fee_paise').notNull(),
  maxFeePaise: integer('max_fee_paise').notNull(),
  hostFreeMinMembers: integer('host_free_min_members').notNull().default(5),
  /** Items under this price ride runs only in a basket or group at least this big. */
  smallItemPricePaise: integer('small_item_price_paise').notNull().default(4000),
  smallItemMinBasketPaise: integer('small_item_min_basket_paise').notNull().default(4000),
  onDemandFeePaise: integer('on_demand_fee_paise').notNull().default(2600),
  effectiveFrom: date('effective_from').notNull(),
  effectiveTo: date('effective_to'),
}, (t) => [check('fee_bounds', sql`${t.minFeePaise} <= ${t.maxFeePaise}`)]);

export const payments = pgTable('payments', {
  id: id(),
  purpose: paymentPurpose('purpose').notNull().default('order'),
  orderId: uuid('order_id').references(() => orders.id),
  lastBiteId: uuid('last_bite_id'),
  userId: uuid('user_id').notNull().references(() => users.id),
  provider: text('provider').notNull(),
  providerOrderId: text('provider_order_id').notNull().unique(),
  providerPaymentId: text('provider_payment_id'),
  amountPaise: integer('amount_paise').notNull(),
  status: paymentStatus('status').notNull().default('created'),
  /** Used to count distinct payers for the host perk. */
  payerPhone: text('payer_phone'),
  payerVpa: text('payer_vpa'),
  createdAt: createdAt(),
  capturedAt: ts('captured_at'),
}, (t) => [
  // No duplicate successful payment for one order.
  uniqueIndex('payments_one_capture_per_order').on(t.orderId).where(sql`${t.status} = 'captured' AND ${t.orderId} IS NOT NULL`),
  index('payments_order_idx').on(t.orderId),
]);

export const paymentWebhookEvents = pgTable('payment_webhook_events', {
  id: id(),
  provider: text('provider').notNull(),
  eventId: text('event_id').notNull(),
  eventType: text('event_type').notNull(),
  payload: jsonb('payload').notNull(),
  processedAt: ts('processed_at'),
  status: text('status').notNull().default('received'),
  receivedAt: ts('received_at').notNull().defaultNow(),
}, (t) => [unique().on(t.provider, t.eventId)]);

export const refunds = pgTable('refunds', {
  id: id(),
  paymentId: uuid('payment_id').notNull().references(() => payments.id),
  amountPaise: integer('amount_paise').notNull(),
  reason: text('reason').notNull(),
  status: refundStatus('status').notNull().default('pending'),
  providerRefundId: text('provider_refund_id'),
  createdAt: createdAt(),
});

/** Credit ledger: positive entries are compensation, negative are redemptions at checkout. */
export const creditEntries = pgTable('credit_entries', {
  id: id(),
  userId: uuid('user_id').notNull().references(() => users.id),
  orderId: uuid('order_id').references(() => orders.id),
  amountPaise: integer('amount_paise').notNull(),
  reason: creditReason('reason').notNull(),
  note: text('note'),
  createdAt: createdAt(),
}, (t) => [
  index('credit_user_idx').on(t.userId),
  // At most one compensation of each kind per order.
  uniqueIndex('credit_once_per_order_reason').on(t.orderId, t.reason).where(sql`${t.reason} <> 'redeemed' AND ${t.orderId} IS NOT NULL`),
]);

// ---------- F. Fulfilment on Swiggy's fleet ----------
/**
 * One batched pickup job on Swiggy's existing delivery fleet: one kitchen to one drop point,
 * at most 8 bags per bike (SYS-030/032). No Bell hardware: the rider's own insulated bag, each
 * order sealed by the restaurant. Bell asks Swiggy's dispatch for the job at lock (dispatchSentAt)
 * and Swiggy reports picked up / delivered back (integration/dispatch.ts).
 */
export const vehicleAssignments = pgTable('vehicle_assignments', {
  id: id(),
  batchKitchenId: uuid('batch_kitchen_id').notNull().references(() => batchKitchens.id),
  /** Development fallback: a seeded rider using the partner console. Null on Swiggy's fleet. */
  riderUserId: uuid('rider_user_id').references(() => users.id),
  vehicleType: vehicleType('vehicle_type').notNull(),
  orderCount: integer('order_count').notNull(),
  /** The sealed bags this partner carries (each bag on exactly one job). */
  bagCodes: text('bag_codes').array().notNull().default(sql`'{}'::text[]`),
  bookedAt: ts('booked_at').notNull().defaultNow(),
  /** Swiggy's id for the dispatch job, once Swiggy accepted it. */
  dispatchRef: text('dispatch_ref'),
  dispatchSentAt: ts('dispatch_sent_at'),
  /** Delivery partner's first name, from Swiggy, shown to students. */
  riderName: text('rider_name'),
  departedAt: ts('departed_at'),
  /** Latest live location of the Swiggy partner on this job (from Swiggy's job.location events). */
  riderLat: numeric('rider_lat', { precision: 9, scale: 6 }),
  riderLng: numeric('rider_lng', { precision: 9, scale: 6 }),
  riderLocatedAt: ts('rider_located_at'),
  arrivedAt: ts('arrived_at'),
  /** Proof of drop: the photo the delivery partner took at the desk. */
  deliveredPhotoUrl: text('delivered_photo_url'),
  leftDeskAt: ts('left_desk_at'),
}, (t) => [
  check('bike_capacity', sql`${t.vehicleType} <> 'bike' OR ${t.orderCount} <= 8`),
  uniqueIndex('vehicle_dispatch_ref_uq').on(t.dispatchRef).where(sql`${t.dispatchRef} IS NOT NULL`),
]);

/** One hot or cold package of an order. An order may have one of each. */
export const packages = pgTable('packages', {
  id: id(),
  orderId: uuid('order_id').notNull().references(() => orders.id),
  /** Which kitchen packs it: the main kitchen, or Instamart on its own batch (SYS-033). */
  batchKitchenId: uuid('batch_kitchen_id').notNull().references(() => batchKitchens.id),
  temperature: temperature('temperature').notNull(),
  label: text('label').notNull().unique(),
  status: packageStatus('status').notNull().default('created'),
  packedAt: ts('packed_at'),
}, (t) => [
  unique('package_order_bk_temp_uq').on(t.orderId, t.batchKitchenId, t.temperature),
  index('packages_bk_idx').on(t.batchKitchenId),
  check('package_temp', sql`${t.temperature} IN ('hot', 'cold', 'frozen', 'ambient')`),
]);

export const lastBiteListings = pgTable('last_bite_listings', {
  id: id(),
  orderId: uuid('order_id').notNull().references(() => orders.id).unique(),
  handoverPointId: uuid('handover_point_id').notNull().references(() => handoverPoints.id),
  pricePaise: integer('price_paise').notNull(),
  listedAt: ts('listed_at').notNull().defaultNow(),
  status: lastBiteStatus('status').notNull().default('listed'),
  buyerUserId: uuid('buyer_user_id').references(() => users.id),
  soldAt: ts('sold_at'),
});

// ---------- G. Tracking and operations ----------
/** The Ledger: every scan from lock to collection. Append-only. */
export const scanEvents = pgTable('scan_events', {
  id: id(),
  type: text('type').notNull(),
  actorUserId: uuid('actor_user_id').references(() => users.id),
  runId: uuid('run_id').references(() => runs.id),
  orderId: uuid('order_id').references(() => orders.id),
  packageId: uuid('package_id').references(() => packages.id),
  batchKitchenId: uuid('batch_kitchen_id').references(() => batchKitchens.id),
  handoverPointId: uuid('handover_point_id').references(() => handoverPoints.id),
  occurredAt: ts('occurred_at').notNull().defaultNow(),
  meta: jsonb('meta'),
}, (t) => [
  index('scan_order_idx').on(t.orderId, t.occurredAt),
  index('scan_run_idx').on(t.runId, t.type),
]);

/** Outgoing messages; also the outbox for messaging (queued -> sent). */
export const notifications = pgTable('notifications', {
  id: id(),
  userId: uuid('user_id').references(() => users.id),
  toPhone: text('to_phone'),
  runId: uuid('run_id').references(() => runs.id),
  orderId: uuid('order_id').references(() => orders.id),
  channel: notifChannel('channel').notNull().default('push'),
  kind: notifKind('kind').notNull(),
  /** Promotional pushes count towards SYS-071 caps; order updates do not. */
  promotional: boolean('promotional').notNull().default(false),
  body: text('body').notNull(),
  status: notifStatus('status').notNull().default('queued'),
  error: text('error'),
  createdAt: createdAt(),
  sentAt: ts('sent_at'),
}, (t) => [
  index('notif_user_idx').on(t.userId, t.createdAt),
  index('notif_status_idx').on(t.status),
  uniqueIndex('notif_one_promo_per_run').on(t.userId, t.runId).where(sql`${t.promotional} = true`),
]);

// ---------- H. Technical reliability ----------
export const outboxEvents = pgTable('outbox_events', {
  id: id(),
  aggregateType: text('aggregate_type').notNull(),
  aggregateId: uuid('aggregate_id').notNull(),
  eventType: text('event_type').notNull(),
  payload: jsonb('payload').notNull(),
  status: outboxStatus('status').notNull().default('pending'),
  attempts: integer('attempts').notNull().default(0),
  lastError: text('last_error'),
  createdAt: createdAt(),
  processedAt: ts('processed_at'),
}, (t) => [index('outbox_pending_idx').on(t.status, t.createdAt)]);

export const auditLogs = pgTable('audit_logs', {
  id: id(),
  actorUserId: uuid('actor_user_id').references(() => users.id),
  action: text('action').notNull(),
  entityType: text('entity_type').notNull(),
  entityId: text('entity_id').notNull(),
  before: jsonb('before'),
  after: jsonb('after'),
  occurredAt: ts('occurred_at').notNull().defaultNow(),
});

// ---------- I. MCP (Bell as an MCP server, OAuth 2.1 over phone OTP) ----------
/** OAuth clients that registered themselves (dynamic client registration): Claude, ChatGPT, partner systems. */
export const mcpClients = pgTable('mcp_clients', {
  clientId: text('client_id').primaryKey(),
  /** The full registration as the MCP SDK returns it (redirect URIs, name, secret hash if any). */
  info: jsonb('info').notNull(),
  createdAt: createdAt(),
});

/** One-time authorization codes (PKCE). Stored hashed, valid for 5 minutes. */
export const mcpAuthCodes = pgTable('mcp_auth_codes', {
  codeHash: text('code_hash').primaryKey(),
  clientId: text('client_id').notNull().references(() => mcpClients.clientId),
  userId: uuid('user_id').notNull().references(() => users.id),
  codeChallenge: text('code_challenge').notNull(),
  redirectUri: text('redirect_uri').notNull(),
  scopes: text('scopes').array().notNull(),
  resource: text('resource'),
  expiresAt: ts('expires_at').notNull(),
  usedAt: ts('used_at'),
  createdAt: createdAt(),
});

/** Refresh tokens, stored hashed so they can be revoked. Access tokens are short-lived JWTs. */
export const mcpRefreshTokens = pgTable('mcp_refresh_tokens', {
  id: id(),
  tokenHash: text('token_hash').notNull().unique(),
  clientId: text('client_id').notNull().references(() => mcpClients.clientId),
  userId: uuid('user_id').notNull().references(() => users.id),
  scopes: text('scopes').array().notNull(),
  resource: text('resource'),
  expiresAt: ts('expires_at').notNull(),
  revokedAt: ts('revoked_at'),
  createdAt: createdAt(),
}, (t) => [index('mcp_refresh_user_idx').on(t.userId)]);

// ---------- J. Swiggy MCP (Bell as a client, on each student's own Swiggy account) ----------
// Only the OAuth registration and each student's tokens (encrypted) are kept. Swiggy data
// (restaurants, menus, carts, addresses) is read live for the task at hand and never stored:
// Swiggy is the data fiduciary under DPDP and Bell processes it only for the student's request.

/** Bell's own OAuth client at a Swiggy MCP authorization server (dynamic client registration). */
export const swiggyClients = pgTable('swiggy_clients', {
  /** Authorization server + redirect URI: one registration per pair. */
  key: text('key').primaryKey(),
  clientId: text('client_id').notNull(),
  createdAt: createdAt(),
});

/** A student's link to their own Swiggy account. Tokens are AES-GCM encrypted at rest. */
export const swiggyLinks = pgTable('swiggy_links', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  clientKey: text('client_key').notNull().references(() => swiggyClients.key, { onDelete: 'cascade' }),
  accessTokenEnc: text('access_token_enc').notNull(),
  refreshTokenEnc: text('refresh_token_enc'),
  expiresAt: ts('expires_at').notNull(),
  createdAt: createdAt(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

// ---------- K. Swiggy platform (Bell inside the Swiggy app) ----------

/**
 * What Swiggy's order history was last told about each Bell order. The scheduler compares
 * this with the order's live status and sends Swiggy only the changes, so no status change
 * anywhere in Bell needs to remember to tell Swiggy.
 */
export const orderPlatformSync = pgTable('order_platform_sync', {
  orderId: uuid('order_id').primaryKey().references(() => orders.id, { onDelete: 'cascade' }),
  status: orderStatus('status').notNull(),
  syncedAt: ts('synced_at').notNull().defaultNow(),
});
