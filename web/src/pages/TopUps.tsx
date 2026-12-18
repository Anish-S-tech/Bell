/**
 * Instamart top-ups (Swiggy use 8, backend/README.md): after the night's last run, noodles, milk or snacks from
 * Instamart in the student's own Swiggy account, delivered separately by Swiggy.
 */
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { AddButton, PageHeader, Skeleton, Spinner } from '../components/ui';
import { AddressPicker, HostHandoff, PoweredBySwiggy, SwiggyCheckout, SwiggyGate, SwiggyTestBadge, type useSwiggy } from '../components/swiggy';
import { host } from '../integration/host';
import { api } from '../lib/api';
import { rupees } from '../lib/format';
import { useToast } from '../state/toast';
import type { InstamartCart } from '../lib/types';

export default function TopUps() {
  // Inside the Swiggy app, Instamart is Swiggy's own tab: Bell hands over instead of rebuilding it.
  if (host.embedded) {
    return (
      <div className="page narrow">
        <PageHeader title="Instamart top-ups" sub="Noodles, milk or snacks after the last run" back="/" />
        <HostHandoff target={{ target: 'instamart' }} title="Instamart" text="Instamart delivers to you separately, in minutes. It is not part of a Bell run." />
      </div>
    );
  }
  return (
    <div className="page narrow">
      <PageHeader title="Instamart top-ups" sub="Delivered separately by Swiggy Instamart" back="/" />
      <SwiggyGate returnTo="/topups" text="Connect your own Swiggy account to order noodles, milk or snacks from Instamart, delivered to you.">
        {(s) => <Shop s={s} />}
      </SwiggyGate>
    </div>
  );
}

function Shop({ s }: { s: ReturnType<typeof useSwiggy> }) {
  const toast = useToast();
  const qc = useQueryClient();
  const addressId = s.addressId;
  const [typed, setTyped] = useState('');
  const [term, setTerm] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [checkout, setCheckout] = useState(false);
  const products = useQuery({ queryKey: ['imProducts', addressId, term], queryFn: () => api.instamartProducts(addressId!, term || undefined), enabled: !!addressId, retry: false });
  const cart = useQuery({ queryKey: ['imCart', addressId], queryFn: () => api.instamartCart(addressId!), enabled: !!addressId, retry: false });
  const qtyOf = (id: string) => cart.data?.items.find((i) => i.spinId === id)?.quantity ?? 0;
  const setQty = async (spinId: string, quantity: number) => {
    setBusy(spinId);
    try { qc.setQueryData<InstamartCart>(['imCart', addressId], await api.instamartUpdate(addressId!, [{ spinId, quantity }])); setCheckout(false); } catch (e) { toast.error(e); } finally { setBusy(null); }
  };
  const c = cart.data;

  return (<>
    <section className="card">
      <div className="row-between"><span className="row-gap"><SwiggyTestBadge /></span><PoweredBySwiggy /></div>
      <div className="row-gap">
        <AddressPicker s={s} />
        <form className="row-gap grow" onSubmit={(e) => { e.preventDefault(); setTerm(typed.trim().length >= 2 ? typed.trim() : ''); }}>
          <input className="input input-sm grow" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Noodles, milk, chips…" aria-label="Search Instamart" maxLength={60} />
          <button className="btn btn-sm btn-ghost" aria-label="Search"><Search size={16} /></button>
        </form>
      </div>
      <h4 className="muted small">{term ? `Results for "${term}"` : 'Your go-to items'}</h4>
      {products.isLoading ? <><Skeleton h={48} /><Skeleton h={48} /></> : products.error ? <p className="bad small">{(products.error as Error).message}</p>
        : !products.data?.products.length ? <p className="muted small">Nothing found on Instamart for that.</p>
        : products.data.products.map((p) => (
          <div key={p.spinId} className="row-between swiggy-dish">
            <span className="grow"><b>{p.name}</b> <small className="muted">{[p.brand, p.pack].filter(Boolean).join(' · ')}</small>
              <small className="block">{rupees(p.pricePaise)}{p.mrpPaise && p.pricePaise && p.mrpPaise > p.pricePaise ? <s className="muted"> {rupees(p.mrpPaise)}</s> : null}{!p.inStock ? <span className="muted"> · out of stock</span> : null}</small></span>
            {p.inStock && (busy === p.spinId ? <Spinner /> : <AddButton name={p.name} qty={qtyOf(p.spinId)} onAdd={() => setQty(p.spinId, qtyOf(p.spinId) + 1)} onRemove={() => setQty(p.spinId, Math.max(0, qtyOf(p.spinId) - 1))} />)}
          </div>
        ))}
    </section>

    {c && c.items.length > 0 && (
      <section className="card">
        <h3>Your Instamart cart</h3>
        <ul>{c.items.map((i) => <li key={i.spinId} className="row-between"><span>{i.quantity} × {i.name}</span><span>{rupees(i.totalPaise)}</span></li>)}</ul>
        <dl className="swiggy-bill">
          <div><dt>Item total</dt><dd>{rupees(c.bill.itemTotalPaise)}</dd></div>
          <div><dt>Delivery</dt><dd>{c.bill.deliveryPaise ? rupees(c.bill.deliveryPaise) : 'Free'}</dd></div>
          <div><dt>Handling</dt><dd>{rupees(c.bill.handlingPaise)}</dd></div>
          <div className="total"><dt>To pay on Swiggy</dt><dd>{rupees(c.bill.toPayPaise)}</dd></div>
        </dl>
        {!!c.bill.deliveryPaise && c.freeDeliveryAbovePaise && <p className="muted small">Free delivery above {rupees(c.freeDeliveryAbovePaise)}.</p>}
        {!s.ordering ? <p className="muted small">Ordering from Bell is switched off on this server. Finish it in the Swiggy app: the same cart is there.</p>
          : checkout ? <SwiggyCheckout store="im" addressId={addressId!} toPayPaise={c.bill.toPayPaise} what="Instamart order" onStale={() => cart.refetch()}
              place={(paymentMethod) => api.instamartCheckout({ addressId: addressId!, paymentMethod, expectedToPayPaise: c.bill.toPayPaise! })}
              onPlaced={() => { qc.invalidateQueries({ queryKey: ['imCart'] }); qc.invalidateQueries({ queryKey: ['instamartOrders'] }); }} />
          : <button className="btn btn-block" onClick={() => setCheckout(true)}>Check out · {rupees(c.bill.toPayPaise)}</button>}
      </section>
    )}
    <p className="fine">Instamart delivers this separately, to your Swiggy address. It is not part of a Bell run and Bell charges nothing for it.</p>
  </>);
}
