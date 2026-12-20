import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, MapPin, Wallet, Bell, ReceiptText, Users, Briefcase, Info, LogOut, PiggyBank, BellRing, CheckCircle2, Clock4, Gift, Pencil, Sparkles, Copy } from 'lucide-react';
import { CardSkeletons, Empty, ErrorState, Img, PageHeader, Sheet, Spinner } from '../components/ui';
import { api, mcpUrl } from '../lib/api';
import { SwiggyAccountCard } from '../components/swiggy';
import { img } from '../lib/images';
import { dateTime, initials, rupees, titleCase } from '../lib/format';
import { useAuth } from '../state/auth';
import { useToast } from '../state/toast';
import { useQueryClient } from '@tanstack/react-query';
import credits from '../data/image-credits.json';
import { host, setThemePref, type ThemePref } from '../integration/host';
import { Sun, Moon, MonitorSmartphone } from 'lucide-react';

export default function Account() {
  const { me, roles, isPartner, isOps, signOut } = useAuth();
  // Bell ops never order, so no savings, orders, credit or pickup point for them.
  const savings = useQuery({ queryKey: ['savings'], queryFn: api.savings, enabled: !isOps });
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const [join, setJoin] = useState(false);
  const [code, setCode] = useState('');
  const [edit, setEdit] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [theme, setTheme] = useState<ThemePref>(host.theme);
  const pickTheme = (t: ThemePref) => { setTheme(t); setThemePref(t); };

  const saveName = async () => {
    setBusy(true);
    try { qc.setQueryData(['me'], await api.updateMe({ name: name.trim() })); setEdit(false); toast.ok('Name updated'); } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  const s = savings.data;
  const rows = isOps ? [
    { to: '/partner?tab=ops', icon: Briefcase, label: 'Ops dashboard', sub: 'Every college on Bell' },
    { to: '/about', icon: Info, label: 'About and photo credits', sub: 'How Bell works' },
  ] : [
    { to: '/orders', icon: ReceiptText, label: 'Your orders', sub: 'Track, collect and see receipts' },
    { to: '/location', icon: MapPin, label: 'Pickup point', sub: me?.pickupPoint?.name ?? 'Not set' },
    { to: '/account/credits', icon: Wallet, label: 'Bell credit', sub: `Balance ${rupees(me?.creditBalancePaise)}` },
    { to: '/account/notifications', icon: Bell, label: 'Notifications', sub: 'Order updates and run alerts' },
    { onClick: () => setJoin(true), icon: Users, label: 'Join a group order', sub: 'Have a Bell Share code?' },
    ...(isPartner ? [{ to: '/partner', icon: Briefcase, label: 'Partner tools', sub: roles.map((r) => titleCase(r)).join(', ') }] : []),
    { to: '/about', icon: Info, label: 'About and photo credits', sub: 'How Bell works' },
  ];

  return (
    <div className="page narrow">
      <section className="profile">
        <div className="profile-avatar">{initials(me?.name ?? '')}</div>
        <div className="grow">
          <h1>{me?.name ?? ' '} <button className="icon-btn" aria-label="Edit name" onClick={() => { setName(me?.name ?? ''); setEdit(true); }}><Pencil size={16} /></button></h1>
          <p>+91 {me?.phone}{me?.type ? ` · ${titleCase(me.type)}` : ''}</p>
          <p className="muted small">{me?.campus?.name}{me?.verification.via === 'email' ? ' · verified college email' : ''}</p>
        </div>
      </section>

      {!isOps && <section className="stats">
        <div className="stat stat-green"><PiggyBank size={22} /><b>{s ? rupees(s.thisMonth.savedPaise) : '—'}</b><small>saved this month</small></div>
        <div className="stat"><ReceiptText size={22} /><b>{s ? s.allTime.orders : '—'}</b><small>orders so far</small></div>
        <div className="stat stat-orange"><Wallet size={22} /><b>{rupees(me?.creditBalancePaise)}</b><small>Bell credit</small></div>
      </section>}
      {s && s.allTime.onDemandFeesPaise > 0 && <p className="muted small center">You paid {rupees(s.allTime.feesPaidPaise)} in fees, against {rupees(s.allTime.onDemandFeesPaise)} for on-demand delivery.</p>}

      <nav className="card menu-list">
        {rows.map((r) => {
          const inner = <><span className="menu-icon"><r.icon size={20} /></span><span className="grow"><b>{r.label}</b><small>{r.sub}</small></span><ChevronRight size={18} className="muted" /></>;
          return 'to' in r && r.to ? <Link key={r.label} to={r.to} className="menu-row">{inner}</Link> : <button key={r.label} className="menu-row" onClick={(r as { onClick: () => void }).onClick}>{inner}</button>;
        })}
      </nav>

      <SwiggyAccountCard ops={isOps} />

      {!host.embedded && (
        <section className="card">
          <h3><Sparkles size={18} /> Use Bell from your AI assistant</h3>
          <p className="muted small">
            Add this address as a custom connector in an MCP-capable assistant (in Claude: Settings → Connectors → Add custom connector) and sign in with this phone.
            {isOps || isPartner ? ' It sees exactly what you see here, for your college only.' : ' It can find runs, check your cart and place orders after you confirm; you always pay here in Bell.'}
          </p>
          <div className="row-gap" style={{ marginTop: 10 }}>
            <input className="input mono grow" readOnly value={mcpUrl()} aria-label="Bell MCP server address" onFocus={(e) => e.target.select()} />
            <button className="btn btn-ghost" aria-label="Copy address" onClick={async () => { try { await navigator.clipboard.writeText(mcpUrl()); toast.ok('Copied'); } catch { toast.error(new Error('Copy failed: select the address and copy it')); } }}><Copy size={16} /></button>
          </div>
        </section>
      )}

      <section className="card">
        <h3>Appearance</h3>
        {host.embedded ? <p className="muted small">Bell follows {host.hostName}'s light or dark mode.</p> : (
          <div className="seg seg-sm" role="radiogroup" aria-label="Theme">
            {([['light', 'Light', Sun], ['dark', 'Dark', Moon], ['system', 'Device', MonitorSmartphone]] as const).map(([v, label, Icon]) => (
              <button key={v} role="radio" aria-checked={theme === v} className={theme === v ? 'on' : ''} onClick={() => pickTheme(v)}><Icon size={15} /> {label}</button>
            ))}
          </div>
        )}
      </section>

      {/* Inside the Swiggy app the session is Swiggy's: signing out of Swiggy signs out of Bell. */}
      {host.embedded
        ? <p className="fine center">Signed in with your {host.hostName} account.</p>
        : <button className="btn btn-outline btn-block" onClick={() => { signOut(); nav('/login', { replace: true }); }}><LogOut size={18} /> Log out</button>}

      <Sheet open={join} onClose={() => setJoin(false)} title="Join a group order"
        footer={<button className="btn btn-block btn-lg" disabled={code.trim().length < 6} onClick={() => { setJoin(false); nav(`/g/${code.trim().toUpperCase()}`); }}>Open group</button>}>
        <label className="label" htmlFor="gcode">Group code</label>
        <input id="gcode" className="input input-code" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="e.g. A9M62TMU" maxLength={12} autoFocus />
      </Sheet>
      <Sheet open={edit} onClose={() => setEdit(false)} title="Your name"
        footer={<button className="btn btn-block btn-lg" disabled={!name.trim() || busy} onClick={saveName}>{busy ? <Spinner /> : 'Save'}</button>}>
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} aria-label="Name" autoFocus />
      </Sheet>
    </div>
  );
}

