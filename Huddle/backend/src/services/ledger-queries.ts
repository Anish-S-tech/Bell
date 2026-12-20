/**
 * Read-only Ledger queries (SS-8). Shared by the HTTP reports and the Ledger MCP server,
 * so both always give the same answers.
 */
import { sql } from 'drizzle-orm';
import type { Db } from '../db/client';
import { FOOD_AGE_READY_MIN } from '../domain/vehicles';

async function rows<T>(db: Db, q: ReturnType<typeof sql>): Promise<T[]> {
  const r = await db.execute(q);
  return r.rows as T[];
}

/** col within the calendar month 'YYYY-MM'. */
const inMonth = (col: string, month: string) =>
  sql`${sql.raw(col)} >= (${month} || '-01')::date and ${sql.raw(col)} < ((${month} || '-01')::date + interval '1 month')`;

/** The college's monthly page. */
export async function monthlyCampusReport(db: Db, campusId: string, month: string) {
  const [totals] = await rows<any>(db, sql`
    select count(*) filter (where o.status in ('collected','last_bite'))::int as delivered,
           count(*) filter (where o.status = 'collected')::int as collected,
           count(*) filter (where o.status = 'last_bite')::int as last_bite,
           count(*) filter (where o.status = 'refunded')::int as refunded,
           coalesce(sum(o.food_paise) filter (where o.status in ('collected','last_bite')),0)::int as food_paise,
           coalesce(sum(o.fee_paise) filter (where o.status in ('collected','last_bite')),0)::int as fee_paise,
           coalesce(round(avg(o.food_paise) filter (where o.status in ('collected','last_bite'))),0)::int as avg_basket_paise,
           count(distinct o.user_id) filter (where o.status in ('collected','last_bite'))::int as people,
           count(*) filter (where o.share_link_id is not null and o.status in ('collected','last_bite'))::int as group_orders
    from orders o join runs r on r.id = o.run_id
    where r.campus_id = ${campusId} and ${inMonth('r.service_date', month)}`);
  const byLane = await rows<any>(db, sql`
    select r.lane, count(distinct r.id)::int as runs, count(o.id) filter (where o.status in ('collected','last_bite'))::int as orders
    from runs r left join orders o on o.run_id = r.id
    where r.campus_id = ${campusId} and ${inMonth('r.service_date', month)} and r.status <> 'cancelled'
    group by r.lane order by r.lane`);
  const [onTime] = await rows<any>(db, sql`
    select count(*)::int as batches,
           count(*) filter (where b.arrived_at <= r.ready_at)::int as at_point_by_t,
           count(*) filter (where b.ready_sent_at <= r.window_end_at)::int as ready_in_window
    from delivery_batches b join runs r on r.id = b.run_id
    where r.campus_id = ${campusId} and r.lane = 'L2' and ${inMonth('r.service_date', month)} and b.arrived_at is not null`);
  // Food age replaces probe readings: minutes from packing to the bags reaching the desk.
  const [foodAge] = await rows<any>(db, sql`
    select count(*)::int as deliveries,
           count(*) filter (where va.arrived_at - bk.packed_at > make_interval(mins => ${FOOD_AGE_READY_MIN}))::int as over_limit,
           coalesce(round(avg(extract(epoch from (va.arrived_at - bk.packed_at)) / 60)), 0)::int as avg_minutes
    from vehicle_assignments va join batch_kitchens bk on bk.id = va.batch_kitchen_id
    join delivery_batches b on b.id = bk.batch_id join runs r on r.id = b.run_id
    where r.campus_id = ${campusId} and ${inMonth('r.service_date', month)} and va.arrived_at is not null and bk.packed_at is not null`);
  const [credits] = await rows<any>(db, sql`
    select coalesce(sum(c.amount_paise) filter (where c.amount_paise > 0),0)::int as issued_paise, count(*) filter (where c.amount_paise > 0)::int as count
    from credit_entries c join orders o on o.id = c.order_id join runs r on r.id = o.run_id
    where r.campus_id = ${campusId} and ${inMonth('r.service_date', month)}`);
  const [missing] = await rows<any>(db, sql`
    select count(*)::int as n from orders o join runs r on r.id = o.run_id
    where r.campus_id = ${campusId} and ${inMonth('r.service_date', month)} and o.status = 'refunded'`);
  return {
    month, ...totals, byLane,
    onTime: { ...onTime, pct: onTime.batches ? Math.round((onTime.ready_in_window / onTime.batches) * 100) : null },
    foodAge, creditsIssued: credits, failedDeliveries: missing.n,
    payouts: { attendantPaise: totals.delivered * 100, hostelFundPaise: totals.delivered * 100 },
  };
}

