import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Link2 } from 'lucide-react';
import { emit, host } from '../integration/host';
import { Img, Logo, Spinner } from '../components/ui';
import { api } from '../lib/api';
import { img } from '../lib/images';
import { useAuth } from '../state/auth';
import { useToast } from '../state/toast';
import { OPS_HOME } from '../state/auth';

const COLLAGE = ['masala-dosa', 'biryani', 'filter-coffee', 'kothu-parotta', 'kulfi', 'samosa', 'chicken-65', 'lassi', 'idli'];
const DEMO = [
  ['9000010001', 'Student'], ['9000099999', 'Ops admin'], ['9000110013', 'Kitchen'], ['9000110003', 'Rider'],
  ['9000110009', 'Warden desk'], ['9000110002', 'Dean'],
] as const;

export default function Login() {
  const { signIn } = useAuth();
  const toast = useToast();
  const nav = useNavigate();
  const [step, setStep] = useState<'phone' | 'otp'>('phone');
  const [phone, setPhone] = useState('');
  const [digits, setDigits] = useState<string[]>(Array(6).fill(''));
  const [busy, setBusy] = useState(false);
  const [resendIn, setResendIn] = useState(0);
  const [devCode, setDevCode] = useState<string>();
  const [waitingHost, setWaitingHost] = useState(false);
  const askHost = () => { setWaitingHost(true); emit('auth-required', { reason: 'user' }); setTimeout(() => setWaitingHost(false), 8000); };
  const boxes = useRef<(HTMLInputElement | null)[]>([]);

  useEffect(() => {
    if (resendIn <= 0) return;
    const t = setTimeout(() => setResendIn((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [resendIn]);

  const validPhone = /^[6-9]\d{9}$/.test(phone);
  const code = digits.join('');

  const requestOtp = async (p = phone) => {
    setBusy(true);
    try {
      const r = await api.requestOtp(p);
      setStep('otp'); setResendIn(30); setDevCode(r.devCode);
      setDigits(r.devCode ? r.devCode.split('') : Array(6).fill(''));
      setTimeout(() => boxes.current[r.devCode ? 5 : 0]?.focus(), 50);
      return r;
    } catch (e) { toast.error(e); } finally { setBusy(false); }
  };

  const verify = async (p = phone, c = code) => {
    setBusy(true);
    try {
      const r = await api.verifyOtp(p, c);
      signIn(r);
      nav(r.user.roles.includes('ops_admin') ? OPS_HOME : r.needsLocation ? '/welcome' : '/', { replace: true });
    } catch (e) { toast.error(e); setDigits(Array(6).fill('')); boxes.current[0]?.focus(); } finally { setBusy(false); }
  };

  const quick = async (p: string) => {
    setPhone(p);
    const r = await requestOtp(p);
    if (r) await verify(p, r.devCode ?? '123456');
  };

  const setDigit = (i: number, v: string) => {
    const clean = v.replace(/\D/g, '');
    if (clean.length > 1) { // pasted code
      const next = clean.slice(0, 6).padEnd(6, ' ').split('').map((x) => x.trim());
      setDigits(next); boxes.current[Math.min(5, clean.length)]?.focus();
      if (clean.length >= 6) verify(phone, clean.slice(0, 6));
      return;
    }
    const next = [...digits]; next[i] = clean; setDigits(next);
    if (clean && i < 5) boxes.current[i + 1]?.focus();
    if (clean && i === 5 && next.join('').length === 6) verify(phone, next.join(''));
  };

  return (
    <div className={`login ${host.embedded ? 'login-embedded' : ''}`}>
      <div className="login-art" aria-hidden="true">
        <div className="collage">{COLLAGE.map((s, i) => <Img key={s} src={img(s)} alt="" eager={i < 4} />)}</div>
        <div className="login-art-shade" />
        <div className="login-art-copy">
          <Logo size={40} />
          <h1>Campus food, on a timetable.</h1>
          <p>Order before the cut-off, pay only your share, and collect hot at your hostel desk.</p>
        </div>
      </div>

      <div className="login-panel">
        {step === 'phone' ? (
          <form onSubmit={(e) => { e.preventDefault(); if (validPhone) requestOtp(); }}>
            {host.embedded && host.sso && (<>
              <button type="button" className="btn btn-block btn-lg sso-btn" onClick={askHost} disabled={waitingHost}>
                {waitingHost ? <><Spinner /> Waiting for {host.hostName}…</> : <><Link2 size={18} /> Continue with your {host.hostName} account</>}
              </button>
              <p className="sso-note">Bell uses your {host.hostName} login and phone number. Nothing to type.</p>
              <div className="or"><span>or use your phone</span></div>
            </>)}
            <h2>{host.embedded ? 'Sign in to Bell' : 'Login or sign up'}</h2>
            <p className="muted">We'll send a one-time code to your phone.</p>
            <label className="label" htmlFor="phone">Phone number</label>
            <div className="phone-field">
              <span>+91</span>
              <input id="phone" inputMode="numeric" autoComplete="tel-national" maxLength={10} value={phone}
                onChange={(e) => setPhone(e.target.value.replace(/\D/g, ''))} placeholder="10-digit mobile number" autoFocus />
            </div>
            <button className="btn btn-block btn-lg" disabled={!validPhone || busy}>{busy ? <Spinner /> : 'Continue'}</button>
            <p className="fine">By continuing, you agree to Bell's terms of service and privacy policy.</p>

            <div className="demo">
              <p className="demo-title">Demo accounts <span>(seeded data)</span></p>
              <div className="demo-list">
                {DEMO.map(([p, l]) => <button type="button" key={p} disabled={busy} onClick={() => quick(p)}><b>{l}</b><span>{p}</span></button>)}
              </div>
              <p className="demo-title">Joining a college <span>(new sign-ups)</span></p>
              <p className="small muted">Kaveri Institute: any email at <b className="mono">@kaveri.test</b>, email code <b className="mono">123456</b> · Thenmozhi College: college code <b className="mono">THENMOZHI26</b></p>
            </div>
          </form>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); if (code.length === 6) verify(); }}>
            <button type="button" className="icon-btn back-inline" onClick={() => setStep('phone')} aria-label="Change number"><ArrowLeft size={22} /></button>
            <h2>Enter verification code</h2>
            <p className="muted">Sent to +91 {phone.replace(/(\d{5})(\d{5})/, '$1 $2')}</p>
            <div className="otp" role="group" aria-label="One-time code">
              {digits.map((d, i) => (
                <input key={i} ref={(el) => { boxes.current[i] = el; }} inputMode="numeric" autoComplete={i === 0 ? 'one-time-code' : 'off'}
                  maxLength={6} value={d} aria-label={`Digit ${i + 1}`}
                  onChange={(e) => setDigit(i, e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Backspace' && !d && i > 0) boxes.current[i - 1]?.focus(); }} />
              ))}
            </div>
            {devCode && <p className="dev-note">Development build: code filled in automatically.</p>}
            <button className="btn btn-block btn-lg" disabled={code.length !== 6 || busy}>{busy ? <Spinner /> : 'Verify and continue'}</button>
            <p className="resend">
              {resendIn > 0 ? <>Resend code in <b>0:{String(resendIn).padStart(2, '0')}</b></> : <button type="button" className="link" onClick={() => requestOtp()}>Resend code</button>}
            </p>
          </form>
        )}
      </div>
    </div>
  );
}
