import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, Check, DoorOpen, KeyRound, Store, Snowflake } from 'lucide-react';
import { CardSkeletons, Img, PageHeader, Spinner } from '../components/ui';
import { api } from '../lib/api';
import { img } from '../lib/images';
import { LANE_LABEL, time } from '../lib/format';
import { useAuth } from '../state/auth';
import { useToast } from '../state/toast';
import type { Lane } from '../lib/types';

const LANE_ICON = { L1: Store, L2: Building2, L3: DoorOpen } as const;

/** Pick a college and a default pickup point. `welcome` is the first-run version with a name field. */
export default function Location({ welcome = false }: { welcome?: boolean }) {
  const { me } = useAuth();
  const qc = useQueryClient();
  const nav = useNavigate();
  const toast = useToast();
  const campuses = useQuery({ queryKey: ['campuses'], queryFn: api.campuses });
  const [campusId, setCampusId] = useState<string>();
  const [pointId, setPointId] = useState<string>();
  const [name, setName] = useState('');
  const [type, setType] = useState<'student' | 'staff' | 'visitor'>('student');
  const [busy, setBusy] = useState(false);
  const [joinCode, setJoinCode] = useState('');

  useEffect(() => {
    if (me) { setCampusId((c) => c ?? me.campus?.id); setPointId((p) => p ?? me.pickupPoint?.id); setName((n) => n || (me.name === 'Bell user' ? '' : me.name)); setType(me.type); }
  }, [me]);
  useEffect(() => { if (!campusId && campuses.data?.length) setCampusId(campuses.data[0].id); }, [campuses.data, campusId]);

  const profile = useQuery({ queryKey: ['campus', campusId], queryFn: () => api.campus(campusId!), enabled: !!campusId });
  const groups = useMemo(() => {
    const g: Record<Lane, typeof pts> = { L1: [], L2: [], L3: [] };
    const pts = profile.data?.pickupPoints ?? [];
    pts.forEach((p) => g[p.lane].push(p));
    return g;
  }, [profile.data]);

  // Joining a college (or switching before the first order) needs the college's code.
  const joining = !!campusId && campusId !== me?.campus?.id;
  const save = async () => {
    if (!campusId || !pointId || (joining && !joinCode.trim())) return;
    setBusy(true);
    try {
      const m = await api.updateMe({ campusId, defaultHandoverPointId: pointId, type, ...(joining ? { joinCode: joinCode.trim() } : {}), ...(name.trim() ? { name: name.trim() } : {}) });
      qc.setQueryData(['me'], m);
      toast.ok(welcome ? `Welcome, ${m.name.split(' ')[0]}!` : 'Pickup point saved');
      nav('/', { replace: true });
    } catch (e) { toast.error(e); } finally { setBusy(false); }
  };

  return (
    <div className="page narrow">
      {welcome ? (
        <div className="welcome-hero">
          <Img src={img('thali')} alt="" eager />
          <div><h1>Welcome to Bell</h1><p>Tell us where you'll collect your food.</p></div>
        </div>
      ) : <PageHeader title="Pickup point" sub="Where your food is handed over" back="/" />}

      {welcome && (
        <section className="card form-card">
          <label className="label" htmlFor="nm">Your name</label>
          <input id="nm" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="As your friends know you" autoComplete="name" />
          <span className="label">I am</span>
          <div className="seg">
            {(['student', 'staff', 'visitor'] as const).map((t) => <button key={t} className={type === t ? 'on' : ''} onClick={() => setType(t)}>{t[0].toUpperCase() + t.slice(1)}</button>)}
          </div>
        </section>
      )}

      <h2 className="section-title">Your college</h2>
      {campuses.isLoading ? <CardSkeletons n={1} /> : (
        <div className="choice-list">
          {campuses.data?.map((c) => {
            const locked = !!me?.campus && me.canChangeCampus === false && c.id !== me.campus.id;
            return (
            <button key={c.id} className={`choice ${c.id === campusId ? 'on' : ''}`} disabled={locked} onClick={() => { setCampusId(c.id); setPointId(undefined); }}>
              <span className="choice-icon"><Building2 size={20} /></span>
              <span className="grow"><b>{c.name}</b><small>{locked ? 'Ask your college to move your account' : c.city}</small></span>
              {c.id === campusId && <Check className="brand" size={20} />}
            </button>
            );
          })}
        </div>
      )}

      {joining && (
        <section className="card form-card">
          <label className="label" htmlFor="jc"><KeyRound size={15} /> College code</label>
          <input id="jc" className="input mono" value={joinCode} onChange={(e) => setJoinCode(e.target.value.toUpperCase())} placeholder="e.g. KAVERI26" autoComplete="off" autoCapitalize="characters" />
          <p className="muted small">Bell is only for students and staff of your college. Find the code on your hostel notice board or in your class WhatsApp group.</p>
        </section>
      )}

      {profile.data && (['L2', 'L1', 'L3'] as Lane[]).map((lane) => groups[lane].length > 0 && (
        <section key={lane}>
          <h2 className="section-title">{LANE_LABEL[lane]}{!profile.data.lanes.find((l) => l.lane === lane)?.enabled && <span className="pill pill-muted">paused</span>}</h2>
          <div className="choice-list">
            {groups[lane].map((p) => {
              const Icon = LANE_ICON[lane];
              const residentsOnly = p.womenOnly && !me?.womenOnlyAccess;
              return (
                <button key={p.id} className={`choice ${p.id === pointId ? 'on' : ''}`} disabled={residentsOnly} onClick={() => setPointId(p.id)}>
                  <span className="choice-icon"><Icon size={20} /></span>
                  <span className="grow"><b>{p.name}</b><small>{[p.block, p.womenOnly && (residentsOnly ? 'Verified residents only' : 'Women only'), p.gateClosesAt && `Gate closes ${time(`2000-01-01T${p.gateClosesAt}:00+05:30`)}`, p.hasFreezer && 'Has freezer'].filter(Boolean).join(' · ') || ' '}</small></span>
                  {p.hasFreezer && <Snowflake size={16} className="muted" />}
                  {p.id === pointId && <Check className="brand" size={20} />}
                </button>
              );
            })}
          </div>
        </section>
      ))}

      {profile.data && groups.L2.some((p) => p.womenOnly) && !me?.womenOnlyAccess && (
        <p className="fine">Live in the women's hostel? Ask your warden to add your phone number; the hostel desk then unlocks here.</p>
      )}

      <div className="sticky-cta">
        <button className="btn btn-block btn-lg" disabled={!campusId || !pointId || busy || (joining && !joinCode.trim())} onClick={save}>{busy ? <Spinner /> : welcome ? 'Start ordering' : 'Save pickup point'}</button>
      </div>
    </div>
  );
}