/**
 * Bell ops: every college on one page. Counts and totals only, never names, phones or
 * emails (DPDP: show only what the purpose needs). `today` is 'YYYY-MM-DD' (IST) and
 * `weekAgo` the instant 7 days back. Members are customer accounts (not staff).
 */
export async function opsCollegesOverview(db: Db, month: string, today: string, weekAgo: Date) {
  const colleges = await rows<any>(db, sql`
    select c.id, c.code, c.name, c.city, c.active, c.email_domains as "emailDomains", (c.join_code is not null) as "hasCode"
    from campuses c order by c.name`);
  const members = await rows<any>(db, sql`
    select u.campus_id as id,
           count(*)::int as total,
           count(*) filter (where u.verified_via = 'email')::int as by_email,
           count(*) filter (where u.verified_via = 'code')::int as by_code,
           count(*) filter (where u.verified_via is null or u.verified_via in ('seed','ops'))::int as other,
           count(*) filter (where coalesce(u.verified_at, u.created_at) >= ${weekAgo.toISOString()}::timestamptz)::int as new_this_week
    from users u
    where u.campus_id is not null and not exists (select 1 from staff_roles s where s.user_id = u.id)
    group by u.campus_id`);
  const orders = await rows<any>(db, sql`
    select r.campus_id as id,
           count(*) filter (where o.status not in ('pending_payment','expired','refunded'))::int as orders,
           coalesce(sum(o.food_paise + o.fee_paise) filter (where o.status not in ('pending_payment','expired','refunded')),0)::int as value_paise,
           count(*) filter (where o.status = 'last_bite')::int as last_bite
    from orders o join runs r on r.id = o.run_id
    where ${inMonth('r.service_date', month)}
    group by r.campus_id`);
  const onTime = await rows<any>(db, sql`
    select r.campus_id as id, count(*)::int as batches,
           count(*) filter (where b.ready_sent_at <= r.window_end_at)::int as ready_in_window
    from delivery_batches b join runs r on r.id = b.run_id
    where r.lane = 'L2' and ${inMonth('r.service_date', month)} and b.arrived_at is not null
    group by r.campus_id`);
  const runsToday = await rows<any>(db, sql`
    select r.campus_id as id, r.status, count(*)::int as n
    from runs r where r.service_date = ${today}::date
    group by r.campus_id, r.status`);

  const by = <T extends { id: string }>(list: T[]) => new Map(list.map((x) => [x.id, x]));
  const m = by(members); const o = by(orders); const t = by(onTime);
  const list = colleges.map((c) => {
    const mm = m.get(c.id); const oo = o.get(c.id); const tt = t.get(c.id);
    const runs: Record<string, number> = {};
    for (const r of runsToday.filter((x) => x.id === c.id)) runs[r.status] = r.n;
    return {
      id: c.id, code: c.code, name: c.name, city: c.city, active: c.active,
      joinWith: c.emailDomains.length ? 'email' : c.hasCode ? 'code' : 'open',
      emailDomains: c.emailDomains as string[],
      members: { total: mm?.total ?? 0, byEmail: mm?.by_email ?? 0, byCode: mm?.by_code ?? 0, other: mm?.other ?? 0, newThisWeek: mm?.new_this_week ?? 0 },
      ordersThisMonth: oo?.orders ?? 0, valueThisMonthPaise: oo?.value_paise ?? 0, lastBiteThisMonth: oo?.last_bite ?? 0,
      onTimePct: tt?.batches ? Math.round((tt.ready_in_window / tt.batches) * 100) : null,
      runsToday: runs,
    };
  });
  const sum = (f: (x: (typeof list)[number]) => number) => list.reduce((a, x) => a + f(x), 0);
  const batches = onTime.reduce((a, x) => a + x.batches, 0);
  return {
    month, today,
    totals: {
      colleges: list.filter((c) => c.active).length,
      members: sum((c) => c.members.total), newThisWeek: sum((c) => c.members.newThisWeek),
      ordersThisMonth: sum((c) => c.ordersThisMonth), valueThisMonthPaise: sum((c) => c.valueThisMonthPaise),
      onTimePct: batches ? Math.round((onTime.reduce((a, x) => a + x.ready_in_window, 0) / batches) * 100) : null,
    },
    colleges: list,
  };
}

