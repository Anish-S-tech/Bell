/**
 * Weekend outings (doc.txt 9): find a restaurant near college on Swiggy Dineout, see free table
 * slots, and book in the student's own Swiggy account. Free slots only from Bell.
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Search, Star, Users } from 'lucide-react';
import { PageHeader, Sheet, Skeleton, Spinner } from '../components/ui';
import { PoweredBySwiggy, SwiggyGate, SwiggyTestBadge, type useSwiggy } from '../components/swiggy';
import { api } from '../lib/api';
import { istDate } from '../lib/format';
import { host, openInHost } from '../integration/host';
import { useToast } from '../state/toast';
import type { DineoutBooking, DineoutRestaurant } from '../lib/types';

export default function Outing() {
  return (
    <div className="page narrow">
      <PageHeader title="Weekend outing" sub="Book a table near college with Swiggy Dineout" back="/" />
      <SwiggyGate returnTo="/outing" store="dineout" text="Connect your own Swiggy account to see free table slots near your college and book one.">
        {(s) => <Find s={s} />}
      </SwiggyGate>
    </div>
  );
}

function nextDays(n: number) {
  return Array.from({ length: n }, (_, i) => istDate(new Date(Date.now() + i * 86_400_000)));
}

function Find({ s }: { s: ReturnType<typeof useSwiggy> }) {
  const [typed, setTyped] = useState('lunch');
  const [term, setTerm] = useState('lunch');
  const [open, setOpen] = useState<DineoutRestaurant | null>(null);
  const list = useQuery({ queryKey: ['dineout', term], queryFn: () => api.dineoutSearch(term), retry: false });
  return (<>
    <section className="card">
      <div className="row-between"><SwiggyTestBadge /><PoweredBySwiggy store="dineout" /></div>
      <form className="row-gap" onSubmit={(e) => { e.preventDefault(); if (typed.trim().length >= 2) setTerm(typed.trim()); }}>
        <input className="input input-sm grow" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Pizza, cafe, biryani…" aria-label="Search Dineout" maxLength={60} />
        <button className="btn btn-sm btn-ghost" aria-label="Search"><Search size={16} /></button>
      </form>
      {list.isLoading ? <><Skeleton h={56} /><Skeleton h={56} /></> : list.error ? <p className="bad small">{(list.error as Error).message}</p>
        : <ul className="swiggy-list">{list.data!.restaurants.map((r) => (
          <li key={r.id}><button className="swiggy-row" onClick={() => setOpen(r)}>
            <span className="grow"><b>{r.name}</b><small className="block muted">{[r.cuisines.join(', '), r.area, r.distanceKm != null ? `${r.distanceKm} km` : null, r.costForTwo].filter(Boolean).join(' · ')}</small></span>
            {r.rating != null && <span className="swiggy-meta"><span><Star size={13} /> {r.rating}</span></span>}
          </button></li>
        ))}</ul>}
    </section>
    <p className="fine">Bell books free table slots only. Tables with a prepaid deal are booked in the Swiggy app. Splitting the bill at the restaurant is between friends.</p>
    {open && <BookSheet r={open} ordering={s.ordering} onClose={() => setOpen(null)} />}
  </>);
}

function BookSheet({ r, ordering, onClose }: { r: DineoutRestaurant; ordering: boolean; onClose: () => void }) {
  const toast = useToast();
  const days = nextDays(7);
  const [date, setDate] = useState(days[0]);
  const [slotId, setSlotId] = useState<string | null>(null);
  const [guests, setGuests] = useState(4);
  const [busy, setBusy] = useState(false);
  const [booked, setBooked] = useState<DineoutBooking | null>(null);
  const slots = useQuery({ queryKey: ['dineoutSlots', r.id, date], queryFn: () => api.dineoutSlots(r.id, date), retry: false });
  const slot = slots.data?.slots.find((x) => x.slotId === slotId);
  const book = async () => {
    if (!slot) return;
    setBusy(true);
    try { setBooked(await api.dineoutBook({ restaurantId: r.id, date, slotId: slot.slotId, guests })); } catch (e) { toast.error(e); slots.refetch(); } finally { setBusy(false); }
  };
  return (
    <Sheet open onClose={onClose} title={r.name}
      footer={booked ? undefined : host.embedded
        // Inside the Swiggy app the booking is Swiggy Dineout's own: Bell found the table, Dineout books it.
        ? <button className="btn btn-block btn-lg" onClick={() => openInHost({ target: 'dineout', restaurantId: r.id })}>{slot ? `Book ${slot.time} in Dineout` : 'Open in Dineout'}</button>
        : ordering
        ? <button className="btn btn-block btn-lg" disabled={!slot || !slot.free || busy} onClick={book}>{busy ? <Spinner /> : slot ? `Book ${slot.time} for ${guests}` : 'Pick a time'}</button>
        : <p className="muted small">Booking from Bell is switched off on this server. Book this slot in the Swiggy app.</p>}>
      <div className="row-between"><small className="muted">{r.costForTwo}</small><PoweredBySwiggy store="dineout" /></div>
      {booked ? (
        <div className="notice ok-notice"><b>Table booked on Swiggy Dineout.</b> {booked.restaurantName ?? r.name}, {booked.date} at {booked.time}, {booked.guests} people. Booking {booked.bookingId}. Manage it in the Swiggy app.</div>
      ) : (<>
        <div className="chips-row">{days.map((d) => <button key={d} className={`chip chip-btn ${d === date ? 'on' : ''}`} onClick={() => { setDate(d); setSlotId(null); }}>{new Date(`${d}T12:00:00+05:30`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric' })}</button>)}</div>
        <label className="row-gap small"><Users size={16} /> People
          <input className="input input-sm" type="number" min={1} max={12} value={guests} onChange={(e) => setGuests(Math.max(1, Math.min(12, Number(e.target.value) || 1)))} style={{ width: 72 }} />
        </label>
        {slots.isLoading ? <Skeleton h={40} /> : slots.error ? <p className="bad small">{(slots.error as Error).message}</p>
          : !slots.data?.slots.length ? <p className="muted small">No tables free that day.</p>
          : <div className="chips-row">{slots.data.slots.map((x) => (
            <button key={x.slotId} className={`chip chip-btn ${x.slotId === slotId ? 'on' : ''}`} onClick={() => setSlotId(x.slotId)} title={x.deal ?? 'Free booking'}>{x.time}{!x.free && ' · deal'}</button>
          ))}</div>}
        {slot && !slot.free && <p className="notice small">{slot.deal}. This one needs payment, so book it in the Swiggy app.</p>}
      </>)}
    </Sheet>
  );
}
