import { useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, MapPin, Footprints, Bike, Share2, Copy, ScanLine, PartyPopper, Receipt } from 'lucide-react';
import { ErrorState, Img, PageHeader, QR, Sheet, Skeleton, StatusPill, TempTag, useNow } from '../components/ui';
import { ScanSheet } from '../components/payment';
import { api } from '../lib/api';
import { dishImage, kitchenImage } from '../lib/images';
import { countdown, dateTime, rupees, time, titleCase } from '../lib/format';
import { useToast } from '../state/toast';
import { canNativeShare, shareText } from '../integration/host';
import type { DelegateCode, OrderView } from '../lib/types';

const FLOW = ['open', 'locked', 'packed', 'in_transit', 'at_handover', 'collected'] as const;

function headline(o: OrderView, now: number): { title: string; sub: string; tone: string } {
  const at = o.pickupPoint.name;
  switch (o.status) {
    case 'pending_payment': return { title: 'Waiting for payment', sub: 'We will confirm your order as soon as the payment arrives.', tone: 'muted' };
    case 'open': return { title: 'Order confirmed', sub: `Kitchen starts at ${time(o.run.orderBy)} (in ${countdown(o.run.orderBy, now)}). Ready at ${at} from ${time(o.run.readyAt)}.`, tone: 'brand' };
    case 'locked': return { title: 'Being prepared', sub: `Your food will be at ${at} from ${time(o.run.readyAt)}.`, tone: 'brand' };
    case 'packed': return { title: 'Packed and sealed', sub: `The rider picks it up next. Ready at ${at} from ${time(o.run.readyAt)}.`, tone: 'brand' };
    case 'in_transit': return { title: 'On the way', sub: `Arriving at ${at} before ${time(o.run.readyAt)}.`, tone: 'brand' };
    case 'at_handover': return { title: 'Ready to collect', sub: `Your bag is at ${at}. Collect by ${time(o.run.windowEndAt)}.`, tone: 'ok' };
    case 'collected': return { title: 'Enjoy your meal!', sub: `Collected ${dateTime(o.collectedAt)}${o.collectedBySomeoneElse ? ' by a friend' : ''}.`, tone: 'ok' };
    case 'last_bite': return { title: 'Moved to Last-Bite', sub: 'The bag was not collected in time and went on sale.', tone: 'warn' };
    case 'refunded': return { title: 'Refunded', sub: 'This order was refunded.', tone: 'bad' };
    case 'expired': return { title: 'Order expired', sub: 'Payment did not arrive before the cut-off. You were not charged.', tone: 'bad' };
  }
}

