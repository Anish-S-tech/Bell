import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BadgeCheck, Building2, Check, DoorOpen, KeyRound, Mail, Search, Store, Snowflake } from 'lucide-react';
import { CardSkeletons, Img, PageHeader, Spinner } from '../components/ui';
import { api } from '../lib/api';
import { img } from '../lib/images';
import { LANE_LABEL, time } from '../lib/format';
import { useAuth } from '../state/auth';
import { useToast } from '../state/toast';
import type { CampusListItem, Lane } from '../lib/types';

const LANE_ICON = { L1: Store, L2: Building2, L3: DoorOpen } as const;
type Role = 'student' | 'staff' | null;

/**
 * Pick your college and a default pickup point. `welcome` is the first-run version with a name.
 * Joining a college: search for it, then prove you belong with your college email (a 6-digit
 * code), or with the college code if the college has no email. Only colleges on Bell are listed.
 */
export default function Location({ welcome = false }: { welcome?: boolean }) {
  const { me } = useAuth();
  const qc = useQueryClient();
  const nav = useNavigate();
  const toast = useToast();
  const campuses = useQuery({ queryKey: ['campuses'], queryFn: api.campuses });
  const [campusId, setCampusId] = useState<string>();
  const [pointId, setPointId] = useState<string>();
  const [name, setName] = useState('');
  const [role, setRole] = useState<Role>(null);
  const [busy, setBusy] = useState(false);
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');
  const [joinCode, setJoinCode] = useState('');
  const [email, setEmail] = useState('');
  const [consent, setConsent] = useState(false);
  const [sentTo, setSentTo] = useState<string>();
  const [emailCode, setEmailCode] = useState('');

  useEffect(() => {
    if (me) {
      setCampusId((c) => c ?? me.campus?.id);
      setPointId((p) => p ?? me.pickupPoint?.id);
      setName((n) => n || (me.name === 'Bell user' ? '' : me.name));
      setRole(me.type === 'student' || me.type === 'staff' ? me.type : null);
      if (!me.campus) setSearching(true);
    }
  }, [me]);

  const college = campuses.data?.find((c) => c.id === campusId);
  const joining = !!campusId && campusId !== me?.campus?.id;
  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return (campuses.data ?? []).filter((c) => `${c.name} ${c.city}`.toLowerCase().includes(q));
  }, [campuses.data, query]);

  const profile = useQuery({ queryKey: ['campus', campusId], queryFn: () => api.campus(campusId!), enabled: !!campusId });
  const groups = useMemo(() => {
    const g: Record<Lane, typeof pts> = { L1: [], L2: [], L3: [] };
    const pts = profile.data?.pickupPoints ?? [];
    pts.forEach((p) => g[p.lane].push(p));
    return g;
  }, [profile.data]);

  const pickCollege = (c: CampusListItem) => {
    setCampusId(c.id); setPointId(undefined); setSearching(false); setQuery('');
    setEmail(''); setSentTo(undefined); setEmailCode(''); setJoinCode('');
  };

  const sendCode = async () => {
    if (!campusId) return;
    setBusy(true);
    try {
      const r = await api.sendCollegeEmail({ campusId, email: email.trim(), consent });
      setSentTo(r.to);
      toast.ok(r.devCode ? `Code sent to ${r.to} (development: ${r.devCode})` : `Code sent to ${r.to}. Check your inbox and spam folder.`);
    } catch (e) { toast.error(e); } finally { setBusy(false); }
  };

  const proof = !joining ? 'none' : college?.joinWith === 'email' ? 'email' : college?.joinWith === 'code' ? 'code' : 'none';
  const ready = !!campusId && !!pointId && !busy
    && (proof !== 'email' || (!!sentTo && emailCode.length === 6))
    && (proof !== 'code' || !!joinCode.trim());

  const save = async () => {
    if (!ready || !campusId || !pointId) return;
    setBusy(true);
    try {
      const nm = name.trim() ? { name: name.trim() } : {};
      const m = proof === 'email'
        ? await api.verifyCollegeEmail({ campusId, email: email.trim(), code: emailCode, defaultHandoverPointId: pointId, type: role, ...nm })
        : await api.updateMe({ campusId, defaultHandoverPointId: pointId, ...(welcome ? { type: role } : {}), ...(proof === 'code' ? { joinCode: joinCode.trim() } : {}), ...nm });
      qc.setQueryData(['me'], m);
      toast.ok(welcome ? `Welcome, ${m.name.split(' ')[0]}!` : joining ? `You're verified at ${m.campus?.name}` : 'Pickup point saved');
      nav('/', { replace: true });
    } catch (e) { toast.error(e); } finally { setBusy(false); }
  };

  const verifiedLine = me?.verification.via === 'email' && me.verification.email
    ? `Verified with ${me.verification.email}${me.verification.until ? ` until ${new Date(me.verification.until).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}` : ''}`
    : null;

  return (
    <div className="page narrow">
      {welcome ? (
        <div className="welcome-hero">
          <Img src={img('thali')} alt="" eager />
          <div><h1>Welcome to Bell</h1><p>Find your college and where you'll collect your food.</p></div>
        </div>
      ) : <PageHeader title="Pickup point" sub="Where your food is handed over" back="/" />}

      {welcome && (
        <section className="card form-card">
          <label className="label" htmlFor="nm">Your name</label>
          <input id="nm" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="As your friends know you" autoComplete="name" />
          <span className="label">I am <span className="muted">(optional)</span></span>
          <div className="seg">
            {(['student', 'staff'] as const).map((t) => <button key={t} className={role === t ? 'on' : ''} onClick={() => setRole(role === t ? null : t)}>{t === 'student' ? 'Student' : 'Staff'}</button>)}
          </div>
        </section>
      )}

      <h2 className="section-title">Your college</h2>
      {campuses.isLoading ? <CardSkeletons n={1} /> : searching ? (
        <section className="card form-card">
          <label className="label" htmlFor="cs"><Search size={15} /> Search for your college</label>
          <input id="cs" className="input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="College name or city" autoComplete="off" autoFocus />
          {query.trim() && (results.length ? (
            <div className="choice-list" style={{ marginTop: 10 }}>
              {results.map((c) => (
                <button key={c.id} className={`choice ${c.id === campusId ? 'on' : ''}`} onClick={() => pickCollege(c)}>
                  <span className="choice-icon"><Building2 size={20} /></span>
                  <span className="grow"><b>{c.name}</b><small>{c.city}</small></span>
                </button>
              ))}
            </div>
          ) : <p className="muted small">No match. Bell is only at colleges that have joined it; ask your college to contact Bell.</p>)}
          {me?.campus && <button className="btn btn-ghost btn-sm" onClick={() => { setSearching(false); setQuery(''); }}>Keep {me.campus.name}</button>}
        </section>
      ) : college ? (
        <div className="choice-list">
          <div className="choice on">
            <span className="choice-icon"><Building2 size={20} /></span>
            <span className="grow"><b>{college.name}</b><small>{!joining && verifiedLine ? <><BadgeCheck size={13} /> {verifiedLine}</> : college.city}</small></span>
            <button className="btn btn-ghost btn-sm" onClick={() => setSearching(true)}>Change</button>
          </div>
        </div>
      ) : null}

      {!searching && proof === 'email' && college && (
        <section className="card form-card">
          <label className="label" htmlFor="em"><Mail size={15} /> Your college email</label>
          <input id="em" className="input" type="email" value={email} disabled={!!sentTo} onChange={(e) => setEmail(e.target.value)} placeholder={`you@${college.emailDomains[0]}`} autoComplete="email" inputMode="email" />
          <p className="muted small">We send a 6-digit code to prove you belong to {college.name}. Use your {college.emailDomains.map((d) => '@' + d).join(' or ')} address.</p>
          {!sentTo ? (
            <>
              <label className="check-row small">
                <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
                <span>I agree to Bell using this email only to check I belong to my college. It is never shown to kitchens, riders or desks.</span>
              </label>
              <button className="btn btn-outline" disabled={busy || !consent || !email.includes('@')} onClick={sendCode}>{busy ? <Spinner /> : 'Send code'}</button>
            </>
          ) : (
            <>
              <label className="label" htmlFor="ec">Code sent to {sentTo}</label>
              <input id="ec" className="input mono" value={emailCode} onChange={(e) => setEmailCode(e.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="6-digit code" inputMode="numeric" autoComplete="one-time-code" />
              <p className="muted small">Not there? Check spam, or <button className="link-btn" onClick={() => { setSentTo(undefined); setEmailCode(''); }}>change the email</button>.</p>
            </>
          )}
        </section>
      )}

      {!searching && proof === 'code' && college && (
        <section className="card form-card">
          <label className="label" htmlFor="jc"><KeyRound size={15} /> College code</label>
          <input id="jc" className="input mono" value={joinCode} onChange={(e) => setJoinCode(e.target.value.toUpperCase())} placeholder="Code from your college" autoComplete="off" autoCapitalize="characters" />
          <p className="muted small">{college.name} doesn't use college email on Bell yet. Find the code on your hostel notice board or in your class WhatsApp group.</p>
        </section>
      )}

      {!searching && profile.data && (['L2', 'L1', 'L3'] as Lane[]).map((lane) => groups[lane].length > 0 && (
        <section key={lane}>
          <h2 className="section-title">{LANE_LABEL[lane]}{!profile.data.lanes.find((l) => l.lane === lane)?.enabled && <span className="pill pill-muted">paused</span>}</h2>
          <div className="choice-list">
            {groups[lane].map((p) => {
              const Icon = LANE_ICON[lane];
              return (
                <button key={p.id} className={`choice ${p.id === pointId ? 'on' : ''}`} onClick={() => setPointId(p.id)}>
                  <span className="choice-icon"><Icon size={20} /></span>
                  <span className="grow"><b>{p.name}</b><small>{[p.block, p.womenOnly && "Women's hostel · collect from the warden", p.gateClosesAt && `Gate closes ${time(`2000-01-01T${p.gateClosesAt}:00+05:30`)}`, p.hasFreezer && 'Has freezer'].filter(Boolean).join(' · ') || ' '}</small></span>
                  {p.hasFreezer && <Snowflake size={16} className="muted" />}
                  {p.id === pointId && <Check className="brand" size={20} />}
                </button>
              );
            })}
          </div>
        </section>
      ))}

      {!searching && profile.data && (
        <p className="fine">Pick any desk you can reach; every run is open to you. Bags are handed over only against your bag code.</p>
      )}

      <div className="sticky-cta">
        <button className="btn btn-block btn-lg" disabled={!ready || searching} onClick={save}>
          {busy ? <Spinner /> : proof === 'email' ? 'Verify and continue' : welcome ? 'Start ordering' : 'Save pickup point'}
        </button>
      </div>
    </div>
  );
}
