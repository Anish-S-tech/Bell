/**
 * Swiggy's Food, Instamart and Dineout from inside the Bell tab, on the person's own Swiggy
 * account (Bell reads them through Swiggy's MCP).
 *
 * Inside the Swiggy app (the normal case) the Swiggy account comes with the session, nothing is
 * "connected", and anything that would duplicate a Swiggy screen hands over to it instead:
 * checkout opens Swiggy's own cart, Instamart and Dineout open Swiggy's own tabs, and Swiggy
 * orders live in Swiggy's Orders tab. Bell only adds what Swiggy cannot: its run beside regular
 * delivery. The flows below that place orders from Bell are for the standalone development
 * preview and the partner console.
 *
 * Standalone:
 *
 *  - When a run is full or closed: live Swiggy restaurants near them, a menu, their own Swiggy
 *    cart with coupons and Swiggy's real bill, then either "Pay in Swiggy" or, where ordering is
 *    switched on, a backup order placed after they confirm Swiggy's exact total.
 *  - On a run: each dish next to the same dish's live Swiggy price, and "my usual" from their
 *    past Swiggy orders (read once, kept nowhere).
 *  - In the cart: "Bell saves you ₹X" against Swiggy's real bill for the same dishes.
 *  - In orders: live tracking of the Swiggy orders placed from Bell.
 *
 * Nothing Swiggy returns is stored by Bell. Swiggy's brand rules: "Powered by Swiggy" stays
 * visible from discovery to the cart.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BadgePercent, Bike, Clock, ExternalLink, History, MapPin, Search, ShoppingBag, Star, Tag, UtensilsCrossed } from 'lucide-react';
import { AddButton, Sheet, Skeleton, Spinner } from './ui';
import { api, ApiError } from '../lib/api';
import { host, openInHost, refreshHostSession, type HostTarget } from '../integration/host';
import { rupees, time } from '../lib/format';
import { useToast } from '../state/toast';
import type { RunSummary, SwiggyCart, SwiggyPlaced, SwiggyRestaurant } from '../lib/types';

const ADDRESS_KEY = 'bell.swiggy.address';

/** Inside the Swiggy app, Bell is Swiggy: the attribution badge is for standalone use only. */
const inSwiggy = host.embedded;
/** How regular Swiggy delivery is named: "Swiggy" outside the app, "regular delivery" inside it. */
const DELIVERY = inSwiggy ? 'Regular delivery' : 'Swiggy';

export function PoweredBySwiggy() {
  if (inSwiggy) return null;
  return <span className="swiggy-badge" role="img" aria-label="Powered by Swiggy"><span className="swiggy-mark" aria-hidden="true">S</span>Powered by Swiggy</span>;
}

/** Says plainly when Bell is talking to Swiggy test data rather than real Swiggy. */
export function SwiggyTestBadge() {
  const status = useQuery({ queryKey: ['swiggy'], queryFn: api.swiggy, staleTime: 60_000 });
  const env = status.data?.environment;
  if (!env || env === 'production' || env === 'off') return null;
  return <span className="chip chip-warn" title={env === 'stand-in' ? 'A local stand-in for Swiggy: pretend data, no money moves.' : "Swiggy's staging server: test data, no real orders."}>{env === 'stand-in' ? 'Test data (stand-in)' : 'Swiggy test data'}</span>;
}

/** Sends the browser to Swiggy's sign-in; Swiggy brings it back to `returnTo` with ?swiggy=linked. */
export async function connectSwiggy(returnTo: string, toast: ReturnType<typeof useToast>) {
  try { window.location.assign((await api.swiggyLink(returnTo)).authorizeUrl); } catch (e) { toast.error(e); }
}

