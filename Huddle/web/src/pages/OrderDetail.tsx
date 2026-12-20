import { useEffect, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, MapPin, Footprints, Bike, Share2, Copy, ScanLine, PartyPopper, Receipt, Users, BellRing, XCircle } from 'lucide-react';
import { ErrorState, Img, PageHeader, QR, Sheet, Skeleton, StatusPill, TempTag, useNow } from '../components/ui';
import { RiderMap } from '../components/rider-map';
import { PaymentSheet, ScanSheet } from '../components/payment';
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
    case 'open': return { title: 'Order confirmed', sub: `Kitchen starts at ${time(o.run.orderBy)} (in ${countdown(o.run.orderBy, now)}). Ready at ${at} ${o.slot ? `in your slot, ${time(o.slot.at)}–${time(o.slot.endsAt)}` : `from ${time(o.run.readyAt)}`}.`, tone: 'brand' };
    case 'locked': return { title: 'Being prepared', sub: `The kitchen is cooking your batch. Ready to collect at ${at} from ${time(o.arrival.at)}.`, tone: 'brand' };
    case 'packed': return { title: 'Packed and sealed', sub: `${o.lane === 'L2' ? `${o.arrival.riderName ?? 'A Swiggy delivery partner'} picks it up next` : 'Sealed with your bag code'}. Ready to collect at ${at} from ${time(o.arrival.at)}.`, tone: 'brand' };
    case 'in_transit': return { title: 'On the way', sub: `${o.arrival.riderName ? `${o.arrival.riderName}, your Swiggy delivery partner,` : 'Your Swiggy delivery partner'} picked it up from ${o.kitchen.name}${o.arrival.riderLeftAt ? ` at ${time(o.arrival.riderLeftAt)}` : ''}. Ready to collect at ${at} from about ${time(o.arrival.at)}.`, tone: 'brand' };
    case 'at_handover': return { title: 'Ready to collect', sub: `Your bag is at ${at}. Collect by ${time(o.run.windowEndAt)}.`, tone: 'ok' };
    case 'collected': return { title: 'Enjoy your meal!', sub: `Collected ${dateTime(o.collectedAt)}${o.collectedBySomeoneElse ? ' by a friend' : ''}.`, tone: 'ok' };
    case 'last_bite': return { title: 'Moved to Last-Bite', sub: 'The bag was not collected in time and went on sale.', tone: 'warn' };
    case 'refunded': return { title: 'Cancelled and refunded', sub: 'The money goes back to your payment method, usually within 5–7 days. Any Bell credit used is back in your balance.', tone: 'bad' };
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
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  // ?pay=1: arriving from "pay in the Bell app" (an order placed from an AI assistant over MCP).
  const [paying, setPaying] = useState(params.get('pay') === '1');
  const [alerts, setAlerts] = useState(() => typeof Notification !== 'undefined' ? Notification.permission : 'unsupported');
  const order = useQuery({
    queryKey: ['order', id], queryFn: () => api.order(id),
    // Faster while the bag is moving, so "On the way" and "Ready" show up within seconds.
    refetchInterval: (q) => {
      const s = q.state.data?.status;
      return s === 'pending_payment' ? 2000 : s === 'packed' || s === 'in_transit' ? 5_000 : s === 'collected' || s === 'refunded' || s === 'expired' ? false : 20_000;
    },
  });

  // In-app arrival alerts: a toast, and a device notification if the student allowed it.
  const lastStatus = useRef<string | undefined>(undefined);
  useEffect(() => {
    const o = order.data;
    if (!o) return;
    const prev = lastStatus.current;
    lastStatus.current = o.status;
    if (!prev || prev === o.status) return;
    const msg = o.status === 'in_transit' ? `On the way: ready at ${o.pickupPoint.name} from about ${time(o.arrival.at)}.`
      : o.status === 'at_handover' ? `Ready: bag ${o.bagCode} is at ${o.pickupPoint.name}. Collect by ${time(o.run.windowEndAt)}.` : null;
    if (!msg) return;
    toast.ok(msg);
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && document.visibilityState !== 'visible') {
      try { new Notification('Bell', { body: msg, tag: `bell-${o.id}` }); } catch { /* some browsers allow notifications only from a service worker */ }
    }
  }, [order.data]); // eslint-disable-line react-hooks/exhaustive-deps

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
  const cancel = async () => {
    setCancelling(true);
    try {
      const x = await api.cancelOrder(o.id);
      toast.ok(x.refundPaise ? `Cancelled. ${rupees(x.refundPaise)} is on its way back to you.` : 'Cancelled.');
      setConfirmCancel(false); refresh();
    } catch (e) { toast.error(e); } finally { setCancelling(false); }
  };
  const askAlerts = async () => {
    if (typeof Notification === 'undefined') return;
    const p = await Notification.requestPermission();
    setAlerts(p);
    if (p === 'granted') toast.ok("We'll alert you when your bag is on the way and when it's ready.");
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
      <PaymentSheet payment={paying ? o.pendingPayment : null} amountPaise={o.pendingPayment?.amountPaise ?? 0} label={`${o.kitchen.name} · ${o.run.name}`}
        onPaid={() => { setPaying(false); params.delete('pay'); setParams(params, { replace: true }); refresh(); }}
        onClose={() => { setPaying(false); params.delete('pay'); setParams(params, { replace: true }); }} />
      <PageHeader title={o.kitchen.name} sub={`${o.run.name} · ${o.pickupPoint.name}`} back="/orders" />

      {o.tracking && o.status !== 'collected' && <RiderMap t={o.tracking} />}

      <section className={`card status-hero tone-${h.tone}`}>
        <div className="row-between"><h2>{h.title}</h2><StatusPill s={o.status} /></div>
        <p>{h.sub}</p>
        {o.status === 'pending_payment' && o.pendingPayment && (
          <div className="row-gap pay-now">
            <button className="btn grow" onClick={() => setPaying(true)}>Pay {rupees(o.pendingPayment.amountPaise)}</button>
            <small className="muted">Holds your place until {time(o.pendingPayment.payBy)}</small>
          </div>
        )}
        {step >= 0 && (
          <ol className="timeline">
            {['Confirmed', 'Preparing', 'Packed', 'On the way', 'Ready to collect', 'Collected'].map((label, i) => (
              <li key={label} className={i < step ? 'done' : i === step ? 'now' : ''}>
                <span className="tl-dot">{i <= step ? <Check size={12} strokeWidth={3} /> : null}</span>
                <span className="tl-label">{label}</span>
                <span className="tl-time">{i === 0 ? time(r.paidAt) : i === 1 ? time(o.run.orderBy) : i === 3 && o.arrival.riderLeftAt ? time(o.arrival.riderLeftAt) : i === 4 ? `${o.arrival.basis === 'rider' ? '~' : ''}${time(o.arrival.at)}` : i === 5 && o.collectedAt ? time(o.collectedAt) : ''}</span>
              </li>
            ))}
          </ol>
        )}
        {active && o.status !== 'at_handover' && alerts === 'default' && (
          <button className="link alert-ask" onClick={askAlerts}><BellRing size={15} /> Alert me on this device when it's on the way and ready</button>
        )}
        {active && alerts === 'denied' && <p className="muted small">Alerts are blocked in this browser. Keep this page open, or check back at {time(o.arrival.at)}.</p>}
      </section>

      {!['pending_payment', 'expired', 'refunded'].includes(o.status) && o.lane !== 'L3' && (
        <section className="card batch-card">
          <h3><Users size={18} /> Your batch</h3>
          <p><b>{o.run.name}</b> to <b>{o.pickupPoint.name}</b>: {o.batch.ordersInBatch} {o.batch.ordersInBatch === 1 ? 'order' : 'orders'} in this batch, cooked and delivered together.</p>
          <p className="muted small">Order by {time(o.run.orderBy)} · at the desk {time(o.run.readyAt)} · collect by {time(o.run.windowEndAt)}{o.canCancel ? ` · ${o.batch.placesLeftOnRun} places left on this run` : ''}</p>
        </section>
      )}

      {o.canCancel && (
        <section className="card cancel-card">
          <p><b>Changed your mind?</b> Cancel free until {time(o.run.orderBy)} ({countdown(o.run.orderBy, now)} left). After that the kitchen starts cooking.</p>
          <button className="btn btn-outline" onClick={() => setConfirmCancel(true)}><XCircle size={18} /> Cancel order</button>
        </section>
      )}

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

      <Sheet open={confirmCancel} onClose={() => setConfirmCancel(false)} title="Cancel this order?"
        footer={<div className="row-gap">
          <button className="btn btn-outline grow" onClick={() => setConfirmCancel(false)}>Keep order</button>
          <button className="btn grow" onClick={cancel} disabled={cancelling}>{cancelling ? 'Cancelling…' : 'Yes, cancel'}</button>
        </div>}>
        <p className="muted">{r.totalPaise ? `${rupees(r.totalPaise)} goes back to your payment method` : 'Nothing was charged'}{r.creditUsedPaise ? ` and ${rupees(r.creditUsedPaise)} Bell credit returns to your balance` : ''}. This cannot be undone, but you can order again while the run is open.</p>
      </Sheet>

      <ScanSheet open={scan} title="Collect your bag" expected={o.bagCode} onCode={collect} onClose={() => setScan(false)} />

      <Sheet open={!!delegate} onClose={() => setDelegate(null)} title="Let a friend collect"
        footer={<button className="btn btn-block btn-lg" onClick={share}>{canNativeShare() ? <><Share2 size={18} /> Share with friend</> : <><Copy size={18} /> Copy message</>}</button>}>
        {delegate && <>
          <p className="muted">Only you can collect this bag, unless you share this one-time code. Send your friend the bag code and the code. It works once, until {time(delegate.validUntil)}, with {delegate.maxAttempts} tries.</p>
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
