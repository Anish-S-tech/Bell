import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Flame, Snowflake, Thermometer, X, Package } from 'lucide-react';
import QRCode from 'qrcode';
import { img } from '../lib/images';
import { errorMessage } from '../lib/api';
import type { Temperature } from '../lib/types';

export function Logo({ size = 30 }: { size?: number }) {
  return (
    <span className="logo">
      <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true">
        <rect width="40" height="40" rx="11" fill="var(--brand)" />
        <path d="M20 9c-5 0-8.5 3.8-8.5 8.6v5.2L9 27h22l-2.5-4.2v-5.2C28.5 12.8 25 9 20 9z" fill="#fff" />
        <circle cx="20" cy="30.5" r="2.8" fill="#fff" />
      </svg>
      <span className="logo-word">Bell</span>
    </span>
  );
}

/** Image with a graceful fallback when a photo is missing. */
export function Img({ src, alt, className, eager }: { src: string; alt: string; className?: string; eager?: boolean }) {
  const [s, setS] = useState(src);
  useEffect(() => setS(src), [src]);
  return <img className={className} src={s} alt={alt} loading={eager ? 'eager' : 'lazy'} decoding="async" onError={() => s !== img('thali') && setS(img('thali'))} />;
}

export function useNow(ms = 30_000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(t); }, [ms]);
  return now;
}

export function PageHeader({ title, sub, back, right }: { title: string; sub?: string; back?: string | true; right?: ReactNode }) {
  const nav = useNavigate();
  return (
    <header className="page-header">
      {back && (
        <button className="icon-btn" aria-label="Back" onClick={() => (back === true ? nav(-1) : nav(back))}><ArrowLeft size={22} /></button>
      )}
      <div className="page-header-text">
        <h1>{title}</h1>
        {sub && <p>{sub}</p>}
      </div>
      {right}
    </header>
  );
}

export function TempTag({ t }: { t: Temperature }) {
  const icon = t === 'hot' ? <Flame size={12} /> : t === 'cold' ? <Snowflake size={12} /> : t === 'frozen' ? <Thermometer size={12} /> : <Package size={12} />;
  return <span className={`temp temp-${t}`}>{icon}{t}</span>;
}

export function AddButton({ qty, onAdd, onRemove, disabled, name }: { qty: number; onAdd: () => void; onRemove: () => void; disabled?: boolean; name?: string }) {
  if (!qty) return <button className="add-btn" onClick={onAdd} disabled={disabled} aria-label={name ? `Add ${name}` : undefined}>ADD<span aria-hidden="true">+</span></button>;
  return (
    <div className="stepper" role="group" aria-label={name ? `Quantity of ${name}` : 'Quantity'}>
      <button onClick={onRemove} aria-label={name ? `Remove one ${name}` : 'Remove one'}>−</button>
      <span aria-live="polite">{qty}</span>
      <button onClick={onAdd} aria-label={name ? `Add one more ${name}` : 'Add one'} disabled={qty >= 10}>+</button>
    </div>
  );
}

export function Sheet({ open, onClose, title, children, footer }: { open: boolean; onClose: () => void; title?: string; children: ReactNode; footer?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', k);
    document.body.classList.add('no-scroll');
    ref.current?.focus();
    return () => { document.removeEventListener('keydown', k); document.body.classList.remove('no-scroll'); };
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div className="sheet-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={ref}>
        <div className="sheet-grip" />
        {title && <div className="sheet-head"><h2>{title}</h2><button className="icon-btn" onClick={onClose} aria-label="Close"><X size={20} /></button></div>}
        <div className="sheet-body">{children}</div>
        {footer && <div className="sheet-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

export function Skeleton({ h = 16, w = '100%', r = 10 }: { h?: number; w?: number | string; r?: number }) {
  return <span className="skel" style={{ height: h, width: w, borderRadius: r }} />;
}
export function CardSkeletons({ n = 3 }: { n?: number }) {
  return <>{Array.from({ length: n }, (_, i) => (
    <div className="card skel-card" key={i}><Skeleton h={120} r={14} /><Skeleton h={18} w="60%" /><Skeleton h={14} w="40%" /></div>
  ))}</>;
}

export function Empty({ image, title, text, action }: { image?: string; title: string; text?: string; action?: ReactNode }) {
  return (
    <div className="empty">
      {image && <div className="empty-img"><Img src={image} alt="" /></div>}
      <h3>{title}</h3>
      {text && <p>{text}</p>}
      {action}
    </div>
  );
}

export function ErrorState({ error, retry }: { error: unknown; retry?: () => void }) {
  return (
    <div className="empty">
      <h3>Something went wrong</h3>
      <p>{errorMessage(error)}</p>
      {retry && <button className="btn btn-outline" onClick={retry}>Try again</button>}
    </div>
  );
}

export function QR({ value, size = 168 }: { value: string; size?: number }) {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    QRCode.toDataURL(value, { width: size * 2, margin: 1, color: { dark: '#1b1e24', light: '#ffffff' } }).then(setSrc).catch(() => setSrc(undefined));
  }, [value, size]);
  return src ? <img src={src} width={size} height={size} alt={`QR code for ${value}`} className="qr" /> : <Skeleton h={size} w={size} />;
}

const STATUS_TONE: Record<string, string> = {
  pending_payment: 'muted', open: 'brand', locked: 'brand', packed: 'brand', in_transit: 'brand', at_handover: 'ok', collected: 'ok',
  last_bite: 'warn', refunded: 'bad', expired: 'bad', cancelled: 'bad', scheduled: 'muted', closed: 'muted', dispatched: 'brand',
  sheet_sent: 'brand', late: 'bad', picked_up: 'brand', at_desk: 'ok', pending: 'muted',
};
const STATUS_TEXT: Record<string, string> = {
  pending_payment: 'Awaiting payment', open: 'Confirmed', locked: 'Being prepared', packed: 'Packed', in_transit: 'On the way',
  at_handover: 'Ready to collect', collected: 'Collected', last_bite: 'Moved to Last-Bite', refunded: 'Refunded', expired: 'Expired',
};
export function StatusPill({ s }: { s: string }) {
  return <span className={`pill pill-${STATUS_TONE[s] ?? 'muted'}`}>{STATUS_TEXT[s] ?? s.replace(/_/g, ' ')}</span>;
}

export function Spinner() { return <span className="spinner" aria-label="Loading" />; }