/** Canteen and run waste: Last-Bite listed, sold, and thrown away. */
export async function wasteReport(db: Db, campusId: string, date: string) {
  return rows<any>(db, sql`
    select r.name as run, r.lane, count(o.id) filter (where o.status in ('collected','last_bite'))::int as delivered,
           count(l.id)::int as last_bite_listed,
           count(l.id) filter (where l.status = 'sold')::int as last_bite_sold,
           count(l.id) filter (where l.status = 'expired')::int as wasted,
           coalesce(sum(o.food_paise) filter (where l.status = 'expired'),0)::int as wasted_food_paise
    from runs r left join orders o on o.run_id = r.id left join last_bite_listings l on l.order_id = o.id
    where r.campus_id = ${campusId} and r.service_date = ${date}
    group by r.id, r.name, r.lane, r.ready_at order by r.ready_at`);
}

/** Kitchen on-time scores: packed by T-25, late notices, food-age breaches (desk > 45 min after packing). */
export async function kitchenOnTime(db: Db, campusId: string, from: string, to: string) {
  return rows<any>(db, sql`
    select k.name as kitchen, k.type,
           count(bk.id) filter (where bk.status <> 'cancelled')::int as batches,
           count(bk.id) filter (where bk.packed_at <= r.pack_by)::int as packed_on_time,
           count(bk.id) filter (where bk.late_notice_at is not null)::int as late_notices,
           coalesce(round(avg(extract(epoch from (bk.packed_at - r.pack_by)) / 60) filter (where bk.packed_at > r.pack_by))::int, 0) as avg_minutes_late,
           (select count(*) from vehicle_assignments va join batch_kitchens bk2 on bk2.id = va.batch_kitchen_id
              join delivery_batches b2 on b2.id = bk2.batch_id join runs r2 on r2.id = b2.run_id
              where bk2.kitchen_id = k.id and va.arrived_at - bk2.packed_at > make_interval(mins => ${FOOD_AGE_READY_MIN})
                and r2.service_date between ${from} and ${to})::int as food_age_breaches
    from kitchens k
    join batch_kitchens bk on bk.kitchen_id = k.id
    join delivery_batches b on b.id = bk.batch_id join runs r on r.id = b.run_id
    where k.campus_id = ${campusId} and r.service_date between ${from} and ${to} and r.lane = 'L2'
    group by k.id, k.name, k.type order by k.name`).then((list) => list.map((k) => ({
      ...k, onTimePct: k.batches ? Math.round((k.packed_on_time / k.batches) * 100) : null,
    })));
}

