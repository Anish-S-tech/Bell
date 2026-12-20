/**
 * Paying for a Swiggy order that Bell places (standalone Bell only; inside the Swiggy app,
 * checkout is Swiggy's own).
 *
 * UPI is paid on Swiggy's page while Bell asks, gently, whether the money has arrived. An order
 * waiting for payment is remembered on this device, so closing the tab does not lose it.
 */
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink } from 'lucide-react';
import { Skeleton, Spinner } from './ui';
import { api, ApiError, errorMessage } from '../lib/api';
import { rupees } from '../lib/format';
import { useToast } from '../state/toast';
import type { InstamartCart, SwiggyCart, SwiggyPaymentState, SwiggyPayMethod, SwiggyPlaced } from '../lib/types';

type Store = 'food' | 'im';
export interface WaitingPayment { store: Store; orderId: string; paymentRef: string; paymentUrl: string | null; toPayPaise: number | null; pollMs: number; at: number }

const KEY = 'bell.swiggy.waiting';
const KEEP_MS = 60 * 60_000;
const GIVE_UP_MS = 10 * 60_000;

export function waitingPayments(): WaitingPayment[] {
  try { return (JSON.parse(localStorage.getItem(KEY) ?? '[]') as WaitingPayment[]).filter((w) => Date.now() - w.at < KEEP_MS); } catch { return []; }
}
function save(list: WaitingPayment[]) { try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* private mode: the open page still checks */ } }
const remember = (w: WaitingPayment) => save([...waitingPayments().filter((x) => x.orderId !== w.orderId), w]);
export const forgetPayment = (orderId: string) => save(waitingPayments().filter((x) => x.orderId !== orderId));

const ENDED: Record<Exclude<SwiggyPaymentState['state'], 'awaiting_payment' | 'placed'>, string> = {
  payment_failed: 'The payment did not go through. Nothing was ordered.',
  cancelled: 'The payment was cancelled. Nothing was ordered.',
  cart_changed: 'Your Swiggy cart changed while you were paying, so the order was not placed. Any money taken is returned by Swiggy.',
  refunding: 'The order could not be placed. Swiggy is returning your money.',
  unknown: 'Swiggy has not said whether this order went through. Check your orders in the Swiggy app before ordering again.',
};

/** Waits for one UPI payment. Asks again only after the last answer, and only while the page is visible. */
export function SwiggyPayment({ waiting: w, onEnd }: { waiting: WaitingPayment; onEnd?: (state: SwiggyPaymentState['state']) => void }) {
  const [state, setState] = useState<SwiggyPaymentState['state']>('awaiting_payment');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [round, setRound] = useState(0);
  const end = useRef(onEnd); end.current = onEnd;

  useEffect(() => {
    let alive = true; let timer = 0;
    const started = Date.now();
    const ask = async () => {
      let delay = Math.max(w.pollMs, 4_000);
      if (document.visibilityState === 'visible') {
        try {
          const r = await api.swiggyPayment(w.orderId, w.paymentRef);
          if (!alive) return;
          setProblem(null);
          if (r.state !== 'awaiting_payment') { forgetPayment(w.orderId); setState(r.state); setBusy(false); end.current?.(r.state); return; }
        } catch (e) {
          if (!alive) return;
          setProblem(errorMessage(e));
          if (e instanceof ApiError && e.code === 'payment_ref') { forgetPayment(w.orderId); setBusy(false); return; }
          delay = 15_000;
        }
        setBusy(false);
      }
      if (Date.now() - started < GIVE_UP_MS) timer = window.setTimeout(ask, delay);
    };
    void ask();
    return () => { alive = false; clearTimeout(timer); };
  }, [w.orderId, w.paymentRef, w.pollMs, round]);

  if (state === 'placed') return <Placed />;
  if (state !== 'awaiting_payment') return <p className="notice small" role="status">{ENDED[state]}</p>;
  return (
    <div className="swiggy-checkout" role="status">
      <p className="small">Pay {rupees(w.toPayPaise)} on Swiggy's payment page. This updates by itself once Swiggy has the money.</p>
      {problem && <p className="bad small">{problem}</p>}
      <div className="row-gap">
        {w.paymentUrl && <a className="btn grow" href={w.paymentUrl} target="_blank" rel="noopener noreferrer">Pay on Swiggy <ExternalLink size={16} /></a>}
        <button className="btn btn-ghost grow" onClick={() => { setBusy(true); setRound((n) => n + 1); }} disabled={busy}>{busy ? <Spinner /> : 'Check now'}</button>
      </div>
    </div>
  );
}

function Placed({ message }: { message?: string | null }) {
  return <div className="notice ok-notice" role="status"><b>Placed on Swiggy.</b> {message ? `${message} ` : ''}Swiggy delivers it and handles any problem with it. <Link to="/orders" className="link">Track it in Orders</Link></div>;
}