const REASON: Record<string, string> = {
  late_kitchen: 'Kitchen was late', food_age: 'Took over 45 min to reach your desk', probe_out_of_range: 'Food arrived below temperature', missing_bag: 'Bag went missing', goodwill: 'Goodwill credit', redeemed: 'Used at checkout',
};
export function CreditsPage() {
  const q = useQuery({ queryKey: ['credits'], queryFn: api.credits });
  return (
    <div className="page narrow">
      <PageHeader title="Bell credit" back="/account" />
      <section className="credit-hero"><Gift size={28} /><div><small>Available balance</small><b>{rupees(q.data?.balancePaise)}</b><p>Applied at checkout automatically. Earned when something on our side goes wrong.</p></div></section>
      {q.error ? <ErrorState error={q.error} /> : q.isLoading ? <CardSkeletons n={2} /> : !q.data?.entries.length
        ? <Empty image={img('filter-coffee')} title="No credit yet" text="If a kitchen is late or your food arrives cold, we add credit here." />
        : <section className="card">{q.data.entries.map((e, i) => (
          <div key={i} className="ledger-row">
            <span className={`ledger-icon ${e.amountPaise > 0 ? 'ok' : ''}`}>{e.amountPaise > 0 ? <CheckCircle2 size={18} /> : <Wallet size={18} />}</span>
            <span className="grow"><b>{REASON[e.reason] ?? titleCase(e.reason)}</b><small className="block muted">{dateTime(e.at)}</small></span>
            <b className={e.amountPaise > 0 ? 'ok' : ''}>{e.amountPaise > 0 ? '+' : '−'}{rupees(Math.abs(e.amountPaise))}</b>
          </div>
        ))}</section>}
    </div>
  );
}

