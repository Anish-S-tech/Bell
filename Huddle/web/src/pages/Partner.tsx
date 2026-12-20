import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChefHat, Bike, Building2, Landmark, Cpu, PackageCheck, ArrowRight, Search, Power, RefreshCw, TriangleAlert, KeyRound, ShieldCheck, Ban, Camera, UtensilsCrossed, Truck, Plus } from 'lucide-react';
import { CardSkeletons, Empty, ErrorState, Img, PageHeader, Sheet, Spinner, StatusPill, TempTag, useNow } from '../components/ui';
import { api } from '../lib/api';
import { dishImage, img, kitchenImage } from '../lib/images';
import { countdown, dateTime, istDate, LANE_SHORT, rupees, time, titleCase } from '../lib/format';
import { useAuth } from '../state/auth';
import { SwiggyOpsCards } from '../components/swiggy-ops';
import { useToast } from '../state/toast';
import type { DeskBatch, Lane, MenuPhotoResult, MessMenuDay, RunSheet } from '../lib/types';

type Tab = 'kitchen' | 'rider' | 'desk' | 'college' | 'ops';
const TABS: { id: Tab; label: string; icon: typeof ChefHat; roles: string[] }[] = [
  { id: 'kitchen', label: 'Kitchen', icon: ChefHat, roles: ['kitchen_staff'] },
  { id: 'rider', label: 'Delivery', icon: Bike, roles: ['rider'] },
  { id: 'desk', label: 'Desk', icon: Building2, roles: ['attendant'] },
  { id: 'college', label: 'College', icon: Landmark, roles: ['campus_admin', 'college_admin'] },
  { id: 'ops', label: 'Ops', icon: Cpu, roles: [] },
];

export default function Partner() {
  const { roles } = useAuth();
  const [params, setParams] = useSearchParams();
  const isOps = roles.includes('ops_admin');
  // Ops see their own tab first, then every college's screens.
  const tabs = TABS.filter((t) => (t.id === 'ops' ? isOps : isOps || t.roles.some((r) => roles.includes(r as never))))
    .sort((a, b) => (isOps ? Number(b.id === 'ops') - Number(a.id === 'ops') : 0));
  const tab = (tabs.find((t) => t.id === params.get('tab'))?.id ?? tabs[0]?.id) as Tab | undefined;
  const [date, setDate] = useState(istDate());

  if (!tab) return <div className="page narrow"><PageHeader title="Partner tools" back="/account" /><Empty title="No partner role" text="This account is not a kitchen, rider, desk or college account." /></div>;
  return (
    <div className="page partner">
      <div className="container">
        <PageHeader title="Partner tools" sub={roles.map(titleCase).join(' · ')} back="/account"
          right={['kitchen', 'rider', 'desk', 'ops'].includes(tab) ? <input type="date" className="input input-date" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Service date" /> : undefined} />
        <div className="seg seg-scroll">
          {tabs.map((t) => <button key={t.id} className={tab === t.id ? 'on' : ''} onClick={() => setParams({ tab: t.id })}><t.icon size={16} /> {t.label}</button>)}
        </div>
        {tab === 'kitchen' && <KitchenTab date={date} />}
        {tab === 'rider' && <RiderTab date={date} />}
        {tab === 'desk' && <DeskTab date={date} />}
        {tab === 'college' && <CollegeTab />}
        {tab === 'ops' && <><CollegesOverview open={(id) => setParams({ tab: 'college', college: id })} /><OpsTab /><DispatchCard date={date} /><SwiggyOpsCards /></>}
      </div>
    </div>
  );
}

// ---------------- Kitchen ----------------
function KitchenTab({ date }: { date: string }) {
  const q = useQuery({ queryKey: ['sheets', date], queryFn: () => api.runSheets(date), refetchInterval: 30_000 });
  return (<>
    <SoldOutCard date={date} />
    {q.error ? <ErrorState error={q.error} retry={() => q.refetch()} />
      : q.isLoading ? <CardSkeletons n={2} />
      : !q.data?.length ? <Empty image={img('thali')} title="No run sheets for this date" text="Sheets arrive here when a run locks." />
      : <div className="grid-partner">{q.data.map((s) => <SheetCard key={s.batchKitchenId} s={s} />)}</div>}
  </>);
}

/** Ran out of something? Switch it off for that run; students see it greyed out as "Sold out". */
function SoldOutCard({ date }: { date: string }) {
  const toast = useToast();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['kitchenMenus', date], queryFn: () => api.kitchenMenus(date), refetchInterval: 60_000 });
  const runs = useMemo(() => {
    const m = new Map<string, { run: string; lockAt: string; items: NonNullable<typeof q.data> }>();
    q.data?.forEach((r) => { if (!m.has(r.runId)) m.set(r.runId, { run: r.run, lockAt: r.lockAt, items: [] }); m.get(r.runId)!.items.push(r); });
    return [...m.entries()];
  }, [q.data]);
  const toggle = async (runId: string, itemId: string, name: string, soldOut: boolean) => {
    try { await api.setSoldOut(runId, itemId, soldOut); toast.ok(soldOut ? `${name} marked sold out` : `${name} is back on the menu`); qc.invalidateQueries({ queryKey: ['kitchenMenus'] }); }
    catch (e) { toast.error(e); }
  };
  if (!runs.length) return null;
  return (
    <section className="card">
      <h3><Ban size={18} /> Sold out?</h3>
      <p className="muted small">Switch a dish off for one run when you run out. Paid orders stay; new orders stop at once.</p>
      {runs.map(([runId, r]) => (
        <div key={runId} className="soldout-run">
          <b>{r.run}</b> <small className="muted">orders close {time(r.lockAt)}</small>
          {r.items.map((i) => (
            <label key={i.menuItemId} className="row-between toggle-row">
              <span>{i.item} <small className="muted">{i.kitchen}</small></span>
              <span className="row-gap"><small className={i.soldOut ? 'bad' : 'muted'}>{i.soldOut ? 'Sold out' : 'Available'}</small>
                <input type="checkbox" className="switch" aria-label={`${i.item} available on ${r.run}`} checked={!i.soldOut} onChange={(e) => toggle(runId, i.menuItemId, i.item, !e.target.checked)} /></span>
            </label>
          ))}
        </div>
      ))}
    </section>
  );
}