/** Order density by pickup point, with a proposal for each (Luckin lesson, SYS-090). */
export async function density(db: Db, campusId: string, from: string, to: string) {
  const list = await rows<any>(db, sql`
    select h.id, h.name, h.type, cb.name as block, count(o.id)::int as orders, count(distinct o.run_id)::int as runs,
           count(distinct o.user_id)::int as people
    from handover_points h left join campus_blocks cb on cb.id = h.block_id
    left join delivery_batches b on b.handover_point_id = h.id
    left join orders o on o.batch_id = b.id and o.status in ('collected','last_bite')
    left join runs r on r.id = o.run_id
    where h.campus_id = ${campusId} and (r.id is null or r.service_date between ${from} and ${to})
    group by h.id, h.name, h.type, cb.name order by count(o.id) desc`);
  return list.map((p) => {
    const perRun = p.runs ? p.orders / p.runs : 0;
    const proposal = perRun >= 35 ? 'Busy: add a second desk or an extra run here'
      : p.type === 'N2_drop_desk' && perRun > 0 && perRun < 3 ? 'Thin: consider merging with a nearby desk'
      : null;
    return { ...p, ordersPerRun: Math.round(perRun * 10) / 10, proposal };
  });
}

/** Trace one bag through every scan. A missing bag is traced to its last scan. */
export async function traceBag(db: Db, bagCode: string) {
  const [order] = await rows<any>(db, sql`
    select o.id, o.bag_code, o.status, o.lane, r.campus_id, r.name as run, r.service_date, r.ready_at, h.name as pickup_point, k.name as kitchen,
           o.collected_at, cu.name as collected_by
    from orders o join runs r on r.id = o.run_id join delivery_batches b on b.id = o.batch_id
    join handover_points h on h.id = b.handover_point_id join kitchens k on k.id = o.kitchen_id
    left join users cu on cu.id = o.collected_by_user_id
    where o.bag_code = ${bagCode.toUpperCase()}`);
  if (!order) return null;
  const events = await rows<any>(db, sql`
    select s.type, s.occurred_at, u.name as actor, s.meta
    from scan_events s left join users u on u.id = s.actor_user_id
    where s.order_id = ${order.id}
       -- shared events of this bag's kitchen batch (sheet sent, dispatch, pickup, desk drop), not other people's bags
       or (s.order_id is null and s.batch_kitchen_id in (select batch_kitchen_id from packages where order_id = ${order.id})
           and (s.meta->'bags' is null or jsonb_typeof(s.meta->'bags') <> 'array' or s.meta->'bags' ? ${order.bag_code}))
    order by s.occurred_at, s.type`);
  return { order, events, lastScan: events[events.length - 1] ?? null };
}

/** One run at a glance. */
export async function runSummary(db: Db, runId: string) {
  const [run] = await rows<any>(db, sql`select r.*, c.name as campus from runs r join campuses c on c.id = r.campus_id where r.id = ${runId}`);
  if (!run) return null;
  const statuses = await rows<any>(db, sql`select status, count(*)::int as n from orders where run_id = ${runId} group by status`);
  const kitchens = await rows<any>(db, sql`
    select k.name as kitchen, h.name as pickup_point, bk.status, bk.packed_at, bk.late_notice_at, b.arrived_at, b.ready_sent_at,
           (select count(distinct p.order_id) from packages p where p.batch_kitchen_id = bk.id)::int as bags
    from batch_kitchens bk join kitchens k on k.id = bk.kitchen_id join delivery_batches b on b.id = bk.batch_id
    join handover_points h on h.id = b.handover_point_id where b.run_id = ${runId} order by h.name`);
  return { run, statuses, kitchens };
}

/** Desk attendant payout: ₹1 per order handed over at their desk (Section 4.1). */
export async function attendantPayouts(db: Db, campusId: string, month: string) {
  return rows<any>(db, sql`
    select h.name as pickup_point, string_agg(distinct u.name, ', ') as attendants,
           count(o.id)::int as orders, (count(o.id) * 100)::int as payout_paise
    from handover_points h
    left join staff_roles sr on sr.handover_point_id = h.id and sr.role = 'attendant' left join users u on u.id = sr.user_id
    join delivery_batches b on b.handover_point_id = h.id join runs r on r.id = b.run_id
    join orders o on o.batch_id = b.id and o.status in ('collected','last_bite')
    where h.campus_id = ${campusId} and h.type = 'N2_drop_desk' and ${inMonth('r.service_date', month)}
    group by h.id, h.name order by h.name`);
}