const NOTIF_ICON: Record<string, typeof Bell> = { run_open: BellRing, ready: CheckCircle2, reminder: Clock4, credit: Gift, order_confirmed: ReceiptText, late_kitchen: Clock4 };
export function NotificationsPage() {
  const q = useQuery({ queryKey: ['notifications'], queryFn: api.notifications });
  return (
    <div className="page narrow">
      <PageHeader title="Notifications" back="/account" />
      {q.error ? <ErrorState error={q.error} /> : q.isLoading ? <CardSkeletons n={3} /> : !q.data?.length
        ? <Empty image={img('chai')} title="All quiet" text="Run alerts and order updates will appear here." />
        : <section className="card">{q.data.map((n) => {
          const Icon = NOTIF_ICON[n.kind] ?? Bell;
          const body = <><span className="ledger-icon"><Icon size={18} /></span><span className="grow"><b>{n.body}</b><small className="block muted">{titleCase(n.kind)} · {dateTime(n.at)}</small></span></>;
          return n.orderId ? <Link key={n.id} to={`/orders/${n.orderId}`} className="ledger-row">{body}</Link> : <div key={n.id} className="ledger-row">{body}</div>;
        })}</section>}
    </div>
  );
}

export function AboutPage() {
  const list = Object.entries(credits as Record<string, { article: string; file: string; page: string; author: string; license: string; licenseUrl: string | null }>);
  return (
    <div className="page narrow">
      <PageHeader title="About Bell" back="/account" />
      <section className="card about">
        <h3>How Bell works</h3>
        <ol>
          <li><b>Order before the cut-off.</b> Each run has a fixed time and a few dishes from nearby kitchens.</li>
          <li><b>Pay only your share.</b> One trip carries everyone's food, so the fee is lower than on-demand delivery.</li>
          <li><b>Collect at a known place.</b> Your bag waits at your hostel desk, canteen shelf or counter, sealed and temperature-checked.</li>
          <li><b>Nothing wasted.</b> Bags not collected in 30 minutes go on sale at half price as Last-Bite.</li>
        </ol>
      </section>
      <h2 className="section-title">Photo credits</h2>
      <p className="muted small">Food photos are from Wikimedia Commons, used under the licences below. They illustrate dishes and may not show the exact food served.</p>
      <section className="credits-grid">
        {list.map(([slug, c]) => (
          <a key={slug} href={c.page} target="_blank" rel="noreferrer" className="credit">
            <Img src={img(slug)} alt={c.article} />
            <span><b>{c.article}</b><small>{c.author} · {c.license}</small></span>
          </a>
        ))}
      </section>
    </div>
  );
}