/** College code to share with students, and women's-hostel residents verified by the warden. */
function AccessCard({ campusId }: { campusId: string }) {
  const toast = useToast();
  const { roles } = useAuth();
  const code = useQuery({ queryKey: ['joinCode', campusId], queryFn: () => api.joinCode(campusId) });
  const canRotate = roles.includes('campus_admin' as never) || roles.includes('ops_admin' as never);
  const rotate = async () => {
    if (!confirm('Make a new college code? The old code stops working for new sign-ups; students who already joined are not affected.')) return;
    try { await api.rotateJoinCode(campusId); code.refetch(); toast.ok('New college code ready. Share it on the notice board.'); } catch (e) { toast.error(e); }
  };
  return (
    <section className="card">
      <h3><KeyRound size={18} /> Who can use Bell</h3>
      {code.data?.emailDomains.length ? (
        <p className="muted small"><ShieldCheck size={14} /> Students and staff join by verifying their college email: {code.data.emailDomains.map((d) => '@' + d).join(', ')}. No approval needed from you. Ask Bell ops to change these domains.</p>
      ) : null}
      <p className="muted small">{code.data?.emailDomains.length ? 'Backup college code, for anyone without a college email yet:' : 'New users need this college code to join. Post it on hostel notice boards and class groups.'}</p>
      <p className="row-between"><b className="mono bag-code">{code.data?.joinCode ?? (code.isLoading ? '…' : 'No code set')}</b>
        {canRotate && <button className="btn btn-outline btn-sm" onClick={rotate}><RefreshCw size={15} /> New code</button>}</p>
      <p className="muted small">Women's hostel: the Swiggy delivery partner leaves sealed bags at the entrance desk; the warden keeps them safe and hands each one over against its bag code.</p>
    </section>
  );
}
function SheetCard({ s }: { s: RunSheet }) {
  const toast = useToast();
  const qc = useQueryClient();
  const now = useNow(15_000);
  const [busy, setBusy] = useState(false);
  const canPack = !!s.sheet && ['sheet_sent', 'late'].includes(s.status);
  const bikes = s.sheet ? Math.ceil(s.sheet.orderCount / 8) : 0;
  const pack = async () => {
    setBusy(true);
    try {
      const r = await api.pack(s.batchKitchenId);
      if (r.late) toast.error(new Error(`Packed ${r.packages} packages, after the pack-by time.`));
      else toast.ok(s.lane === 'L2' ? `Packed ${r.packages} packages. Swiggy's partner is on the way.` : `Packed ${r.packages} packages on time`);
      qc.invalidateQueries({ queryKey: ['sheets'] });
    } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  const late = new Date(s.packBy).getTime() < now && canPack;
  return (
    <article className="card pcard">
      <div className="pcard-head">
        <Img src={kitchenImage(s.kitchen)} alt="" className="pcard-thumb" />
        <div className="grow"><b>{s.run}</b><small className="block muted">{s.kitchen} → {s.pickupPoint}</small></div>
        <StatusPill s={s.status} />
      </div>
      <div className="pcard-times">
        <span className={late ? 'bad' : ''}>Pack by <b>{time(s.packBy)}</b>{canPack && ` · ${late ? 'late' : countdown(s.packBy, now)}`}</span>
        <span>Ready <b>{time(s.readyAt)}</b></span>
      </div>
      {s.sheet ? (<>
        <ul className="kds">
          {s.sheet.lines.map((l) => (
            <li key={l.item}><Img src={dishImage(l.item)} alt="" /><span className="grow">{l.item}<TempTag t={l.temperature} /></span><b>×{l.quantity}</b></li>
          ))}
        </ul>
        <details className="bags-detail"><summary>{s.sheet.orderCount} bags · sheet v{s.sheet.version}</summary><div className="bag-chips">{s.sheet.bagCodes.map((b) => <span key={b} className="mono">{b}</span>)}</div></details>
        {s.lane === 'L2' && (
          <p className="handoff"><Truck size={16} /> <span>Seal each order in your usual packaging and stick its bag code on top. <b>{bikes} Swiggy partner{bikes > 1 ? 's' : ''}</b> collect{bikes > 1 ? '' : 's'} at {time(s.packBy)} (up to 8 bags each). No crates, nothing to return.</span></p>
        )}
        {canPack && <button className="btn btn-block" onClick={pack} disabled={busy}>{busy ? <Spinner /> : 'Packed, sealed and stickered'}</button>}
      </>) : <p className="muted small">The sheet appears when the run locks at {time(s.lockAt)}.</p>}
    </article>
  );
}

// ---------------- Delivery (stand-in for Swiggy's delivery app) ----------------
/**
 * In production Swiggy's own delivery partners take these jobs in Swiggy's app, and Swiggy tells
 * Bell what happened over the signed dispatch webhook. This tab plays that app for the seeded
 * riders on a development server, and lets ops see every job.
 */
function RiderTab({ date }: { date: string }) {
  const q = useQuery({ queryKey: ['trips', date], queryFn: () => api.riderAssignments(date), refetchInterval: 30_000 });
  const toast = useToast();
  const qc = useQueryClient();
  const act = async (fn: () => Promise<unknown>, msg: string) => { try { await fn(); toast.ok(msg); qc.invalidateQueries({ queryKey: ['trips'] }); } catch (e) { toast.error(e); } };
  if (q.error) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  if (q.isLoading) return <CardSkeletons n={2} />;
  return (<>
    <p className="notice small"><Truck size={15} /> Bell's hostel runs ride Swiggy's existing fleet: one bike job per kitchen and desk, at most 8 sealed bags. In production Swiggy's delivery partners do this in Swiggy's app; here it stands in for them.</p>
    {!q.data?.length ? <Empty image={img('chai')} title="No delivery jobs on this date" text="Jobs are booked with Swiggy when a run locks." />
      : <div className="grid-partner">{q.data.map((a) => (
        <article key={a.assignmentId} className="card pcard">
          <div className="pcard-head"><div className="grow"><b>{a.run}</b><small className="block muted">Bike · {a.orderCount} bag{a.orderCount === 1 ? '' : 's'}{a.dispatch.riderName ? ` · ${a.dispatch.riderName}` : ''}</small></div><StatusPill s={a.batchStatus} /></div>
          <div className="route">
            <div><Img src={kitchenImage(a.kitchen.name)} alt="" /><b>{a.kitchen.name}</b><small>Pick up by {time(a.pickUpBy)}</small></div>
            <ArrowRight size={20} className="muted" />
            <div><Img src={img('thali')} alt="" /><b>{a.deliverTo}</b><small>At desk by {time(a.atDeskBy)}</small></div>
          </div>
          {a.bagCodes.length > 0 && <div className="bag-chips">{a.bagCodes.map((c) => <span key={c} className="mono">{c}</span>)}</div>}
          <p className="muted small">{a.dispatch.sentAt ? <>Swiggy job <span className="mono">{a.dispatch.ref ?? a.assignmentId.slice(0, 8)}</span> · requested {time(a.dispatch.sentAt)}</> : 'Not sent to Swiggy yet'}</p>
          <div className="row-gap">
            {a.departedAt ? <span className="pill pill-ok">Picked up {time(a.departedAt)}</span>
              : <button className="btn grow" onClick={() => act(() => api.pickup(a.assignmentId), 'Picked up. Students were told you are on the way.')}>Picked up from kitchen</button>}
            {a.departedAt && !a.arrivedAt && <button className="btn grow" onClick={() => act(() => api.delivered(a.assignmentId, `${location.origin}/img/food/thali.jpg`), 'Delivered at the desk with photo')}><Camera size={16} /> Delivered at desk</button>}
            {a.arrivedAt && <span className="pill pill-ok">At desk {time(a.arrivedAt)}</span>}
            {a.arrivedAt && <button className="btn btn-outline grow" onClick={() => act(() => api.leaveDesk(a.assignmentId), 'Marked as left the desk')}>Left the desk</button>}
          </div>
        </article>
      ))}</div>}
  </>);
}

/** Ops: every Swiggy dispatch job today, and where each one is. */
function DispatchCard({ date }: { date: string }) {
  const q = useQuery({ queryKey: ['trips', date], queryFn: () => api.riderAssignments(date), refetchInterval: 30_000 });
  const jobs = q.data ?? [];
  const state = (a: (typeof jobs)[number]) => a.arrivedAt ? 'At desk' : a.departedAt ? 'On the way' : a.dispatch.riderName ? 'Partner assigned' : a.dispatch.sentAt ? 'Requested' : 'Not sent';
  return (
    <section className="card span-2">
      <h3><Truck size={18} /> Swiggy dispatch</h3>
      <p className="muted small">Bike jobs Bell asked Swiggy's fleet for (at lock, over the signed platform API), and the events Swiggy sent back. Nothing here goes through MCP.</p>
      {q.isLoading ? <CardSkeletons n={1} /> : !jobs.length ? <p className="muted small">No jobs on this date.</p> : (
        <div className="table-scroll"><table className="ops-table dispatch-table">
          <thead><tr><th>Run</th><th>Kitchen → desk</th><th>Bags</th><th>Swiggy job</th><th>Partner</th><th>Status</th></tr></thead>
          <tbody>{jobs.map((a) => (
            <tr key={a.assignmentId}><td>{a.run}</td><td>{a.kitchen.name} → {a.deliverTo}</td><td>{a.orderCount}</td>
              <td className="mono small">{a.dispatch.ref ?? '—'}</td><td>{a.dispatch.riderName ?? '—'}</td><td>{state(a)}</td></tr>
          ))}</tbody>
        </table></div>
      )}
    </section>
  );
}

// ---------------- Desk ----------------
function DeskTab({ date }: { date: string }) {
  const q = useQuery({ queryKey: ['desk', date], queryFn: () => api.deskBatches(date), refetchInterval: 30_000 });
  const [sel, setSel] = useState<DeskBatch | null>(null);
  if (q.error) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  if (q.isLoading) return <CardSkeletons n={2} />;
  if (!q.data?.length) return <Empty image={img('idli')} title="No deliveries on this date" />;
  return (
    <div className="grid-partner">
      {q.data.map((b) => (
        <button key={b.batchId} className={`card pcard pcard-btn ${sel?.batchId === b.batchId ? 'on' : ''}`} onClick={() => setSel(b)}>
          <div className="pcard-head"><div className="grow"><b>{b.run}</b><small className="block muted">{b.pickupPoint}</small></div>{b.arrivedAt ? <span className="pill pill-ok">Arrived {time(b.arrivedAt)}</span> : <span className="pill pill-muted">Expected</span>}</div>
          <div className="pcard-times"><span>Ready <b>{time(b.readyAt)}–{time(b.windowEndAt)}</b></span>{b.readySentAt && <span className="ok">“Ready” sent</span>}</div>
        </button>
      ))}
      <Sheet open={!!sel} onClose={() => setSel(null)} title={sel ? `${sel.run} · ${sel.pickupPoint}` : ''}>{sel && <DeskBatchDetail b={sel} date={date} />}</Sheet>
    </div>
  );
}
function DeskBatchDetail({ b }: { b: DeskBatch; date: string }) {
  const toast = useToast();
  const qc = useQueryClient();
  const bags = useQuery({ queryKey: ['bags', b.batchId], queryFn: () => api.deskBags(b.batchId), refetchInterval: 20_000 });
  const [busy, setBusy] = useState<string | null>(null);

  const confirm = async (assignmentId: string) => {
    setBusy(assignmentId);
    try {
      const r = await api.arrival(b.batchId, { vehicleAssignmentId: assignmentId });
      if (r.alreadyArrived) toast.ok('Already confirmed');
      else if (r.credited) toast.error(new Error(`Took ${r.foodAgeMinutes} minutes from packing; ${r.credited} students got ₹20 credit.`));
      else toast.ok(`${r.packages} bags in${r.foodAgeMinutes !== null ? ` (${r.foodAgeMinutes} min from the kitchen)` : ''}. ${r.readySent ? `“Ready” sent to ${r.readySent}.` : '“Ready” goes out at the ready time.'}`);
      qc.invalidateQueries({ queryKey: ['bags', b.batchId] }); qc.invalidateQueries({ queryKey: ['desk'] });
    } catch (e) { toast.error(e); } finally { setBusy(null); }
  };

  return (<>
    {bags.data && (<>
      <div className="chips-row">{Object.entries(bags.data.counts).map(([k, v]) => <span key={k} className="chip">{titleCase(k)}: <b>{v}</b></span>)}</div>
      <div className="bag-grid">{bags.data.bags.map((x) => <span key={x.bagCode} className={`bag-cell st-${x.status}`} title={titleCase(x.status)}>{x.bagCode}</span>)}</div>
    </>)}
    {b.deliveries.length > 0 && (<>
      <h3 className="section-title"><PackageCheck size={18} /> Swiggy drops</h3>
      <p className="muted small">The Swiggy partner leaves the sealed bags here and takes a photo. Confirm a drop if their app could not (no signal at the gate).</p>
      <ul className="drops">
        {b.deliveries.map((d) => (
          <li key={d.assignmentId}>
            <span className="grow"><b>{d.kitchen}</b><small className="block muted">{d.bags} bag{d.bags === 1 ? '' : 's'}{d.riderName ? ` · ${d.riderName}` : ''} · {d.arrivedAt ? `dropped ${time(d.arrivedAt)}` : d.departedAt ? `on the way since ${time(d.departedAt)}` : 'not picked up yet'}</small></span>
            {d.arrivedAt ? <span className="pill pill-ok">In</span>
              : <button className="btn btn-sm" disabled={!d.departedAt || busy === d.assignmentId} onClick={() => confirm(d.assignmentId)}>{busy === d.assignmentId ? <Spinner /> : 'Confirm drop'}</button>}
          </li>
        ))}
      </ul>
    </>)}
  </>);
}

// ---------------- College ----------------
function CollegeTab() {
  const { me, roles } = useAuth();
  const campuses = useQuery({ queryKey: ['campuses'], queryFn: api.campuses });
  // Ops open a college from the Colleges table (?college=<id>).
  const [params] = useSearchParams();
  const [cid, setCid] = useState<string | undefined>(params.get('college') ?? undefined);
  const campusId = cid ?? me?.campus?.id ?? campuses.data?.[0]?.id;
  const month = istDate().slice(0, 7);
  const today = istDate();
  const toast = useToast();
  const qc = useQueryClient();
  const profile = useQuery({ queryKey: ['campus', campusId], queryFn: () => api.campus(campusId!), enabled: !!campusId });
  const monthly = useQuery({ queryKey: ['monthly', campusId, month], queryFn: () => api.monthly(campusId!, month), enabled: !!campusId });
  const onTime = useQuery({ queryKey: ['ontime', campusId], queryFn: () => api.onTime(campusId!), enabled: !!campusId });
  const density = useQuery({ queryKey: ['density', campusId], queryFn: () => api.density(campusId!), enabled: !!campusId });
  const runs = useQuery({ queryKey: ['adminRuns', campusId, today], queryFn: () => api.adminRuns(campusId!, today), enabled: !!campusId });
  const schedules = useQuery({ queryKey: ['schedules', campusId], queryFn: () => api.schedules(campusId!), enabled: !!campusId });
  const payouts = useQuery({ queryKey: ['payouts', campusId, month], queryFn: () => api.payouts(campusId!, month), enabled: !!campusId });
  const waste = useQuery({ queryKey: ['waste', campusId, today], queryFn: () => api.waste(campusId!, today), enabled: !!campusId });
  const [cancel, setCancel] = useState<{ id: string; name: string } | null>(null);
  const [reason, setReason] = useState('');
  const [bag, setBag] = useState('');
  const trace = useQuery({ queryKey: ['trace', bag], queryFn: () => api.traceBag(bag), enabled: false, retry: false });

  const setLane = async (lane: Lane, enabled: boolean) => {
    try { await api.setLane(campusId!, lane, enabled); toast.ok(`${LANE_SHORT[lane]} ${enabled ? 'on' : 'paused'} from the next run`); qc.invalidateQueries({ queryKey: ['campus'] }); } catch (e) { toast.error(e); }
  };
  const doCancel = async () => {
    if (!cancel) return;
    try { const r = await api.cancelRun(cancel.id, reason); toast.ok(`Run cancelled; ${r.refundedOrders} orders refunded`); setCancel(null); setReason(''); qc.invalidateQueries({ queryKey: ['adminRuns'] }); } catch (e) { toast.error(e); }
  };
  const toggleSchedule = async (id: string, active: boolean) => {
    try { await api.updateSchedule(campusId!, id, { active }); qc.invalidateQueries({ queryKey: ['schedules'] }); toast.ok(active ? 'Schedule resumed' : 'Schedule paused'); } catch (e) { toast.error(e); }
  };

  const m = monthly.data;
  return (<>
    {(campuses.data?.length ?? 0) > 1 && (
      <div className="chips-row">{campuses.data!.map((c) => <button key={c.id} className={`chip chip-btn ${c.id === campusId ? 'on' : ''}`} onClick={() => setCid(c.id)}>{c.name}</button>)}</div>
    )}
    <section className="kpis">
      {m ? (<>
        <div className="kpi"><small>Delivered this month</small><b>{m.delivered}</b><span>{m.people} people · {m.group_orders} group orders</span></div>
        <div className="kpi"><small>Ready in window</small><b>{m.onTime.pct ?? '—'}%</b><span>{m.onTime.ready_in_window}/{m.onTime.batches} hostel batches</span></div>
        <div className="kpi"><small>Food sold</small><b>{rupees(m.food_paise)}</b><span>avg basket {rupees(m.avg_basket_paise)}</span></div>
        <div className="kpi"><small>Food age</small><b>{m.foodAge.avg_minutes ?? '—'}<em> min</em></b><span>{m.foodAge.over_limit} of {m.foodAge.deliveries} drops over 45 min</span></div>
        <div className="kpi"><small>Last-Bite</small><b>{m.last_bite}</b><span>{m.refunded} refunded</span></div>
        <div className="kpi"><small>Hostel fund</small><b>{rupees(m.payouts.hostelFundPaise)}</b><span>attendants {rupees(m.payouts.attendantPaise)}</span></div>
      </>) : <CardSkeletons n={1} />}
    </section>

    <div className="grid-partner">
      {campusId && <AccessCard campusId={campusId} />}
      {campusId && (roles.includes('campus_admin') || roles.includes('ops_admin')) && <MessMenuCard campusId={campusId} />}
      <section className="card">
        <h3><Power size={18} /> Services</h3>
        <p className="muted small">Pausing takes effect from the next run.</p>
        {profile.data?.lanes.map((l) => (
          <label key={l.lane} className="row-between toggle-row"><span><b>{LANE_SHORT[l.lane]}</b> <small className="muted">{l.lane}</small></span>
            <input type="checkbox" className="switch" checked={l.enabled} onChange={(e) => setLane(l.lane, e.target.checked)} /></label>
        ))}
      </section>

      <section className="card">
        <h3>Today's runs</h3>
        {runs.data?.length ? runs.data.map((r) => (
          <div key={r.run.id} className="ledger-row">
            <span className="grow"><b>{r.run.name}</b><small className="block muted">{time(r.run.ready_at)} · {r.statuses.reduce((a, s) => a + s.n, 0)} orders · {titleCase(r.run.status)}</small></span>
            {!['closed', 'cancelled'].includes(r.run.status) && <button className="btn btn-sm btn-ghost bad" onClick={() => setCancel({ id: r.run.id, name: r.run.name })}>Cancel</button>}
          </div>
        )) : <p className="muted small">No runs today.</p>}
      </section>

      <section className="card">
        <h3>Kitchen on-time (hostel runs)</h3>
        {onTime.data?.map((k) => (
          <div key={k.kitchen} className="bar-row">
            <span className="bar-label">{k.kitchen}</span>
            <span className="bar"><span style={{ width: `${k.onTimePct ?? 0}%` }} className={(k.onTimePct ?? 0) < 90 ? 'bar-warn' : ''} /></span>
            <b>{k.onTimePct ?? '—'}%</b>
          </div>
        ))}
      </section>

      <section className="card">
        <h3>Pickup point demand</h3>
        {density.data?.slice(0, 8).map((p) => (
          <div key={p.id} className="ledger-row"><span className="grow"><b>{p.name}</b><small className="block muted">{p.orders} orders · {p.ordersPerRun}/run{p.proposal ? ` · ${p.proposal}` : ''}</small></span>{p.proposal && <TriangleAlert size={16} className="warn" />}</div>
        ))}
      </section>

      <section className="card">
        <h3>Run schedules</h3>
        {schedules.data?.map((s) => (
          <label key={s.id} className="row-between toggle-row"><span><b>{s.name}</b><small className="block muted">{LANE_SHORT[s.lane]} · {s.readyTime.slice(0, 5)} · {s.capacity} places{s.examOnly ? ' · exams' : ''}</small></span>
            <input type="checkbox" className="switch" checked={s.active} onChange={(e) => toggleSchedule(s.id, e.target.checked)} /></label>
        ))}
      </section>

      <section className="card">
        <h3>Desk payouts · {month}</h3>
        {payouts.data?.length ? payouts.data.map((p) => <div key={p.pickup_point} className="ledger-row"><span className="grow"><b>{p.pickup_point}</b><small className="block muted">{p.attendants ?? '—'} · {p.orders} orders</small></span><b>{rupees(p.payout_paise)}</b></div>) : <p className="muted small">No payouts yet.</p>}
        <h3 style={{ marginTop: 16 }}>Waste today</h3>
        {waste.data?.map((w) => <div key={w.run} className="ledger-row"><span className="grow"><b>{w.run}</b><small className="block muted">{w.delivered} delivered · {w.last_bite_listed} Last-Bite · {w.last_bite_sold} sold</small></span><b className={w.wasted ? 'bad' : ''}>{w.wasted} wasted</b></div>)}
      </section>

      <section className="card span-2">
        <h3><Search size={18} /> Trace a bag</h3>
        <form className="row-gap" onSubmit={(e) => { e.preventDefault(); if (bag.trim()) trace.refetch(); }}>
          <input className="input mono grow" value={bag} onChange={(e) => setBag(e.target.value.toUpperCase().trim())} placeholder="Bag code" aria-label="Bag code" />
          <button className="btn" disabled={!bag || trace.isFetching}>{trace.isFetching ? <Spinner /> : 'Trace'}</button>
        </form>
        {trace.error && <p className="bad small">{(trace.error as Error).message}</p>}
        {trace.data && (<>
          <p className="small"><b>{trace.data.order.kitchen}</b> → {trace.data.order.pickup_point} · {trace.data.order.run} · <StatusPill s={trace.data.order.status} /></p>
          <ol className="trace">{trace.data.events.map((e, i) => <li key={i}><b>{titleCase(e.type)}</b><small>{dateTime(e.occurred_at)}{e.actor ? ` · ${e.actor}` : ''}</small></li>)}</ol>
        </>)}
      </section>
    </div>

    <Sheet open={!!cancel} onClose={() => setCancel(null)} title={`Cancel ${cancel?.name ?? ''}?`}
      footer={<button className="btn btn-block btn-danger" disabled={reason.trim().length < 3} onClick={doCancel}>Cancel run and refund everyone</button>}>
      <p className="muted">Every paid order on this run is refunded and used credit is returned. This cannot be undone.</p>
      <label className="label" htmlFor="reason">Reason (shown to students)</label>
      <input id="reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Heavy rain on campus" maxLength={200} />
    </Sheet>
  </>);
}

// ---------------- Mess menu ----------------
const MEAL_ORDER = { breakfast: 0, lunch: 1, dinner: 2 } as const;
const sortDays = (d: MessMenuDay[]) => [...d].sort((a, b) => a.menuDate.localeCompare(b.menuDate) || MEAL_ORDER[a.meal] - MEAL_ORDER[b.meal]);

/** Shrinks a photo in the browser (longest side 1600 px, JPEG) so it uploads fast and fits the API limit. */
async function shrinkPhoto(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const im = await new Promise<HTMLImageElement>((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => bad(new Error('That file is not a photo we can open.')); i.src = url; });
    const k = Math.min(1, 1600 / Math.max(im.width, im.height));
    const c = document.createElement('canvas');
    c.width = Math.round(im.width * k); c.height = Math.round(im.height * k);
    c.getContext('2d')!.drawImage(im, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.85).split(',')[1];
  } finally { URL.revokeObjectURL(url); }
}