/** Apps open on a phone; a computer needs a code to scan. Cash and wallets fit both. */
function suited(methods: SwiggyPayMethod[]) {
  const phone = window.matchMedia?.('(pointer: coarse)').matches;
  const fit = methods.filter((m) => m.kind !== (phone ? 'upi_qr' : 'upi_app'));
  return fit.some((m) => m.kind.startsWith('upi')) ? fit : methods;
}

/**
 * Confirm-and-pay. The person picks one of Swiggy's payment methods, agrees that it cannot be
 * cancelled, and confirms the exact amount and address. Bell never sees payment details.
 */
export function SwiggyCheckout({ store, addressId, deliverTo, toPayPaise, place, onPlaced, onStale, what = 'order' }: {
  store: Store; addressId: string; deliverTo: string | null; toPayPaise: number | null; what?: string;
  place: (paymentMethod: string, confirmDuplicate?: boolean) => Promise<SwiggyPlaced>;
  onPlaced?: () => void; onStale?: (cart: SwiggyCart | InstamartCart | undefined) => void;
}) {
  const toast = useToast();
  const options = useQuery({ queryKey: ['swiggyPay', store, addressId], queryFn: () => api.swiggyPaymentOptions(addressId, store), retry: false });
  const methods = suited(options.data?.methods ?? []);
  const [method, setMethod] = useState<string | null>(null);
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [again, setAgain] = useState(false);
  const [unknown, setUnknown] = useState<string | null>(null);
  const [placed, setPlaced] = useState<SwiggyPlaced | null>(null);
  const chosen = methods.find((m) => m.id === method)?.id ?? methods[0]?.id ?? null;

  const go = async (confirmDuplicate = false) => {
    if (!chosen) return;
    setBusy(true);
    try {
      const r = await place(chosen, confirmDuplicate);
      if (r.paymentRef) remember({ store, orderId: r.orderId, paymentRef: r.paymentRef, paymentUrl: r.paymentUrl, toPayPaise: r.toPayPaise, pollMs: r.pollMs ?? 5_000, at: Date.now() });
      setPlaced(r);
      if (r.state === 'placed') onPlaced?.();
    } catch (e) {
      const code = e instanceof ApiError ? e.code : '';
      // With no clear answer from Swiggy, or none from Bell, another tap could mean a second order.
      if (code === 'swiggy_outcome_unknown' || code === 'network') setUnknown(ENDED.unknown);
      else if (code === 'swiggy_duplicate') setAgain(true);
      else {
        toast.error(e);
        if (code === 'swiggy_price_changed') { setAgree(false); onStale?.((e as ApiError & { body: { cart?: SwiggyCart | InstamartCart } }).body?.cart); }
      }
    } finally { setBusy(false); }
  };

  if (unknown) return <p className="notice small" role="alert">{unknown}</p>;
  if (placed?.state === 'placed') return <Placed message={placed.message} />;
  if (placed?.paymentRef) {
    return <SwiggyPayment waiting={{ store, orderId: placed.orderId, paymentRef: placed.paymentRef, paymentUrl: placed.paymentUrl, toPayPaise: placed.toPayPaise ?? toPayPaise, pollMs: placed.pollMs ?? 5_000, at: Date.now() }} onEnd={(s) => { if (s === 'placed') onPlaced?.(); }} />;
  }
  return (
    <div className="swiggy-checkout">
      {deliverTo && <p className="small"><b>Deliver to:</b> {deliverTo}</p>}
      {options.isLoading ? <Skeleton h={40} /> : options.error ? <p className="bad small">{errorMessage(options.error)}</p>
        : !methods.length ? <p className="muted small">Swiggy offers no payment method for this order here. Pay in the Swiggy app.</p> : (
        <fieldset className="pay-methods" aria-label="Pay with">
          {methods.map((m) => (
            <label key={m.id} className={`pay-method ${chosen === m.id ? 'on' : ''}`}>
              <input type="radio" name={`pay-${store}`} checked={chosen === m.id} onChange={() => setMethod(m.id)} /> <span>{m.name}</span>
            </label>
          ))}
        </fieldset>
      )}
      <label className="check small"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /> <span>I want Bell to place this {what} on my Swiggy account for <b>{rupees(toPayPaise)}</b>. It cannot be cancelled from Bell once placed.</span></label>
      {again ? (<>
        <p className="notice small" role="alert">You placed the same {what} a moment ago. Order it again?</p>
        <button className="btn btn-block btn-lg" onClick={() => { setAgain(false); void go(true); }} disabled={busy || !agree}>Yes, order it again · {rupees(toPayPaise)}</button>
      </>) : <button className="btn btn-block btn-lg" onClick={() => go()} disabled={!agree || !chosen || busy || toPayPaise == null}>{busy ? <Spinner /> : `Place on Swiggy · ${rupees(toPayPaise)}`}</button>}
    </div>
  );
}
