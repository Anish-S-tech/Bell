import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MapPin, Clock, Users, Wallet, CircleAlert, BadgePercent, Plus, X, Timer } from 'lucide-react';
import { AddButton, Empty, Img, PageHeader, Skeleton, Spinner, TempTag } from '../components/ui';
import { PaymentSheet } from '../components/payment';
import { SwiggySavingsCard } from '../components/swiggy';
import { api, errorMessage } from '../lib/api';
import { dishImage, img, kitchenImage } from '../lib/images';
import { rupees, time } from '../lib/format';
import { useAuth } from '../state/auth';
import { mainKitchenOf, pickPoint, useCart } from '../state/cart';
import { useToast } from '../state/toast';
import type { CreatedOrder } from '../lib/types';
import { emit, haptic } from '../integration/host';

export default function Cart() {
  const cart = useCart();
  const { me } = useAuth();
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const [code, setCode] = useState('');
  const [placing, setPlacing] = useState(false);
  const [created, setCreated] = useState<CreatedOrder | null>(null);
  // The run's pickup points, to keep the chosen one able to take this kitchen's food.
  const run = useQuery({ queryKey: ['run', cart.cart.runId], queryFn: () => api.run(cart.cart.runId!), enabled: !!cart.cart.runId, staleTime: 60_000 });
  const kitchenId = mainKitchenOf(cart.cart);
  useEffect(() => {
    if (!run.data || cart.cart.shareCode) return;
    const best = pickPoint(run.data.pickupPoints, kitchenId, cart.cart.pointId);
    if (best && best !== cart.cart.pointId) cart.setPoint(best);
  }, [run.data, kitchenId, cart.cart.pointId, cart.cart.shareCode]); // eslint-disable-line react-hooks/exhaustive-deps
  const input = cart.orderInput();

  const quote = useQuery({
    queryKey: ['quote', input],
    queryFn: () => api.quote(input!),
    enabled: !!input,
    retry: false,
    placeholderData: (prev) => prev,
  });

  if (!input) {
    return (
      <div className="page narrow">
        <PageHeader title="Cart" back="/" />
        <Empty image={img('masala-dosa')} title="Your cart is empty" text="Pick a run and add something tasty." action={<Link to="/" className="btn">See what's open</Link>} />
      </div>
    );
  }

  const q = quote.data;
  const lines = Object.entries(cart.cart.items).map(([id, n]) => ({ d: cart.cart.dishes[id]!, n })).filter((x) => x.d);
  const mainKitchen = lines.find((l) => l.d.kitchenType !== 'instamart')?.d;
  const err = quote.error;

  const place = async () => {
    setPlacing(true);
    try {
      const r = await api.createOrder(input);
      if (r.payment.checkout.paidByCredit) { done(r.order.id, r.order.receipt.totalPaise); return; }
      setCreated(r);
    } catch (e) { toast.error(e); qc.invalidateQueries({ queryKey: ['quote'] }); } finally { setPlacing(false); }
  };
  const done = (orderId: string, totalPaise: number) => {
    emit('order-placed', { orderId, totalPaise });
    haptic('success');
    cart.clear();
    qc.invalidateQueries({ queryKey: ['me'] });
    qc.invalidateQueries({ queryKey: ['orders'] });
    nav(`/orders/${orderId}?placed=1`, { replace: true });
  };
  const applyCode = () => { const c = code.trim().toUpperCase(); if (c.length >= 6) { cart.setShareCode(c); setCode(''); } };

  return (
    <div className="page narrow cart-page">
      <PageHeader title="Cart" sub={cart.cart.runName ?? undefined} back={cart.cart.runId ? `/run/${cart.cart.runId}` : '/'} />

      <section className="card cart-kitchen">
        <Img src={kitchenImage(mainKitchen?.kitchenName ?? '', mainKitchen?.kitchenType)} alt="" />
        <div className="grow">
          <h2>{q?.kitchen.name ?? mainKitchen?.kitchenName ?? 'Your order'}</h2>
          {q ? (<>
            <p><Clock size={14} /> Ready {time(q.run.readyAt)}–{time(q.run.windowEndAt)} · order by {time(q.run.orderBy)}</p>
            <p><MapPin size={14} /> {q.pickupPoint.name}{q.slot ? ` · collect ${time(q.slot.at)}–${time(q.slot.endsAt)}` : ''}</p>
          </>) : quote.error ? <p>{cart.cart.runName}</p> : <Skeleton h={14} w="70%" />}
        </div>
      </section>

      <section className="card">
        {lines.map(({ d, n }) => (
          <div className="cart-line" key={d.id}>
            <Img src={dishImage(d.name, d.category)} alt="" className="cart-thumb" />
            <div className="grow"><b>{d.name}</b><div className="cart-line-meta"><TempTag t={d.temperature} />{d.kitchenType === 'instamart' && <span className="muted small">Instamart</span>}</div></div>
            <AddButton qty={n} onAdd={() => cart.add({ id: cart.cart.runId!, name: cart.cart.runName ?? '' }, d)} onRemove={() => cart.remove(d.id)} />
            <span className="cart-line-price">{rupees(d.pricePaise * n)}</span>
          </div>
        ))}
        <Link to={`/run/${cart.cart.runId}`} className="add-more"><Plus size={16} /> Add more items</Link>
      </section>

      {run.data?.slots && run.data.slots.length > 0 && (
        <section className="card slot-card">
          <h3><Timer size={18} /> Pickup slot</h3>
          <p className="muted small">Each 5-minute slot takes a few orders, so the counter never jams. Come in yours and your bag is waiting.</p>
          <div className="slot-row" role="radiogroup" aria-label="Pickup slot">
            {run.data.slots.map((s) => {
              const on = (cart.cart.slotAt ?? q?.slot?.at) === s.at;
              return (
                <button key={s.at} role="radio" aria-checked={on} className={`slot ${on ? 'on' : ''}`} disabled={s.left <= 0} onClick={() => cart.setSlot(s.at)}>
                  <b>{time(s.at)}</b><small>{s.left <= 0 ? 'Full' : `${s.left} left`}</small>
                </button>
              );
            })}
          </div>
        </section>
      )}

      <section className="card">
        {cart.cart.shareCode ? (
          <div className="row-between"><span className="with-icon"><Users size={18} className="brand" /><span><b>Group order {cart.cart.shareCode}</b><small className="block muted">You pay only for your own items and fee</small></span></span>
            <button className="icon-btn" aria-label="Leave group" onClick={() => cart.setShareCode(null)}><X size={18} /></button></div>
        ) : (
          <div className="coupon">
            <BadgePercent size={20} className="brand" />
            <input className="input" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="Have a group code?" aria-label="Group code" maxLength={12} />
            <button className="btn btn-sm btn-ghost" onClick={applyCode} disabled={code.trim().length < 6}>Apply</button>
          </div>
        )}
        {(me?.creditBalancePaise ?? 0) > 0 && (
          <label className="row-between toggle-row">
            <span className="with-icon"><Wallet size={18} className="brand" /><span><b>Use Bell credit</b><small className="block muted">Balance {rupees(me!.creditBalancePaise)}</small></span></span>
            <input type="checkbox" className="switch" checked={cart.cart.useCredits} onChange={(e) => cart.setUseCredits(e.target.checked)} />
          </label>
        )}
      </section>

      {err ? (
        <section className="card notice-error"><CircleAlert size={20} /><div><b>Can't place this order yet</b><p>{errorMessage(err)}</p></div></section>
      ) : (
        <section className="card bill">
          <h3>Bill details</h3>
          {!q ? <><Skeleton h={14} /><Skeleton h={14} /><Skeleton h={14} w="50%" /></> : (<>
            <div><span>Item total</span><span>{rupees(q.foodPaise)}</span></div>
            <div><span>Bell fee <small className="muted strike">{rupees(q.onDemandFeePaise)}</small></span><span>{q.feePaise ? rupees(q.feePaise) : <b className="ok">FREE</b>}</span></div>
            {q.creditUsedPaise > 0 && <div className="ok"><span>Bell credit</span><span>−{rupees(q.creditUsedPaise)}</span></div>}
            <div className="bill-total"><span>To pay</span><span>{rupees(q.totalPaise)}</span></div>
            {q.youSavePaise > 0 && <div className="savings">You save {rupees(q.youSavePaise)} on fees compared with on-demand delivery</div>}
            {q.notes.map((n) => <p key={n} className="muted small">{n}</p>)}
          </>)}
        </section>
      )}

      {q && !err && <SwiggySavingsCard runId={input.runId} handoverPointId={input.handoverPointId} items={input.items} />}

      <p className="fine">You can cancel for a full refund until {q ? time(q.run.orderBy) : 'the cut-off'}; after that the kitchen is cooking. Only you can collect your bag (or a friend you give your delegate code). Bags not collected within 30 minutes of the ready time go to Last-Bite.</p>

      <div className="sticky-cta pay-bar">
        <div><b>{q ? rupees(q.totalPaise) : '—'}</b><small>Total</small></div>
        <button className="btn btn-lg grow" onClick={place} disabled={!q || !!err || placing || quote.isFetching}>{placing ? <Spinner /> : 'Proceed to pay'}</button>
      </div>

      <PaymentSheet payment={created?.payment ?? null} amountPaise={created?.payment.amountPaise ?? 0} label={`${q?.kitchen.name ?? 'Order'} · ${cart.cart.runName ?? ''}`}
        onPaid={() => created && done(created.order.id, created.payment.amountPaise)}
        onClose={() => { setCreated(null); toast.error(new Error('Payment not completed. Your cart is still here, so you can try again.')); }} />
    </div>
  );
}
