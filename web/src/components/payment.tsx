import { useEffect, useRef, useState } from 'react';
import { ShieldCheck, Smartphone, Camera, Keyboard } from 'lucide-react';
import { Sheet, Spinner } from './ui';
import { api } from '../lib/api';
import { rupees } from '../lib/format';
import { useToast } from '../state/toast';
import type { GatewayPayment } from '../lib/types';

declare global {
  interface Window { Razorpay?: new (o: Record<string, unknown>) => { open: () => void; on: (e: string, cb: (r: unknown) => void) => void } }
}
function loadRazorpay(): Promise<void> {
  if (window.Razorpay) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://checkout.razorpay.com/v1/checkout.js';
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('Could not load Razorpay'));
    document.body.appendChild(s);
  });
}

/**
 * Pays a gateway order. With the mock gateway (development) it confirms the payment
 * through the dev endpoint; with Razorpay it opens Razorpay Checkout and the webhook confirms it.
 */
export function PaymentSheet({ payment, amountPaise, label, onPaid, onClose }: {
  payment: GatewayPayment | null; amountPaise: number; label: string; onPaid: () => void; onClose: () => void;
}) {
  const toast = useToast();
  const [vpa, setVpa] = useState('');
  const [busy, setBusy] = useState(false);
  const isMock = payment?.provider === 'mock';

  const payMock = async (ok: boolean) => {
    if (!payment) return;
    setBusy(true);
    try {
      if (ok) {
        const r = await api.mockPay(payment.providerOrderId, vpa.trim() || undefined);
        if (r.status === 'captured' || r.status === 'already_captured') { toast.ok('Payment successful'); onPaid(); }
        else toast.error(new Error(`Payment ${r.status.replace(/_/g, ' ')}`));
      } else {
        await api.mockFail(payment.providerOrderId);
        toast.error(new Error('Payment failed. You have not been charged.'));
        onClose();
      }
    } catch (e) { toast.error(e); } finally { setBusy(false); }
  };

  const payRazorpay = async () => {
    if (!payment) return;
    setBusy(true);
    try {
      await loadRazorpay();
      const rz = new window.Razorpay!({
        key: payment.checkout.key, order_id: payment.checkout.order_id, amount: payment.checkout.amount, currency: payment.checkout.currency ?? 'INR',
        name: 'Swiggy Bell', description: label, theme: { color: '#fc8019' }, method: { upi: true },
        handler: () => { toast.ok('Payment received'); onPaid(); },
        modal: { ondismiss: () => setBusy(false) },
      });
      rz.on('payment.failed', () => { toast.error(new Error('Payment failed. You have not been charged.')); setBusy(false); });
      rz.open();
    } catch (e) { toast.error(e); setBusy(false); }
  };

  return (
    <Sheet open={!!payment} onClose={busy ? () => {} : onClose} title="Payment options"
      footer={<button className="btn btn-block btn-lg" disabled={busy} onClick={() => (isMock ? payMock(true) : payRazorpay())}>
        {busy ? <Spinner /> : `Pay ${rupees(amountPaise)}`}
      </button>}>
      <div className="pay-total"><span>{label}</span><b>{rupees(amountPaise)}</b></div>
      <div className="pay-option pay-option-on">
        <div className="pay-icon"><Smartphone size={20} /></div>
        <div className="grow">
          <b>Pay by any UPI app</b>
          <p className="muted small">Google Pay, PhonePe, Paytm, BHIM and more</p>
          {isMock && (
            <input className="input" style={{ marginTop: 10 }} placeholder="UPI ID (optional)" value={vpa} onChange={(e) => setVpa(e.target.value)} aria-label="UPI ID" />
          )}
        </div>
      </div>
      <p className="secure"><ShieldCheck size={16} /> Payments are secured. Bell never stores your UPI PIN.</p>
      {isMock && (
        <p className="dev-note">Test mode: the mock gateway confirms instantly. <button className="link" disabled={busy} onClick={() => payMock(false)}>Simulate a failed payment</button></p>
      )}
    </Sheet>
  );
}

interface BarcodeDetectorLike { detect: (src: CanvasImageSource) => Promise<{ rawValue: string }[]> }
declare const BarcodeDetector: { new (o: { formats: string[] }): BarcodeDetectorLike } | undefined;

/** Scans a bag's QR code with the camera where supported; otherwise the code is typed in. */
export function ScanSheet({ open, title, expected, onCode, onClose, extra }: {
  open: boolean; title: string; expected?: string; onCode: (code: string) => void; onClose: () => void; extra?: React.ReactNode;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const canScan = typeof BarcodeDetector !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
  const [mode, setMode] = useState<'camera' | 'type'>(canScan ? 'camera' : 'type');
  const [code, setCode] = useState(expected ?? '');
  const [camError, setCamError] = useState<string>();

  useEffect(() => { if (open) { setCode(expected ?? ''); setCamError(undefined); } }, [open, expected]);

  useEffect(() => {
    if (!open || mode !== 'camera' || !canScan) return;
    let stream: MediaStream | undefined; let raf = 0; let stopped = false;
    const detector = new BarcodeDetector!({ formats: ['qr_code'] });
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        if (stopped || !video.current) return;
        video.current.srcObject = stream; await video.current.play();
        const tick = async () => {
          if (stopped || !video.current) return;
          try {
            const [hit] = await detector.detect(video.current);
            if (hit?.rawValue) { onCode(hit.rawValue.trim().toUpperCase()); return; }
          } catch { /* keep trying */ }
          raf = requestAnimationFrame(tick);
        };
        tick();
      } catch { setCamError('Camera unavailable. Type the code on the bag instead.'); setMode('type'); }
    })();
    return () => { stopped = true; cancelAnimationFrame(raf); stream?.getTracks().forEach((t) => t.stop()); };
  }, [open, mode, canScan, onCode]);

  return (
    <Sheet open={open} onClose={onClose} title={title}
      footer={mode === 'type' ? <button className="btn btn-block btn-lg" disabled={code.trim().length < 5} onClick={() => onCode(code.trim().toUpperCase())}>Confirm</button> : undefined}>
      {canScan && (
        <div className="seg seg-sm">
          <button className={mode === 'camera' ? 'on' : ''} onClick={() => setMode('camera')}><Camera size={15} /> Scan QR</button>
          <button className={mode === 'type' ? 'on' : ''} onClick={() => setMode('type')}><Keyboard size={15} /> Type code</button>
        </div>
      )}
      {mode === 'camera' ? (
        <div className="scanner"><video ref={video} muted playsInline /><div className="scanner-frame" /><p>Point at the QR code on the bag</p></div>
      ) : (
        <>
          {camError && <p className="muted small">{camError}</p>}
          <label className="label" htmlFor="bagcode">Bag code</label>
          <input id="bagcode" className="input input-code" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="e.g. RUB-2MS" autoComplete="off" />
        </>
      )}
      {extra}
    </Sheet>
  );
}