/**
 * The next two weeks of mess menus, which tune how much each run expects.
 * "Read a photo" asks a free AI model (OpenRouter) to fill the table from a photo of the notice board; it works
 * through Bell's MCP server (preview_mess_menu, menu_factor_hint) as this admin, and only
 * fills this form. Nothing is saved until the admin checks it and taps Save.
 */
function MessMenuCard({ campusId }: { campusId: string }) {
  const toast = useToast();
  const qc = useQueryClient();
  const menu = useQuery({ queryKey: ['messMenu', campusId], queryFn: () => api.messMenu(campusId) });
  const [draft, setDraft] = useState<(MessMenuDay & { note?: string; source?: string })[] | null>(null);
  const [read, setRead] = useState<MenuPhotoResult | null>(null);
  const [busy, setBusy] = useState<'photo' | 'save' | null>(null);
  useEffect(() => { setDraft(null); setRead(null); }, [campusId]);

  const rows: (MessMenuDay & { note?: string; source?: string })[] = draft ?? sortDays(menu.data?.days ?? []);
  const edit = (i: number, patch: Partial<MessMenuDay>) => setDraft(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const addRow = () => {
    const last = rows.at(-1);
    setDraft([...rows, { menuDate: last?.menuDate ?? istDate(), meal: 'dinner', dishes: '', menuFactor: 1 }]);
  };
  const readPhoto = async (file: File | undefined) => {
    if (!file) return;
    setBusy('photo');
    try {
      const r = await api.readMenuPhoto(campusId, await shrinkPhoto(file), 'image/jpeg');
      setRead(r);
      // Read rows replace the same date and meal; other rows stay.
      const key = (d: MessMenuDay) => `${d.menuDate}|${d.meal}`;
      const fromPhoto = new Map(r.days.map((d) => [key(d), d]));
      const kept = rows.filter((d) => !fromPhoto.has(key(d)));
      setDraft(sortDays([...kept, ...r.days.map((d) => ({ menuDate: d.menuDate, meal: d.meal, dishes: d.dishes, menuFactor: d.menuFactor, source: d.factorSource, note: d.warnings.join(' ') || undefined }))]));
      toast.ok(`Read ${r.days.length} meals. Check them, then save.`);
    } catch (e) { toast.error(e); } finally { setBusy(null); }
  };
  const save = async () => {
    const days = (draft ?? []).filter((d) => d.dishes.trim()).map(({ menuDate, meal, dishes, menuFactor }) => ({ menuDate, meal, dishes: dishes.trim(), menuFactor: Number(menuFactor) }));
    if (!days.length) return;
    setBusy('save');
    try {
      const r = await api.saveMessMenu(campusId, days);
      toast.ok(`Saved ${r.saved} meals. Runs from tomorrow use them.`);
      setDraft(null); setRead(null);
      qc.invalidateQueries({ queryKey: ['messMenu', campusId] });
    } catch (e) { toast.error(e); } finally { setBusy(null); }
  };

  return (
    <section className="card span-2 mess-menu">
      <div className="row-between">
        <h3><UtensilsCrossed size={18} /> Mess menu · next 2 weeks</h3>
        {menu.data?.canReadPhoto && (
          <label className={`btn btn-sm btn-ghost ${busy ? 'disabled' : ''}`}>
            {busy === 'photo' ? <Spinner /> : <Camera size={16} />} Read a photo
            <input type="file" accept="image/*" capture="environment" hidden disabled={!!busy} onChange={(e) => { readPhoto(e.target.files?.[0]); e.target.value = ''; }} />
          </label>
        )}
      </div>
      <p className="muted small">A heavy or disliked mess meal sends more students to Bell. The factor tells each run how much more (1.0 = a normal day); blank factors are learnt from past weeks.</p>
      {read && (
        <div className="notice small">
          {read.notes && <p>{read.notes}</p>}
          {read.problems.length > 0 && <p className="bad">{read.problems.join(' ')}</p>}
          <p className="muted">Filled by {read.models.map((m) => m.replace(/:free$/, '')).join(' → ')} through Bell MCP: {read.mcp.calls.map((c) => `${c.tool}${c.ok ? '' : ' (refused)'}`).join(', ')}. Nothing is saved until you tap Save.</p>
        </div>
      )}
      {menu.isLoading ? <CardSkeletons n={1} /> : (
        <div className="table-scroll">
          <table className="mess-table">
            <thead><tr><th>Date</th><th>Meal</th><th>Dishes</th><th>Factor</th></tr></thead>
            <tbody>
              {rows.map((d, i) => (
                <tr key={`${d.menuDate}-${d.meal}-${i}`}>
                  <td><input type="date" className="input input-sm" value={d.menuDate} onChange={(e) => edit(i, { menuDate: e.target.value })} aria-label="Date" /></td>
                  <td><select className="input input-sm" value={d.meal} onChange={(e) => edit(i, { meal: e.target.value as MessMenuDay['meal'] })} aria-label="Meal">
                    <option value="breakfast">Breakfast</option><option value="lunch">Lunch</option><option value="dinner">Dinner</option></select></td>
                  <td><input className="input input-sm" value={d.dishes} onChange={(e) => edit(i, { dishes: e.target.value })} placeholder="e.g. Chapati, kurma" aria-label="Dishes" maxLength={300} />
                    {d.note ? <small className="block warn">{d.note}</small> : null}</td>
                  <td><input type="number" className="input input-sm" min={0.5} max={2} step={0.05} value={d.menuFactor} onChange={(e) => edit(i, { menuFactor: Number(e.target.value) })} aria-label="Factor" />
                    {d.source === 'history' ? <small className="block muted">from history</small> : null}</td>
                </tr>
              ))}
              {!rows.length && <tr><td colSpan={4} className="muted small">No menu for the next two weeks yet.{menu.data?.canReadPhoto ? ' Read a photo of the notice board, or add rows.' : ' Add rows.'}</td></tr>}
            </tbody>
          </table>
        </div>
      )}
      <div className="row-gap" style={{ marginTop: 12 }}>
        <button className="btn btn-sm btn-ghost" onClick={addRow} disabled={!!busy}><Plus size={16} /> Add a meal</button>
        <span className="grow" />
        {draft && <button className="btn btn-sm btn-ghost" onClick={() => { setDraft(null); setRead(null); }} disabled={!!busy}>Discard</button>}
        <button className="btn btn-sm" onClick={save} disabled={!draft || !!busy}>{busy === 'save' ? <Spinner /> : 'Save menu'}</button>
      </div>
    </section>
  );
}

// ---------------- Ops ----------------
const RUN_STATE: [string, string][] = [['open', 'open'], ['locked', 'cooking'], ['dispatched', 'on the way'], ['at_handover', 'at desk'], ['closed', 'done'], ['scheduled', 'later'], ['cancelled', 'cancelled']];

/** Every college on Bell at a glance: how students join, members, orders, on-time and today's runs. */
function CollegesOverview({ open }: { open: (campusId: string) => void }) {
  const q = useQuery({ queryKey: ['opsColleges'], queryFn: api.opsColleges, refetchInterval: 60_000 });
  if (q.error) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  if (!q.data) return <CardSkeletons n={2} />;
  const { totals, colleges, month } = q.data;
  const monthName = new Date(`${month}-01T00:00:00+05:30`).toLocaleDateString('en-IN', { month: 'long' });
  return (
    <section className="card ops-colleges">
      <h3><Landmark size={18} /> Colleges on Bell</h3>
      <div className="kpis kpis-ops">
        <div className="kpi"><small>Colleges live</small><b>{totals.colleges}</b></div>
        <div className="kpi"><small>Members</small><b>{totals.members}</b><span>+{totals.newThisWeek} this week</span></div>
        <div className="kpi"><small>Orders in {monthName}</small><b>{totals.ordersThisMonth}</b><span>{rupees(totals.valueThisMonthPaise)}</span></div>
        <div className="kpi"><small>Ready on time</small><b>{totals.onTimePct == null ? '—' : `${totals.onTimePct}%`}</b><span>hostel runs, {monthName}</span></div>
      </div>
      <div className="table-scroll">
        <table className="ops-table">
          <thead><tr>
            <th>College</th><th>Joins with</th><th className="num">Members</th><th className="num">New (7 days)</th>
            <th className="num">Orders · {monthName}</th><th className="num">On time</th><th className="num">Last-Bite</th><th>Runs today</th>
          </tr></thead>
          <tbody>
            {colleges.map((c) => (
              <tr key={c.id} onClick={() => open(c.id)} tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') open(c.id); }} aria-label={`Open ${c.name}`}>
                <td><b>{c.name}</b><small className="block muted">{c.city}{c.active ? '' : ' · paused'}</small></td>
                <td>{c.joinWith === 'email' ? <>Email<small className="block muted">{c.emailDomains.map((d) => '@' + d).join(', ')}</small></> : c.joinWith === 'code' ? 'College code' : <span className="bad-text">Open (no check)</span>}</td>
                <td className="num"><b>{c.members.total}</b><small className="block muted" title="email · code · seeded or older">{c.members.byEmail} email · {c.members.byCode} code · {c.members.other} other</small></td>
                <td className="num">{c.members.newThisWeek}</td>
                <td className="num"><b>{c.ordersThisMonth}</b><small className="block muted">{rupees(c.valueThisMonthPaise)}</small></td>
                <td className="num">{c.onTimePct == null ? '—' : `${c.onTimePct}%`}</td>
                <td className="num">{c.lastBiteThisMonth}</td>
                <td>{RUN_STATE.filter(([k]) => c.runsToday[k]).map(([k, label]) => `${c.runsToday[k]} ${label}`).join(' · ') || <span className="muted">none</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted small">Counts only: no names, phones or emails. Tap a college to open its reports and controls.</p>
    </section>
  );
}

function OpsTab() {
  const toast = useToast();
  const qc = useQueryClient();
  const [last, setLast] = useState<Record<string, number> | null>(null);
  const [busy, setBusy] = useState(false);
  const tick = async () => {
    setBusy(true);
    try { setLast(await api.tick()); qc.invalidateQueries(); toast.ok('Scheduler ran'); } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  return (
    <section className="card ops">
      <h3><Cpu size={18} /> Scheduler</h3>
      <p className="muted">Runs every 30 seconds by itself. Run it now to move runs along: create, open, expire unpaid, lock, flag late kitchens, send “Ready”, reminders, Last-Bite and messages.</p>
      <button className="btn" onClick={tick} disabled={busy}>{busy ? <Spinner /> : <><RefreshCw size={18} /> Run scheduler now</>}</button>
      {last && <div className="kpis kpis-sm">{Object.entries(last).map(([k, v]) => <div key={k} className="kpi"><small>{titleCase(k)}</small><b>{v}</b></div>)}</div>}
    </section>
  );
}
