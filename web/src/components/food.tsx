import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Clock, Users, Star } from 'lucide-react';
import { AddButton, Img, Sheet, TempTag } from './ui';
import { dishImage } from '../lib/images';
import { countdown, dayLabel, LANE_SHORT, rupees, time } from '../lib/format';
import { useCart, type CartDish, type Conflict } from '../state/cart';
import type { MenuItem, RunSummary } from '../lib/types';
import { haptic } from '../integration/host';

/** Swiggy-style dish row: details on the left, photo with an overlapping ADD button on the right. */
export function DishRow({ dish, run, shareCode, orderable = true }: {
  dish: MenuItem; run: { id: string; name: string }; shareCode?: string | null; orderable?: boolean;
}) {
  const cart = useCart();
  const [conflict, setConflict] = useState<Conflict>(null);
  const cd: CartDish = dish;
  const add = () => {
    const c = cart.conflictFor(run.id, cd);
    if (c) setConflict(c); else { cart.add(run, cd, shareCode !== undefined ? { shareCode } : undefined); haptic('light'); }
  };
  const off = dish.unavailable;
  const offLabel = off === 'sold_out' ? 'Sold out for this run'
    : off === 'kitchen_closed' ? `Kitchen closed at this time${dish.kitchenHours ? ` (open ${time(`2000-01-01T${dish.kitchenHours.opensAt}:00+05:30`)}–${time(`2000-01-01T${dish.kitchenHours.closesAt}:00+05:30`)})` : ''}` : null;
  return (
    <article className={`dish ${off ? 'dish-off' : ''}`}>
      <div className="dish-info">
        <div className="dish-tags">
          <TempTag t={dish.temperature} />
          {dish.featured && <span className="tag-best"><Star size={11} fill="currentColor" /> Bestseller</span>}
        </div>
        <h3>{dish.name}</h3>
        <p className="dish-price">{rupees(dish.pricePaise)}</p>
        <p className="dish-meta">{dish.kitchenName}{dish.isLight ? ' · light' : ''} · {dish.category}</p>
        {offLabel && <p className="dish-off-note">{offLabel}{off === 'sold_out' ? '. Try another run or dish.' : ''}</p>}
      </div>
      <div className="dish-media">
        <Img src={dishImage(dish.name, dish.category)} alt={dish.name} />
        {off ? <span className="dish-off-badge">{off === 'sold_out' ? 'Sold out' : 'Closed'}</span>
          : orderable && <AddButton qty={cart.qty(dish.id)} onAdd={add} onRemove={() => cart.remove(dish.id)} name={dish.name} />}
      </div>
      <Sheet open={!!conflict} onClose={() => setConflict(null)} title="Replace cart items?"
        footer={<div className="row-gap">
          <button className="btn btn-outline grow" onClick={() => setConflict(null)}>No</button>
          <button className="btn grow" onClick={() => { cart.add(run, cd, { replace: true, ...(shareCode !== undefined ? { shareCode } : {}) }); setConflict(null); }}>Yes, start afresh</button>
        </div>}>
        <p className="muted">
          {conflict?.kind === 'run'
            ? <>Your cart has dishes from <b>{conflict.current}</b>. Each order rides one run.</>
            : <>Your cart has dishes from <b>{conflict?.current}</b>. One order takes food from one kitchen, plus Instamart add-ons.</>}
          {' '}Discard them and add {dish.name}?
        </p>
      </Sheet>
    </article>
  );
}

/** Big card for a run, Swiggy restaurant-card style. */
export function RunCard({ run, cover, kitchens, now }: { run: RunSummary; cover: string; kitchens?: string[]; now: number }) {
  const full = run.placesLeft <= 0;
  const live = run.canOrder;
  return (
    <Link to={`/run/${run.id}`} className={`run-card ${live ? '' : 'run-card-dim'}`}>
      <div className="run-card-img">
        <Img src={cover} alt="" />
        <div className="run-card-shade" />
        <div className="run-card-time"><span>{dayLabel(run.readyAt)}</span><b>{time(run.readyAt)}</b></div>
        {live && <span className="run-card-badge">{countdown(run.orderBy, now)} left to order</span>}
        {!live && run.status === 'scheduled' && <span className="run-card-badge badge-dark">Orders open {time(run.opensAt)}</span>}
        {!live && run.status !== 'scheduled' && <span className="run-card-badge badge-dark">{full ? 'Full' : 'Closed'}</span>}
      </div>
      <div className="run-card-body">
        <h3>{run.name}</h3>
        <p className="run-card-line"><Clock size={14} /> Order by {time(run.orderBy)} · collect {time(run.readyAt)}–{time(run.windowEndAt)}</p>
        {kitchens && kitchens.length > 0 && <p className="run-card-kitchens">{kitchens.join(' · ')}</p>}
        <div className="run-card-foot">
          <span className="chip">{LANE_SHORT[run.lane]}</span>
          {run.womenOnly && <span className="chip">Women's hostel</span>}
          <span className={`chip ${run.placesLeft < 10 ? 'chip-warn' : ''}`}><Users size={12} /> {run.placesLeft} places left</span>
        </div>
      </div>
    </Link>
  );
}
