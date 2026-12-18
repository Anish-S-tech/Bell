/**
 * Swiggy for Bell ops (Swiggy uses 11 and 12, backend/README.md), on the ops person's linked Swiggy account, which acts
 * as Bell's own Swiggy account.
 *
 *  - Scout kitchens: Swiggy restaurants near a college, with rating, distance and menu; link one to
 *    a Bell kitchen so students see its live Swiggy prices. Inviting it happens outside the app.
 *  - Batch order: a run's dishes for one kitchen as one Swiggy order to the hostel desk. Switched
 *    off on production until Swiggy gives written permission; a person confirms the exact amount.
 */
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MapPinned, PackageCheck, Search, Star, Clock } from 'lucide-react';
import { Skeleton, Spinner } from './ui';
import { AddressPicker, PoweredBySwiggy, SwiggyBill, SwiggyCheckout, SwiggyGate, SwiggyTestBadge, type useSwiggy } from './swiggy';
import { api, ApiError } from '../lib/api';
import { istDate, rupees, time } from '../lib/format';
import { useToast } from '../state/toast';
import type { SwiggyCart } from '../lib/types';

export function SwiggyOpsCards() {
  return (
    <SwiggyGate returnTo="/partner?tab=ops" text="Connect the Swiggy account Bell uses, to scout kitchens near a college and to place batch orders.">
      {(s) => <><ScoutCard /><BatchCard s={s} /></>}
    </SwiggyGate>
  );
}