export default function OrderDetail() {
  const { id = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const toast = useToast();
  const qc = useQueryClient();
  const now = useNow(15_000);
  const [celebrate, setCelebrate] = useState(params.get('placed') === '1');
  const [scan, setScan] = useState(false);
  const [delegate, setDelegate] = useState<DelegateCode | null>(null);
  const order = useQuery({
    queryKey: ['order', id], queryFn: () => api.order(id),
    refetchInterval: (q) => (q.state.data?.status === 'pending_payment' ? 2000 : 20_000),
  });

  useEffect(() => {
    if (!celebrate) return;
    const t = setTimeout(() => { setCelebrate(false); params.delete('placed'); setParams(params, { replace: true }); }, 2400);
    return () => clearTimeout(t);
  }, [celebrate]); // eslint-disable-line react-hooks/exhaustive-deps

  if (order.error) return <div className="page narrow"><PageHeader title="Order" back="/orders" /><ErrorState error={order.error} retry={() => order.refetch()} /></div>;
  const o = order.data;
  if (!o) return <div className="page narrow"><PageHeader title="Order" back="/orders" /><Skeleton h={140} r={16} /><Skeleton h={260} r={16} /></div>;

  const h = headline(o, now);
  const step = FLOW.indexOf(o.status as (typeof FLOW)[number]);
  const canCollect = o.status === 'at_handover';
  const active = ['open', 'locked', 'packed', 'in_transit', 'at_handover'].includes(o.status);
  const r = o.receipt;

  const refresh = () => { qc.invalidateQueries({ queryKey: ['order', id] }); qc.invalidateQueries({ queryKey: ['orders'] }); };
  const collect = async (code: string) => {
    try { await api.collect(code); setScan(false); toast.ok('Collected. Enjoy your meal!'); refresh(); } catch (e) { toast.error(e); }
  };
  const makeDelegate = async () => { try { setDelegate(await api.delegate(o.id)); } catch (e) { toast.error(e); } };
  const leaving = async (mode: 'walk' | 'bike') => {
    try { const x = await api.leavingNow(o.id, mode); toast.ok(`Got it. The kitchen will have it ready when you arrive around ${time(x.expectedArrivalAt)}.`); refresh(); } catch (e) { toast.error(e); }
  };
  const message = delegate ? `Please collect my Bell order at ${o.pickupPoint.name}. Bag ${delegate.bagCode}, code ${delegate.delegateCode}. Valid until ${time(delegate.validUntil)}.` : '';
  const share = async () => {
    if (await shareText({ text: message }) === 'copied') toast.ok('Copied. Paste it to your friend.');
  };

  return (
    <div className="page narrow order-page">
      <PageHeader title={o.kitchen.name} sub={`${o.run.name} · ${o.pickupPoint.name}`} back="/orders" />

      <section className={`card status-hero tone-${h.tone}`}>
        <div className="row-between"><h2>{h.title}</h2><StatusPill s={o.status} /></div>
        <p>{h.sub}</p>
        {step >= 0 && (
          <ol className="timeline">
            {['Confirmed', 'Preparing', 'Packed', 'On the way', 'At pickup', 'Collected'].map((label, i) => (
              <li key={label} className={i < step ? 'done' : i === step ? 'now' : ''}>
                <span className="tl-dot">{i <= step ? <Check size={12} strokeWidth={3} /> : null}</span>
                <span className="tl-label">{label}</span>
                <span className="tl-time">{i === 0 ? time(r.paidAt) : i === 1 ? time(o.run.orderBy) : i === 4 ? time(o.run.readyAt) : i === 5 && o.collectedAt ? time(o.collectedAt) : ''}</span>
              </li>
            ))}
          </ol>
        )}
      </section>

      {(active || o.status === 'collected') && (
        <section className="card bag-pass">
          <div className="bag-pass-qr"><QR value={o.bagCode} /></div>
          <div className="bag-pass-info">
            <small>Bag code</small>
            <b className="mono bag-code">{o.bagCode}</b>
            <p><MapPin size={14} /> {o.pickupPoint.name}</p>
            <p className="muted small">Ready {time(o.run.readyAt)}–{time(o.run.windowEndAt)}. The bag shows only this code, never your name.</p>
          </div>
          {active && (
            <div className="bag-pass-actions">
              <button className="btn" disabled={!canCollect} onClick={() => setScan(true)}><ScanLine size={18} /> {canCollect ? 'Collect my bag' : 'Collect when ready'}</button>
              <button className="btn btn-outline" onClick={makeDelegate}><Share2 size={18} /> Friend collects</button>
            </div>
          )}
        </section>
      )}

      {o.lane === 'L3' && ['open', 'locked'].includes(o.status) && (
        <section className="card">
          <h3>Heading to the restaurant?</h3>
          {o.expectedArrivalAt ? <p className="muted">You left at {time(o.leavingAt)}. Expected at the counter around {time(o.expectedArrivalAt)}.</p> : <>
            <p className="muted">Tap when you leave so the kitchen finishes your food as you arrive.</p>
            <div className="row-gap"><button className="btn btn-outline grow" onClick={() => leaving('walk')}><Footprints size={18} /> Walking</button><button className="btn btn-outline grow" onClick={() => leaving('bike')}><Bike size={18} /> By bike</button></div>
          </>}
        </section>
      )}

      <section className="card">
        <h3>Your items</h3>
        {o.items.map((i) => (
          <div className="cart-line" key={i.name}>
            <Img src={dishImage(i.name)} alt="" className="cart-thumb" />
            <div className="grow"><b>{i.name}</b><small className="block muted">{i.quantity} × {rupees(i.unitPricePaise)}</small></div>
            <span className="cart-line-price">{rupees(i.unitPricePaise * i.quantity)}</span>
          </div>
        ))}
        {o.packages.length > 0 && <div className="packages">{o.packages.map((p) => <span key={p.label} className="chip"><TempTag t={p.temperature} /> <span className="mono">{p.label}</span> · {p.status.replace(/_/g, ' ')}</span>)}</div>}
      </section>

      <section className="card bill">
        <h3><Receipt size={18} /> Receipt</h3>
        <div><span>Item total</span><span>{rupees(r.foodPaise)}</span></div>
        <div><span>Bell fee</span><span>{r.feePaise ? rupees(r.feePaise) : <b className="ok">FREE</b>}</span></div>
        {r.creditUsedPaise > 0 && <div className="ok"><span>Bell credit</span><span>−{rupees(r.creditUsedPaise)}</span></div>}
        <div className="bill-total"><span>Paid{r.payment ? ` · ${r.payment === 'mock' ? 'UPI' : titleCase(r.payment)}` : ''}</span><span>{rupees(r.totalPaise)}</span></div>
        <p className="muted small">{r.paidAt ? `Paid ${dateTime(r.paidAt)}` : 'Not paid yet'}{o.groupOrder ? ` · group order${o.isHost ? ' (host)' : ''}` : ''}</p>
        {r.refunds.map((x, i) => <div key={i} className="savings savings-bad">Refund {rupees(x.amountPaise)} · {x.reason} · {x.status}</div>)}
        {r.creditsEarned.map((x, i) => <div key={i} className="savings">You earned {rupees(x.amountPaise)} Bell credit · {x.reason.replace(/_/g, ' ')}</div>)}
      </section>

      <ScanSheet open={scan} title="Collect your bag" expected={o.bagCode} onCode={collect} onClose={() => setScan(false)} />

      <Sheet open={!!delegate} onClose={() => setDelegate(null)} title="Let a friend collect"
        footer={<button className="btn btn-block btn-lg" onClick={share}>{canNativeShare() ? <><Share2 size={18} /> Share with friend</> : <><Copy size={18} /> Copy message</>}</button>}>
        {delegate && <>
          <p className="muted">Send your friend the bag code and this one-time code. It works once, until {time(delegate.validUntil)}, with {delegate.maxAttempts} tries.</p>
          <div className="delegate"><div><small>Bag</small><b className="mono">{delegate.bagCode}</b></div><div><small>Code</small><b className="mono">{delegate.delegateCode}</b></div></div>
        </>}
      </Sheet>

      {celebrate && (
        <div className="celebrate" role="status">
          <div className="celebrate-card">
            <div className="celebrate-icon"><PartyPopper size={36} /></div>
            <h2>Order placed!</h2>
            <p>{o.kitchen.name} · ready at {time(o.run.readyAt)}</p>
            <Img src={kitchenImage(o.kitchen.name)} alt="" className="celebrate-img" />
          </div>
        </div>
      )}
    </div>
  );
}