/** Shows a toast after Swiggy sends the student back, and tidies the URL. */
export function useSwiggyReturn(onLinked?: () => void) {
  const toast = useToast();
  useEffect(() => {
    const u = new URL(window.location.href);
    const r = u.searchParams.get('swiggy');
    if (!r) return;
    if (r === 'linked') { toast.ok('Swiggy connected.'); onLinked?.(); }
    else if (r === 'cancelled') toast.ok('Swiggy was not connected.');
    else toast.error(new Error('Could not connect Swiggy. Try again.'));
    u.searchParams.delete('swiggy');
    window.history.replaceState(null, '', u.pathname + u.search + u.hash);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
}

/** Swiggy status, the person's Swiggy addresses and the one they deliver to (remembered on this device). */
export function useSwiggy() {
  const status = useQuery({ queryKey: ['swiggy'], queryFn: api.swiggy, staleTime: 60_000 });
  useSwiggyReturn(() => status.refetch());
  const linked = !!status.data?.linked;
  const addresses = useQuery({ queryKey: ['swiggyAddresses'], queryFn: api.swiggyAddresses, enabled: linked, staleTime: 10 * 60_000, retry: false });
  const [chosen, setChosen] = useState<string | null>(() => { try { return localStorage.getItem(ADDRESS_KEY); } catch { return null; } });
  const addressId = addresses.data?.addresses.find((a) => a.id === chosen)?.id ?? addresses.data?.defaultAddressId ?? addresses.data?.addresses[0]?.id ?? null;
  const pick = (id: string) => { setChosen(id); try { localStorage.setItem(ADDRESS_KEY, id); } catch { /* ignore */ } };
  return { status, available: !!status.data?.available, linked, managed: !!status.data?.managed, ordering: !!status.data?.ordering && !inSwiggy, addresses, addressId, pick };
}

export function AddressPicker({ s }: { s: ReturnType<typeof useSwiggy> }) {
  if ((s.addresses.data?.addresses.length ?? 0) < 2) return null;
  return (
    <select className="input input-sm" value={s.addressId ?? ''} onChange={(e) => s.pick(e.target.value)} aria-label="Deliver to (your Swiggy address)">
      {s.addresses.data!.addresses.map((a) => <option key={a.id} value={a.id}>{a.label}: {a.line.slice(0, 40)}</option>)}
    </select>
  );
}

function ConnectPrompt({ text, returnTo, managed }: { text: string; returnTo: string; managed?: boolean }) {
  const toast = useToast();
  // The Swiggy account comes with the session; its token ran out, so a fresh session brings a new one.
  if (managed || inSwiggy) {
    return (<>
      <p className="muted small">Your Swiggy session needs refreshing to show this.</p>
      {inSwiggy ? <button className="btn btn-sm" onClick={refreshHostSession}>Refresh</button> : <p className="fine">Sign in again to refresh it.</p>}
    </>);
  }
  return (<>
    <p className="muted small">{text}</p>
    <button className="btn btn-sm" onClick={() => connectSwiggy(returnTo, toast)}>Connect Swiggy</button>
  </>);
}

export function SwiggyBill({ p, label = 'To pay on Swiggy' }: { p: SwiggyCart['pricing']; label?: string }) {
  return (
    <dl className="swiggy-bill">
      <div><dt>Item total</dt><dd>{rupees(p.itemTotalPaise)}</dd></div>
      <div><dt>Delivery</dt><dd>{p.deliveryStrikeoffPaise ? <s className="muted">{rupees(p.deliveryStrikeoffPaise)}</s> : null} {rupees(p.deliveryPaise)}</dd></div>
      <div><dt>Taxes and charges</dt><dd>{rupees(p.taxesAndChargesPaise)}</dd></div>
      {!!p.couponDiscountPaise && <div className="ok-text"><dt>Coupon</dt><dd>−{rupees(p.couponDiscountPaise)}</dd></div>}
      <div className="total"><dt>{label}</dt><dd>{rupees(p.toPayPaise)}</dd></div>
    </dl>
  );
}

/**
 * Confirm-and-pay for a Swiggy order Bell places on the person's behalf. They pick one of
 * Swiggy's payment methods, tick that they understand it cannot be cancelled, and confirm the
 * exact amount. UPI is paid on Swiggy's own page; Bell never sees payment details.
 */
export function SwiggyCheckout({ store, addressId, toPayPaise, place, onPlaced, onStale, what = 'order' }: {
  store: 'food' | 'im'; addressId: string; toPayPaise: number | null; what?: string;
  place: (paymentMethod: string) => Promise<SwiggyPlaced>; onPlaced?: (orderId: string) => void; onStale?: () => void;
}) {
  const toast = useToast();
  const options = useQuery({ queryKey: ['swiggyPay', store, addressId], queryFn: () => api.swiggyPaymentOptions(addressId, store), retry: false });
  const [method, setMethod] = useState<string | null>(null);
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [placed, setPlaced] = useState<SwiggyPlaced | null>(null);
  const [state, setState] = useState<'awaiting_payment' | 'placed' | 'payment_failed' | null>(null);
  const chosen = method ?? options.data?.methods[0]?.id ?? null;

  const go = async () => {
    if (!chosen) return;
    setBusy(true);
    try {
      const r = await place(chosen);
      setPlaced(r); setState(r.state);
      if (r.state === 'placed') onPlaced?.(r.orderId);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'swiggy_price_changed') { toast.error(e); setAgree(false); onStale?.(); }
      else toast.error(e);
    } finally { setBusy(false); }
  };
  const checkPaid = async () => {
    if (!placed) return;
    setBusy(true);
    try {
      const r = await api.swiggyPayment(placed.orderId, store);
      setState(r.state);
      if (r.state === 'placed') onPlaced?.(placed.orderId);
      else if (r.state === 'awaiting_payment') toast.ok('Swiggy has not received the payment yet.');
    } catch (e) { toast.error(e); } finally { setBusy(false); }
  };

  if (state === 'placed') {
    return <div className="notice ok-notice"><b>Placed on Swiggy.</b> Swiggy delivers it and handles any problem with it. <Link to="/orders" className="link">Track it in Orders</Link></div>;
  }
  if (state === 'awaiting_payment' || state === 'payment_failed') {
    return (
      <div className="swiggy-checkout">
        {state === 'payment_failed' ? <p className="bad small">The payment did not go through. Nothing was ordered.</p> : <p className="small">Pay {rupees(placed?.toPayPaise ?? toPayPaise)} on Swiggy's payment page, then come back.</p>}
        <div className="row-gap">
          {placed?.paymentUrl && <a className="btn grow" href={placed.paymentUrl} target="_blank" rel="noopener noreferrer">Pay on Swiggy <ExternalLink size={16} /></a>}
          <button className="btn btn-ghost grow" onClick={checkPaid} disabled={busy}>{busy ? <Spinner /> : "I've paid"}</button>
        </div>
      </div>
    );
  }
  return (
    <div className="swiggy-checkout">
      {options.isLoading ? <Skeleton h={40} /> : options.error ? <p className="bad small">{(options.error as Error).message}</p> : (
        <fieldset className="pay-methods" aria-label="Pay with">
          {options.data!.methods.map((m) => (
            <label key={m.id} className={`pay-method ${chosen === m.id ? 'on' : ''}`}>
              <input type="radio" name={`pay-${store}`} checked={chosen === m.id} onChange={() => setMethod(m.id)} /> <span>{m.name}</span>
            </label>
          ))}
        </fieldset>
      )}
      <label className="check small"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /> <span>I want Bell to place this {what} on my Swiggy account for <b>{rupees(toPayPaise)}</b>. Swiggy orders cannot be cancelled once placed.</span></label>
      <button className="btn btn-block btn-lg" onClick={go} disabled={!agree || !chosen || busy || toPayPaise == null}>{busy ? <Spinner /> : `Place on Swiggy · ${rupees(toPayPaise)}`}</button>
    </div>
  );
}

/**
 * The "missed the run" card. `query` is what to look for (the run's popular dish), `nextRun`
 * the next Bell run of this kind, shown beside Swiggy's price so the choice is honest.
 */
export function SwiggyFallback({ query, nextRun, returnTo }: { query: string; nextRun?: RunSummary; returnTo: string }) {
  const s = useSwiggy();
  const [term, setTerm] = useState(query);
  const [typed, setTyped] = useState(query);
  const nearby = useQuery({ queryKey: ['swiggyNearby', s.addressId, term], queryFn: () => api.swiggyNearby(s.addressId!, term), enabled: s.linked && !!s.addressId && term.length >= 2, staleTime: 2 * 60_000, retry: false });
  const [open, setOpen] = useState<SwiggyRestaurant | null>(null);

  if (!s.available) return null;
  return (
    <section className="card swiggy-card" aria-labelledby="swiggy-h">
      <div className="row-between"><h3 id="swiggy-h">{inSwiggy ? 'Hungry now? Regular delivery' : 'Hungry now? Order on Swiggy'}</h3><span className="row-gap"><SwiggyTestBadge /><PoweredBySwiggy /></span></div>
      {!s.linked ? <ConnectPrompt managed={s.managed} returnTo={returnTo} text="See restaurants delivering to you right now, from your own Swiggy account. Normal Swiggy delivery and fees apply." /> : (<>
        <div className="row-gap swiggy-controls">
          <AddressPicker s={s} />
          <form className="row-gap grow" onSubmit={(e) => { e.preventDefault(); if (typed.trim().length >= 2) setTerm(typed.trim()); }}>
            <input className="input input-sm grow" value={typed} onChange={(e) => setTyped(e.target.value)} aria-label="Search Swiggy" maxLength={60} />
            <button className="btn btn-sm btn-ghost" aria-label="Search"><Search size={16} /></button>
          </form>
        </div>
        {s.addresses.error || nearby.error ? <p className="bad small">{(s.addresses.error ?? nearby.error as Error).message}</p>
          : nearby.isLoading || s.addresses.isLoading ? <><Skeleton h={56} r={12} /><Skeleton h={56} r={12} /></>
          : nearby.data?.restaurants.length ? (
            <ul className="swiggy-list">
              {nearby.data.restaurants.map((r) => (
                <li key={r.id}><button className="swiggy-row" onClick={() => setOpen(r)}>
                  <span className="grow"><b>{r.name}</b><small className="block muted">{r.cuisines.join(', ')}{r.distanceKm != null ? ` · ${r.distanceKm} km` : ''}{r.costForTwo ? ` · ${r.costForTwo}` : ''}</small>
                    {r.offer && <small className="block ok-text">{r.offer}</small>}</span>
                  <span className="swiggy-meta">{r.rating != null && <span><Star size={13} /> {r.rating}</span>}{r.etaMinutes != null && <span><Clock size={13} /> {r.etaMinutes} min</span>}</span>
                </button></li>
              ))}
            </ul>
          ) : <p className="muted small">Nothing open for "{term}" near you on Swiggy right now.</p>}
        {nextRun && <p className="muted small">Or wait for Bell's <b>{nextRun.name}</b>: {nextRun.canOrder ? `order by ${time(nextRun.orderBy)}` : `orders open ${time(nextRun.opensAt)}`}, ready {time(nextRun.readyAt)}, at a lower fee.</p>}
        <p className="muted small"><HostLink to="/topups" target={{ target: 'instamart' }}>Instamart top-ups</HostLink> (noodles, milk, snacks) also come straight to you.</p>
      </>)}
      {open && s.addressId && <SwiggyMenuSheet restaurant={open} addressId={s.addressId} nextRun={nextRun} ordering={s.ordering} onClose={() => setOpen(null)} />}
    </section>
  );
}

function SwiggyMenuSheet({ restaurant, addressId, nextRun, ordering, onClose }: { restaurant: SwiggyRestaurant; addressId: string; nextRun?: RunSummary; ordering: boolean; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const menu = useQuery({ queryKey: ['swiggyMenu', restaurant.id, addressId], queryFn: () => api.swiggyMenu(restaurant.id, addressId), retry: false });
  const coupons = useQuery({ queryKey: ['swiggyCoupons', restaurant.id, addressId], queryFn: () => api.swiggyCoupons(restaurant.id, addressId), retry: false, staleTime: 5 * 60_000 });
  const [qty, setQty] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [replaceAsk, setReplaceAsk] = useState<SwiggyCart | null>(null);
  const [cart, setCart] = useState<SwiggyCart | null>(null);
  const [checkout, setCheckout] = useState(false);
  const items = useMemo(() => menu.data?.categories.flatMap((c) => c.items) ?? [], [menu.data]);
  const chosen = Object.entries(qty).filter(([, n]) => n > 0);
  const subtotal = chosen.reduce((a, [id, n]) => a + (items.find((i) => i.id === id)?.pricePaise ?? 0) * n, 0);
  const lines = () => chosen.map(([menuItemId, quantity]) => ({ menuItemId, quantity }));

  const fill = async (replace = false) => {
    setBusy(true);
    try {
      setCart(await api.swiggyFillCart({ addressId, restaurantId: restaurant.id, restaurantName: restaurant.name, items: lines(), replace }));
      setReplaceAsk(null);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'swiggy_cart_not_empty') setReplaceAsk((e.body as { cart: SwiggyCart }).cart);
      else toast.error(e);
    } finally { setBusy(false); }
  };
  const applyCoupon = async (code: string) => {
    setBusy(true);
    try { setCart(await api.swiggyApplyCoupon(addressId, code)); toast.ok(`${code} applied`); } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  const reread = async () => { try { setCart(await api.swiggyFillCart({ addressId, restaurantId: restaurant.id, restaurantName: restaurant.name, items: lines(), replace: true })); } catch (e) { toast.error(e); } };
  const p = cart?.pricing;

  return (
    <Sheet open onClose={onClose} title={restaurant.name}
      footer={cart ? (checkout ? undefined : inSwiggy ? (
        // Swiggy's own cart and checkout: the cart Bell just filled is the one Swiggy shows.
        <button className="btn btn-block btn-lg" onClick={() => openInHost({ target: 'food-cart' })}>Go to checkout{p?.toPayPaise != null ? ` · ${rupees(p.toPayPaise)}` : ''}</button>
      ) : (
        <div className="row-gap">
          <a className="btn btn-ghost grow" href="https://www.swiggy.com/checkout" target="_blank" rel="noopener noreferrer">Pay in Swiggy app <ExternalLink size={16} /></a>
          {ordering && <button className="btn grow" onClick={() => setCheckout(true)}>Order from Bell</button>}
        </div>
      )) : replaceAsk ? (
        <div className="row-gap"><button className="btn btn-ghost grow" onClick={() => setReplaceAsk(null)} disabled={busy}>Keep my Swiggy cart</button><button className="btn grow" onClick={() => fill(true)} disabled={busy}>{busy ? <Spinner /> : 'Replace it'}</button></div>
      ) : (
        <button className="btn btn-block btn-lg" disabled={!chosen.length || busy} onClick={() => fill(false)}>{busy ? <Spinner /> : `Put in my Swiggy cart${subtotal ? ` · ${rupees(subtotal)}` : ''}`}</button>
      )}>
      <div className="row-between"><small className="muted">{[menu.data?.restaurant.eta, menu.data?.restaurant.costForTwo].filter(Boolean).join(' · ')}</small>
        {inSwiggy ? <button className="link small" onClick={() => openInHost({ target: 'restaurant', restaurantId: restaurant.id })}>Open restaurant</button> : <PoweredBySwiggy />}</div>
      {!!coupons.data?.coupons.length && (
        <div className="swiggy-coupons" aria-label="Swiggy offers">
          {coupons.data.coupons.map((c) => (
            <div key={c.code} className="coupon"><Tag size={14} /><span className="grow"><b className="mono">{c.code}</b> <small className="muted">{c.description}</small></span>
              {cart && !checkout && (cart.couponApplied === c.code ? <small className="ok-text">Applied</small> : <button className="link small" onClick={() => applyCoupon(c.code)} disabled={busy}>Apply</button>)}
            </div>
          ))}
        </div>
      )}
      {cart ? (
        <div className="swiggy-cart">
          <p><b>In your Swiggy cart</b>{cart.restaurant?.name ? ` from ${cart.restaurant.name}` : ''}:</p>
          <ul>{cart.items.map((i) => <li key={i.name} className="row-between"><span>{i.quantity} × {i.name}</span><span>{rupees(i.totalPaise)}</span></li>)}</ul>
          {p && <SwiggyBill p={p} />}
          {nextRun && <p className="muted small">Bell's {nextRun.name} is ready {time(nextRun.readyAt)} at your desk, without the {rupees(p?.deliveryPaise)} delivery.</p>}
          {checkout ? (
            <SwiggyCheckout store="food" addressId={addressId} toPayPaise={p?.toPayPaise ?? null} onStale={reread}
              place={(paymentMethod) => api.swiggyPlaceOrder({ addressId, paymentMethod, expectedToPayPaise: p!.toPayPaise! })}
              onPlaced={() => qc.invalidateQueries({ queryKey: ['swiggyOrders'] })} />
          ) : inSwiggy ? <p className="muted small">This is your Swiggy cart. Checkout opens in Swiggy as usual.</p>
          : <p className="muted small">{ordering ? 'Pay in the Swiggy app, or let Bell place it on your Swiggy account after you confirm the amount.' : 'Bell does not place Swiggy orders on this server. Check the cart and pay in the Swiggy app.'} Close the Swiggy app on this phone first if it is open.</p>}
        </div>
      ) : replaceAsk ? (
        <p className="notice small">Your Swiggy cart already has {replaceAsk.items.length} item{replaceAsk.items.length === 1 ? '' : 's'}{replaceAsk.restaurant?.name ? ` from ${replaceAsk.restaurant.name}` : ''}. Swiggy keeps one restaurant per cart, so this would replace it.</p>
      ) : menu.isLoading ? <><Skeleton h={48} /><Skeleton h={48} /><Skeleton h={48} /></>
        : menu.error ? <p className="bad small">{(menu.error as Error).message}</p>
        : menu.data && !menu.data.restaurant.isOpen ? <p className="muted">This restaurant is closed right now.</p>
        : menu.data?.categories.map((c) => (
          <div key={c.title} className="swiggy-cat">
            <h4>{c.title}</h4>
            {c.items.map((i) => (
              <div key={i.id} className="row-between swiggy-dish">
                <span className="grow"><span className={`veg-dot ${i.veg ? 'veg' : 'nonveg'}`} aria-label={i.veg ? 'Veg' : 'Non-veg'} /> <b>{i.name}</b>{i.bestseller && <small className="ok-text"> · Bestseller</small>}
                  <small className="block muted">{rupees(i.pricePaise)}{i.customisable ? ' · choose options in Swiggy' : ''}{!i.inStock ? ' · out of stock' : ''}</small></span>
                {i.inStock && !i.customisable && i.pricePaise != null && (
                  <AddButton name={i.name} qty={qty[i.id] ?? 0}
                    onAdd={() => setQty({ ...qty, [i.id]: (qty[i.id] ?? 0) + 1 })}
                    onRemove={() => setQty({ ...qty, [i.id]: Math.max(0, (qty[i.id] ?? 0) - 1) })} />
                )}
              </div>
            ))}
          </div>
        ))}
    </Sheet>
  );
}

/**
 * On a run: Bell's price for each dish beside the same dish on Swiggy right now, and "my usual"
 * from the student's past Swiggy orders. Both load only when the student asks.
 */
export function SwiggyCompareCard({ runId, onAdd }: { runId: string; onAdd?: (menuItemId: string) => void }) {
  const s = useSwiggy();
  const [show, setShow] = useState(false);
  const [usualAsked, setUsualAsked] = useState(false);
  const cmp = useQuery({ queryKey: ['swiggyCompare', runId, s.addressId], queryFn: () => api.swiggyCompare(runId, s.addressId!), enabled: show && s.linked && !!s.addressId, retry: false, staleTime: 2 * 60_000 });
  const usual = useQuery({ queryKey: ['swiggyUsual', runId], queryFn: () => api.swiggyUsual(runId), enabled: usualAsked && s.linked, retry: false, staleTime: 5 * 60_000 });
  if (!s.available) return null;
  const found = cmp.data?.dishes.filter((d) => d.swiggy?.pricePaise != null) ?? [];
  return (
    <section className="card swiggy-compare" aria-labelledby="cmp-h">
      <div className="row-between"><h3 id="cmp-h"><BadgePercent size={18} /> {inSwiggy ? 'Run price or regular delivery?' : 'Bell or Swiggy?'}</h3><span className="row-gap"><SwiggyTestBadge /><PoweredBySwiggy /></span></div>
      {!s.linked ? <ConnectPrompt managed={s.managed} returnTo={`/run/${runId}`} text="Connect your Swiggy account to see these dishes' live Swiggy prices next to Bell's, and your usual orders." /> : (<>
        <div className="row-gap">
          <AddressPicker s={s} />
          {!show && <button className="btn btn-sm" onClick={() => setShow(true)}>{inSwiggy ? 'Compare with regular delivery' : 'Compare prices with Swiggy'}</button>}
          {!usualAsked && <button className="btn btn-sm btn-ghost" onClick={() => setUsualAsked(true)} title="Bell reads your past Swiggy orders once for this, and keeps nothing."><History size={16} /> My usual</button>}
        </div>
        {usualAsked && (usual.isLoading ? <Skeleton h={40} /> : usual.error ? <p className="bad small">{(usual.error as Error).message}</p> : usual.data && (
          usual.data.suggestions.length ? (
            <ul className="swiggy-list usual">
              {usual.data.suggestions.map((u) => (
                <li key={u.menuItemId} className="row-between"><span className="grow"><b>{u.name}</b> <small className="muted">{rupees(u.pricePaise)} · {u.kitchenName}</small><small className="block muted">You ordered "{u.onSwiggyAs}" {u.timesOrdered}× on Swiggy</small></span>
                  {onAdd && <button className="btn btn-sm" onClick={() => onAdd(u.menuItemId)}>Add</button>}</li>
              ))}
            </ul>
          ) : <p className="muted small">None of your last {usual.data.lookedAt} Swiggy orders is on this run.</p>
        ))}
        {usualAsked && <p className="fine">Read once from your Swiggy orders for this suggestion. Bell keeps none of it.</p>}
        {show && (cmp.isLoading ? <><Skeleton h={28} /><Skeleton h={28} /><Skeleton h={28} /></> : cmp.error ? <p className="bad small">{(cmp.error as Error).message}</p> : cmp.data && (
          found.length ? (
            <table className="compare-table">
              <thead><tr><th>Dish</th><th>{inSwiggy ? 'On the run' : 'Bell'}</th><th>{inSwiggy ? 'Delivery now' : 'Swiggy now'}</th></tr></thead>
              <tbody>{cmp.data.dishes.map((d) => (
                <tr key={d.menuItemId}>
                  <td>{d.name}{d.swiggy && <small className="block muted">{d.source === 'same_kitchen' ? (inSwiggy ? 'Same kitchen, delivered' : 'Same kitchen on Swiggy') : d.swiggy.restaurantName}</small>}</td>
                  <td><b>{rupees(d.bellPricePaise)}</b></td>
                  <td>{d.swiggy?.pricePaise != null ? <>{rupees(d.swiggy.pricePaise)}{d.swiggy.pricePaise > d.bellPricePaise && <small className="block ok-text">Bell −{rupees(d.swiggy.pricePaise - d.bellPricePaise)}</small>}</> : <small className="muted">not found</small>}</td>
                </tr>
              ))}</tbody>
            </table>
          ) : <p className="muted small">None of these dishes is available for delivery near you right now.</p>
        ))}
        {show && cmp.data && <p className="fine">Delivery prices as of {time(cmp.data.checkedAt)}, before the delivery fee and taxes. Run prices include taxes.</p>}
      </>)}
    </section>
  );
}

/** In the cart: the student's Bell order against Swiggy's real bill for the same dishes. */
export function SwiggySavingsCard({ runId, handoverPointId, items }: { runId: string; handoverPointId?: string; items: { menuItemId: string; quantity: number }[] }) {
  const s = useSwiggy();
  const [asked, setAsked] = useState(false);
  const key = JSON.stringify(items);
  const sv = useQuery({ queryKey: ['swiggySavings', runId, s.addressId, handoverPointId, key], queryFn: () => api.swiggySavings({ runId, addressId: s.addressId!, handoverPointId, items }), enabled: asked && s.linked && !!s.addressId, retry: false, staleTime: 2 * 60_000 });
  if (!s.available || !s.linked) return null;
  const d = sv.data;
  return (
    <section className="card swiggy-savings">
      <div className="row-between"><h3>{inSwiggy ? 'Compare with regular delivery' : 'Same dishes on Swiggy'}</h3><span className="row-gap"><span className="chip chip-mcp" title="Bell asks Swiggy's MCP server for the live delivery bill">via Swiggy MCP</span><SwiggyTestBadge /><PoweredBySwiggy /></span></div>
      {!asked ? (<>
        <p className="muted small">Bell can put these dishes in your Swiggy cart for a moment, read the full delivery bill with fees and taxes, then empty it again. It never orders.</p>
        <div className="row-gap"><AddressPicker s={s} /><button className="btn btn-sm" onClick={() => setAsked(true)} disabled={!s.addressId}>{inSwiggy ? 'Check the delivery price' : "Check Swiggy's price"}</button></div>
      </>) : sv.isLoading ? <Skeleton h={60} /> : sv.error ? <p className="bad small">{(sv.error as Error).message}</p> : d && (!d.comparable ? <p className="muted small">{d.reason}</p> : (<>
        <div className="savings-compare">
          <div><small className="muted">{inSwiggy ? 'Campus run' : 'Bell'}</small><b>{rupees(d.bell.totalPaise)}</b><small className="muted">{rupees(d.bell.foodPaise)} + {rupees(d.bell.feePaise)} fee</small></div>
          <div><small className="muted">{DELIVERY} ({d.restaurantName})</small><b>{rupees(d.swiggy.toPayPaise)}</b><small className="muted">with {rupees(d.swiggy.deliveryPaise)} delivery, {rupees(d.swiggy.taxesAndChargesPaise)} taxes</small></div>
        </div>
        {d.savePaise != null && (d.savePaise > 0
          ? <div className="savings">Bell saves you {rupees(d.savePaise)} on these dishes</div>
          : <p className="small">{DELIVERY} is {rupees(-d.savePaise)} cheaper for these dishes right now. Your choice.</p>)}
        {d.unmatched.length > 0 && <p className="fine">Not compared (not delivered near you): {d.unmatched.join(', ')}.</p>}
      </>))}
    </section>
  );
}

const STATUS_WORD: Record<string, string> = { CONFIRMED: 'Confirmed', PREPARING: 'Being prepared', OUT_FOR_DELIVERY: 'On the way', DELIVERED: 'Delivered', PENDING_PAYMENT: 'Waiting for payment' };

/** In Orders: the student's live Swiggy and Instamart orders, refreshed every 30 seconds. */
export function SwiggyOrdersCard() {
  const s = useSwiggy();
  // Inside the Swiggy app these orders are in Swiggy's own Orders tab, next to Bell's.
  const food = useQuery({ queryKey: ['swiggyOrders'], queryFn: api.swiggyOrders, enabled: s.linked && !inSwiggy, refetchInterval: 30_000, retry: false });
  const im = useQuery({ queryKey: ['instamartOrders'], queryFn: api.instamartOrders, enabled: s.linked && !inSwiggy, refetchInterval: 30_000, retry: false });
  if (inSwiggy || !s.available || !s.linked) return null;
  const list = [...(food.data?.orders ?? []).map((o) => ({ ...o, store: 'Swiggy' })), ...(im.data?.orders ?? []).map((o) => ({ ...o, store: 'Instamart' }))];
  if (!list.length) return null;
  return (
    <section className="card swiggy-orders" aria-labelledby="so-h">
      <div className="row-between"><h3 id="so-h"><Bike size={18} /> On Swiggy</h3><PoweredBySwiggy /></div>
      {list.map((o) => (
        <div key={o.orderId} className="swiggy-order">
          <div className="row-between"><b>{o.restaurantName ?? o.store}</b><span className="chip">{STATUS_WORD[o.status] ?? o.status}</span></div>
          <small className="muted block">{o.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')}{o.toPayPaise != null ? ` · ${rupees(o.toPayPaise)}` : ''}</small>
          {o.statusMessage && <small className="block">{o.statusMessage}{o.etaMinutes ? `, about ${o.etaMinutes} min` : ''}</small>}
        </div>
      ))}
      <p className="fine">Delivered by Swiggy to your Swiggy address. Problems with these orders go to Swiggy support.</p>
    </section>
  );
}

/** Account screen: connect, the desk address, Instamart and Dineout, disconnect. */
export function SwiggyAccountCard({ ops = false }: { ops?: boolean }) {
  const toast = useToast();
  const qc = useQueryClient();
  const s = useSwiggy();
  const [busy, setBusy] = useState<'desk' | 'off' | null>(null);
  if (!s.available) return null;
  if (s.managed && !ops) return <SwiggyManagedCard s={s} saveDesk={async () => { setBusy('desk'); try { const r = await api.swiggySaveDesk(); toast.ok(r.created ? `Saved "${r.address.label}" in your Swiggy addresses.` : 'Your Bell desk is already in your Swiggy addresses.'); qc.invalidateQueries({ queryKey: ['swiggyAddresses'] }); } catch (e) { toast.error(e); } finally { setBusy(null); } }} busy={busy === 'desk'} />;
  const disconnect = async () => {
    setBusy('off');
    try { await api.swiggyUnlink(); toast.ok('Swiggy disconnected.'); await s.status.refetch(); } catch (e) { toast.error(e); } finally { setBusy(null); }
  };
  const saveDesk = async () => {
    setBusy('desk');
    try {
      const r = await api.swiggySaveDesk();
      toast.ok(r.created ? `Saved "${r.address.label}" in your Swiggy addresses.` : 'Your Bell desk is already in your Swiggy addresses.');
      qc.invalidateQueries({ queryKey: ['swiggyAddresses'] });
    } catch (e) { toast.error(e); } finally { setBusy(null); }
  };
  return (
    <section className="card swiggy-account">
      <div className="row-between"><h3>Swiggy account</h3><span className="row-gap"><SwiggyTestBadge /><PoweredBySwiggy /></span></div>
      <p className="muted small">{s.linked
        ? (ops ? "Connected. This account acts as Bell's own Swiggy account for kitchen scouting and batch orders." : 'Connected. Bell shows Swiggy prices beside its runs, Swiggy restaurants when a run is full or closed, and fills your Swiggy cart. Bell keeps no Swiggy data.')
        : (ops ? 'Connect the Swiggy account Bell uses for kitchen scouting and batch orders.' : 'Connect your own Swiggy account to compare prices, get Swiggy food when a run is full or closed, Instamart top-ups and table bookings.')}</p>
      {s.linked && !ops && (
        <div className="swiggy-links">
          <button className="btn btn-sm btn-ghost" onClick={saveDesk} disabled={!!busy}>{busy === 'desk' ? <Spinner /> : <><MapPin size={16} /> Save my Bell desk as a Swiggy address</>}</button>
          <Link to="/topups" className="btn btn-sm btn-ghost"><ShoppingBag size={16} /> Instamart top-ups</Link>
          <Link to="/outing" className="btn btn-sm btn-ghost"><UtensilsCrossed size={16} /> Book a table (Dineout)</Link>
        </div>
      )}
      {s.linked
        ? <button className="btn btn-sm btn-ghost" onClick={disconnect} disabled={!!busy}>{busy === 'off' ? <Spinner /> : 'Disconnect Swiggy'}</button>
        : <button className="btn btn-sm" onClick={() => connectSwiggy('/account', toast)}>Connect Swiggy</button>}
    </section>
  );
}

/** Asks the person to connect Swiggy before a Swiggy-only screen. */
export function SwiggyGate({ returnTo, text, children }: { returnTo: string; text: string; children: (s: ReturnType<typeof useSwiggy>) => ReactNode }) {
  const s = useSwiggy();
  if (s.status.isLoading) return <Skeleton h={80} />;
  if (!s.available) return <section className="card"><p className="muted">Swiggy is not connected to this Bell server.</p></section>;
  if (!s.linked) return <section className="card swiggy-card"><div className="row-between"><h3>{s.managed || inSwiggy ? 'Swiggy session' : 'Connect Swiggy'}</h3><PoweredBySwiggy /></div><ConnectPrompt managed={s.managed} returnTo={returnTo} text={text} /></section>;
  return <>{children(s)}</>;
}

/** Account screen for a Swiggy customer: their Swiggy account is simply the one they're in. */
function SwiggyManagedCard({ s, saveDesk, busy }: { s: ReturnType<typeof useSwiggy>; saveDesk: () => void; busy: boolean }) {
  return (
    <section className="card swiggy-account">
      <div className="row-between"><h3>Your Swiggy account</h3><SwiggyTestBadge /></div>
      <p className="muted small">Bell uses the Swiggy account you're signed in with: your addresses, Swiggy Pay, and your Bell orders in Swiggy's Orders tab. Bell keeps no Swiggy data.</p>
      <div className="swiggy-links">
        {s.linked && <button className="btn btn-sm btn-ghost" onClick={saveDesk} disabled={busy}>{busy ? <Spinner /> : <><MapPin size={16} /> Save my Bell desk as a Swiggy address</>}</button>}
        <HostLink to="/topups" target={{ target: 'instamart' }} className="btn btn-sm btn-ghost"><ShoppingBag size={16} /> Instamart top-ups</HostLink>
        <HostLink to="/outing" target={{ target: 'dineout' }} className="btn btn-sm btn-ghost"><UtensilsCrossed size={16} /> Book a table (Dineout)</HostLink>
      </div>
    </section>
  );
}

/** A link to a Swiggy feature: Swiggy's own screen inside the Swiggy app, Bell's page outside it. */
export function HostLink({ to, target, className = 'link', children }: { to: string; target: HostTarget; className?: string; children: ReactNode }) {
  if (inSwiggy) return <button type="button" className={className} onClick={() => openInHost(target)}>{children}</button>;
  return <Link to={to} className={className}>{children}</Link>;
}

/**
 * A Bell page that only duplicates a Swiggy screen (Instamart, Dineout). Inside the Swiggy app
 * it hands over to Swiggy's own screen once and offers a button to do it again.
 */
export function HostHandoff({ target, title, text }: { target: HostTarget; title: string; text: string }) {
  useEffect(() => { openInHost(target); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <section className="card">
      <h3>{title}</h3>
      <p className="muted small">{text}</p>
      <button className="btn" onClick={() => openInHost(target)}>Open {title}</button>
    </section>
  );
}