function CollegePicker({ value, onChange }: { value: string | undefined; onChange: (id: string) => void }) {
  const campuses = useQuery({ queryKey: ['campuses'], queryFn: api.campuses });
  return (
    <select className="input input-sm" value={value ?? ''} onChange={(e) => onChange(e.target.value)} aria-label="College">
      <option value="" disabled>Choose a college</option>
      {campuses.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
    </select>
  );
}

function ScoutCard() {
  const toast = useToast();
  const qc = useQueryClient();
  const [campusId, setCampusId] = useState<string>();
  const [typed, setTyped] = useState('biryani');
  const [term, setTerm] = useState('');
  const scout = useQuery({ queryKey: ['scout', campusId, term], queryFn: () => api.opsScout({ campusId: campusId!, q: term }), enabled: !!campusId && term.length >= 2, retry: false });
  const [linking, setLinking] = useState<string | null>(null);
  const link = async (kitchenId: string, restaurantId: string | null) => {
    setLinking(kitchenId);
    try { await api.opsLinkKitchen(kitchenId, restaurantId); toast.ok(restaurantId ? 'Kitchen linked to its Swiggy restaurant' : 'Link removed'); qc.invalidateQueries({ queryKey: ['scout'] }); } catch (e) { toast.error(e); } finally { setLinking(null); }
  };
  const kitchens = (scout.data?.kitchens ?? []).filter((k) => k.name);
  return (
    <section className="card span-2">
      <div className="row-between"><h3><MapPinned size={18} /> Find kitchens near a college</h3><span className="row-gap"><SwiggyTestBadge /><PoweredBySwiggy /></span></div>
      <p className="muted small">Swiggy restaurants delivering near the college's pickup points, to choose which to invite as run kitchens. Linking a Bell kitchen to its Swiggy restaurant lets students compare prices.</p>
      <form className="row-gap" onSubmit={(e) => { e.preventDefault(); setTerm(typed.trim()); }}>
        <CollegePicker value={campusId} onChange={setCampusId} />
        <input className="input input-sm grow" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Cuisine or dish" aria-label="Cuisine or dish" maxLength={60} />
        <button className="btn btn-sm" disabled={!campusId || typed.trim().length < 2}><Search size={16} /> Search</button>
      </form>
      {scout.isLoading ? <Skeleton h={80} /> : scout.error ? <p className="bad small">{(scout.error as Error).message}</p> : scout.data && (
        <table className="compare-table">
          <thead><tr><th>Restaurant</th><th>Rating</th><th>Time</th><th>Bell kitchen</th></tr></thead>
          <tbody>{scout.data.restaurants.map((r) => (
            <tr key={r.id}>
              <td><b>{r.name}</b><small className="block muted">{[r.cuisines.join(', '), r.distanceKm != null ? `${r.distanceKm} km` : null, r.costForTwo].filter(Boolean).join(' · ')}</small></td>
              <td>{r.rating != null ? <><Star size={12} /> {r.rating}</> : '—'}{r.ratings && <small className="block muted">{r.ratings}</small>}</td>
              <td>{r.etaMinutes != null ? <><Clock size={12} /> {r.etaMinutes}m</> : '—'}</td>
              <td>{r.kitchenId
                ? <>{kitchens.find((k) => k.id === r.kitchenId)?.name} <button className="link small" onClick={() => link(r.kitchenId!, null)} disabled={!!linking}>Unlink</button></>
                : kitchens.length ? (
                  <select className="input input-sm" value="" onChange={(e) => e.target.value && link(e.target.value, r.id)} disabled={!!linking} aria-label={`Link ${r.name} to a Bell kitchen`}>
                    <option value="">Link to…</option>
                    {kitchens.map((k) => <option key={k.id} value={k.id}>{k.name}{k.swiggyRestaurantId ? ' (linked elsewhere)' : ''}</option>)}
                  </select>
                ) : <small className="muted">Invite outside the app</small>}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
    </section>
  );
}

function BatchCard({ s }: { s: ReturnType<typeof useSwiggy> }) {
  const toast = useToast();
  const qc = useQueryClient();
  const batchOn = !!s.status.data?.batchOrders;
  const [campusId, setCampusId] = useState<string>();
  const today = istDate();
  const runs = useQuery({ queryKey: ['adminRuns', campusId, today], queryFn: () => api.adminRuns(campusId!, today), enabled: !!campusId });
  const [runId, setRunId] = useState<string>();
  const desks = useQuery({ queryKey: ['opsDesks', runId], queryFn: () => api.opsRunDesks(runId!), enabled: !!runId });
  const preview = useQuery({ queryKey: ['batchPreview', runId, s.addressId], queryFn: () => api.opsBatchPreview(runId!, s.addressId!), enabled: !!runId && !!s.addressId, retry: false });
  const [cart, setCart] = useState<{ kitchenId: string; cart: SwiggyCart } | null>(null);
  const [replaceFor, setReplaceFor] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const saveDesk = async (pointId: string) => {
    setBusy('desk');
    try { const r = await api.swiggySaveDesk(pointId); s.pick(r.address.id); await qc.invalidateQueries({ queryKey: ['swiggyAddresses'] }); toast.ok(`Delivering to ${r.address.label}`); } catch (e) { toast.error(e); } finally { setBusy(null); }
  };
  const fill = async (kitchenId: string, replace = false) => {
    setBusy(kitchenId);
    try { setCart({ kitchenId, cart: await api.opsBatchCart(runId!, { kitchenId, addressId: s.addressId!, replace }) }); setReplaceFor(null); }
    catch (e) { if (e instanceof ApiError && e.code === 'swiggy_cart_not_empty') setReplaceFor(kitchenId); else toast.error(e); }
    finally { setBusy(null); }
  };

  return (
    <section className="card span-2">
      <div className="row-between"><h3><PackageCheck size={18} /> Batch order on Swiggy</h3><span className="row-gap"><SwiggyTestBadge /><PoweredBySwiggy /></span></div>
      <p className="muted small">Orders a run's dishes from one kitchen as a single Swiggy order to the desk, carried by Swiggy's delivery partner. Swiggy orders cannot be cancelled and Swiggy's size limits are unknown. Use only with Swiggy's written permission.</p>
      {!batchOn && <p className="notice small">Switched off on this server (SWIGGY_BATCH_ORDERS). You can still preview what a batch would contain.</p>}
      <div className="row-gap">
        <CollegePicker value={campusId} onChange={(id) => { setCampusId(id); setRunId(undefined); setCart(null); }} />
        <select className="input input-sm" value={runId ?? ''} onChange={(e) => { setRunId(e.target.value); setCart(null); }} disabled={!runs.data?.length} aria-label="Run">
          <option value="" disabled>{runs.data?.length ? "Today's run" : 'No runs today'}</option>
          {runs.data?.map((r) => <option key={r.run.id} value={r.run.id}>{r.run.name} · ready {time(r.run.ready_at)} · {r.run.status}</option>)}
        </select>
      </div>
      {runId && (
        <div className="row-gap">
          <AddressPicker s={s} />
          {desks.data && (
            <select className="input input-sm" value="" onChange={(e) => e.target.value && saveDesk(e.target.value)} disabled={busy === 'desk'} aria-label="Save a desk to Bell's Swiggy addresses">
              <option value="">Add a desk as Swiggy address…</option>
              {desks.data.points.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          )}
        </div>
      )}
      {runId && (preview.isLoading ? <Skeleton h={80} /> : preview.error ? <p className="bad small">{(preview.error as Error).message}</p> : preview.data && (
        preview.data.kitchens.length === 0 ? <p className="muted small">No paid orders on this run yet.</p> : preview.data.kitchens.map((k) => (
          <div key={k.kitchenId} className="batch-kitchen">
            <div className="row-between"><b>{k.kitchenName}</b>{k.restaurantName && <small className="muted">on Swiggy: {k.restaurantName}</small>}</div>
            <ul>{k.lines.map((l) => <li key={l.name} className="row-between"><span>{l.quantity} × {l.name}{l.swiggy && l.swiggy.name !== l.name ? <small className="muted"> (Swiggy: {l.swiggy.name})</small> : null}</span><span>{l.swiggy ? rupees((l.swiggy.pricePaise ?? 0) * l.quantity) : <small className="bad">not on Swiggy</small>}</span></li>)}</ul>
            {k.note && <p className="muted small">{k.note}</p>}
            {k.ready && batchOn && (cart?.kitchenId === k.kitchenId ? (<>
              <SwiggyBill p={cart.cart.pricing} label="Bell pays Swiggy" />
              <SwiggyCheckout store="food" addressId={s.addressId!} toPayPaise={cart.cart.pricing.toPayPaise} what="batch order" onStale={() => fill(k.kitchenId, true)}
                place={(paymentMethod) => api.opsBatchOrder(runId!, { kitchenId: k.kitchenId, addressId: s.addressId!, paymentMethod, expectedToPayPaise: cart.cart.pricing.toPayPaise! })} />
            </>) : replaceFor === k.kitchenId ? (
              <div className="row-gap"><span className="small grow">Bell's Swiggy cart has other items.</span><button className="btn btn-sm" onClick={() => fill(k.kitchenId, true)} disabled={!!busy}>Replace them</button></div>
            ) : <button className="btn btn-sm" onClick={() => fill(k.kitchenId)} disabled={!!busy || !s.addressId}>{busy === k.kitchenId ? <Spinner /> : `Fill Swiggy cart · about ${rupees(k.estimatePaise)}`}</button>)}
          </div>
        ))
      ))}
    </section>
  );
}
