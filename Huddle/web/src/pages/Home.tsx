import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQueries, useQuery } from '@tanstack/react-query';
import { Search, ChevronRight, Wallet, Users, Clock4, BellRing, MapPin, Timer, CalendarClock, PackageCheck } from 'lucide-react';
import { CardSkeletons, Empty, ErrorState, Img, useNow } from '../components/ui';
import { RunCard } from '../components/food';
import { AskBell } from '../components/ask';
import { api } from '../lib/api';
import { CATEGORIES, img, kitchenImage, runCover } from '../lib/images';
import { countdown, dayLabel, LANE_SHORT, minutesUntil, rupees, time } from '../lib/format';
import { useAuth, useCampus } from '../state/auth';
import { host } from '../integration/host';
import { useToast } from '../state/toast';
import type { Lane, RunSummary } from '../lib/types';

const LANES: Lane[] = ['L1', 'L2', 'L3'];
const SNAP_TIMES = ['08:00', '10:30', '13:00', '17:00', '20:00', '22:00', '23:30'];

export default function Home() {
  const { me } = useAuth();
  const campus = useCampus();
  const nav = useNavigate();
  const toast = useToast();
  const now = useNow(15_000);
  const [lane, setLane] = useState<Lane | 'all'>('all');
  const cid = me?.campus?.id;

  const laneRuns = useQueries({
    queries: LANES.map((l) => ({ queryKey: ['runs', cid, l], queryFn: () => api.runs(cid!, { lane: l }), enabled: !!cid, refetchInterval: 60_000 })),
  });
  const loading = laneRuns.some((q) => q.isLoading);
  const failed = laneRuns.find((q) => q.error);
  const all = useMemo(() => laneRuns.flatMap((q) => q.data ?? []).sort((a, b) => +new Date(a.readyAt) - +new Date(b.readyAt)), [laneRuns]);
  const shown = all.filter((r) => lane === 'all' || r.lane === lane);
  const openNow = shown.filter((r) => r.canOrder);
  const later = shown.filter((r) => !r.canOrder && r.status === 'scheduled').slice(0, 6);

  // Menus of the runs on screen, for cover photos and kitchen names.
  const detailIds = [...openNow, ...later].slice(0, 10).map((r) => r.id);
  const details = useQueries({ queries: detailIds.map((id) => ({ queryKey: ['run', id], queryFn: () => api.run(id), staleTime: 60_000 })) });
  const detailOf = (id: string) => details[detailIds.indexOf(id)]?.data;
  const card = (r: RunSummary) => {
    const d = detailOf(r.id);
    const kitchens = d ? [...new Set(d.menu.filter((m) => m.kitchenType !== 'instamart').map((m) => m.kitchenName))] : undefined;
    return <RunCard key={r.id} run={r} cover={runCover(d?.menu)} kitchens={kitchens} now={now} />;
  };

  const savings = useQuery({ queryKey: ['savings'], queryFn: api.savings, enabled: !!me, staleTime: 5 * 60_000 });
  const laneOn = (l: Lane) => campus.data?.lanes.find((x) => x.lane === l)?.enabled ?? true;

  const snap = async (t: string) => {
    if (!cid) return;
    const l: Lane = lane === 'all' ? (me?.pickupPoint?.lane ?? 'L2') : lane;
    try {
      const r = await api.snap(cid, l, t);
      if (r.run) nav(`/run/${r.run.id}`); else toast.error(new Error(`No ${LANE_SHORT[l].toLowerCase()} run with space near ${t}. ${r.alternative}.`));
    } catch (e) { toast.error(e); }
  };

  const first = me?.name && me.name !== 'Bell user' ? me.name.split(' ')[0] : null;

  // Inside Swiggy: one clear path. Next run, the runs taking orders, what's coming up.
  if (host.embedded) {
    return (
      <div className="page home home-embed">
        <section className="container">
          <h1 className="greet">{first ? `Hungry, ${first}?` : 'Order with your hostel'}</h1>
          <p className="muted embed-lede">Pre-order before the cut-off. Your bag comes to {me?.pickupPoint?.name ?? 'your hostel desk'} with everyone else's, on one Swiggy bike. ₹0 delivery fee.</p>
        </section>
        {openNow[0] && (
          <section className="container">
            <NextRun run={openNow[0]} cover={runCover(detailOf(openNow[0].id)?.menu)} point={me?.pickupPoint?.name} now={now} />
          </section>
        )}
        <section className="container">
          <h2 className="section-title">Taking orders <span className="section-sub">{openNow.length ? `${openNow.length} run${openNow.length > 1 ? 's' : ''}` : ''}</span></h2>
          {failed?.error ? <ErrorState error={failed.error} retry={() => laneRuns.forEach((q) => q.refetch())} />
            : loading ? <div className="grid-runs"><CardSkeletons n={2} /></div>
            : openNow.length ? <div className="grid-runs">{openNow.map(card)}</div>
            : <Empty image={img('filter-coffee')} title="No run is taking orders right now"
                text={later[0] ? `Next: ${later[0].name}, order from ${time(later[0].opensAt)} until ${time(later[0].orderBy)}.` : 'Check back tomorrow.'} />}
          {later.length > 0 && (<>
            <h2 className="section-title">Coming up</h2>
            <div className="grid-runs">{later.slice(0, 3).map(card)}</div>
          </>)}
        </section>
      </div>
    );
  }

  return (
    <div className="page home">
      <section className="home-top container">
        <h1 className="greet">{first ? `Hungry, ${first}?` : 'What are you craving?'}</h1>
        <Link to="/search" className="searchbar"><Search size={20} /><span>Search for dishes or kitchens</span></Link>
      </section>

      <section className="container"><AskBell /></section>

      {openNow[0] && (
        <section className="container">
          <NextRun run={openNow[0]} cover={runCover(detailOf(openNow[0].id)?.menu)} point={me?.pickupPoint?.name} now={now} />
        </section>
      )}

      {savings.data && savings.data.allTime.orders === 0 && (
        <section className="container">
          <ol className="how">
            <li><span className="how-icon"><CalendarClock size={20} /></span><b>Order before the cut-off</b><small>Each run has a fixed "order by" time. Cancel free until then.</small></li>
            <li><span className="how-icon"><Wallet size={20} /></span><b>Cooked as one batch</b><small>Everyone at your desk shares one trip, so the fee is lower.</small></li>
            <li><span className="how-icon"><PackageCheck size={20} /></span><b>Collect your own bag</b><small>We alert you when it reaches your desk. Scan its code to take it.</small></li>
          </ol>
        </section>
      )}

      <section className="container">
        <div className="banners" role="region" aria-label="Highlights">
          <Link to={openNow[0] ? `/run/${openNow[0].id}` : '/search'} className="banner banner-orange">
            <div className="banner-copy">
              <span className="banner-kicker">Pre-order and save</span>
              <h2>{savings.data?.allTime.savedPaise ? `You've saved ${rupees(savings.data.allTime.savedPaise)}` : 'Lower fees than on-demand delivery'}</h2>
              <p>Every run shares one trip, so you pay less.</p>
              <span className="banner-cta">Order now <ChevronRight size={16} /></span>
            </div>
            <Img src={img('biryani')} alt="" className="banner-img" eager />
          </Link>
          <Link to={openNow[0] ? `/run/${openNow[0].id}` : '/'} className="banner banner-green">
            <div className="banner-copy">
              <span className="banner-kicker">Bell Share</span>
              <h2>Order with your room</h2>
              <p>One link, everyone pays their own share. Bring enough friends and the host's fee is free.</p>
              <span className="banner-cta">Start a group <Users size={16} /></span>
            </div>
            <Img src={img('kothu-parotta')} alt="" className="banner-img" />
          </Link>
          <Link to="/last-bite" className="banner banner-plum">
            <div className="banner-copy">
              <span className="banner-kicker">Last-Bite</span>
              <h2>Half price, right now</h2>
              <p>Bags not collected in time go on sale at your pickup point.</p>
              <span className="banner-cta">See the shelf <Clock4 size={16} /></span>
            </div>
            <Img src={img('gulab-jamun')} alt="" className="banner-img" />
          </Link>
        </div>
      </section>

      {(me?.creditBalancePaise ?? 0) > 0 && (
        <section className="container">
          <Link to="/account/credits" className="credit-strip"><Wallet size={20} /><span><b>{rupees(me!.creditBalancePaise)} Bell credit</b> is applied at checkout automatically</span><ChevronRight size={18} /></Link>
        </section>
      )}

      <section className="container">
        <h2 className="section-title">What's on your mind?</h2>
        <div className="cats">
          {CATEGORIES.map((c) => (
            <Link key={c.label} to={`/search?q=${encodeURIComponent(c.q)}&label=${encodeURIComponent(c.label)}`} className="cat">
              <Img src={img(c.slug)} alt="" /><span>{c.label}</span>
            </Link>
          ))}
        </div>
      </section>

      <section className="container">
        <div className="lane-tabs" role="tablist" aria-label="Pickup type">
          <button role="tab" aria-selected={lane === 'all'} className={lane === 'all' ? 'on' : ''} onClick={() => setLane('all')}>All runs</button>
          {LANES.map((l) => (
            <button role="tab" key={l} aria-selected={lane === l} className={lane === l ? 'on' : ''} onClick={() => setLane(l)} disabled={!laneOn(l)} title={laneOn(l) ? undefined : 'Paused by your college'}>
              {LANE_SHORT[l]}{!laneOn(l) && ' · paused'}
            </button>
          ))}
        </div>

        <h2 className="section-title">Order now <span className="section-sub">{openNow.length ? `${openNow.length} run${openNow.length > 1 ? 's' : ''} taking orders` : ''}</span></h2>
        {failed?.error ? <ErrorState error={failed.error} retry={() => laneRuns.forEach((q) => q.refetch())} />
          : loading ? <div className="grid-runs"><CardSkeletons n={3} /></div>
          : openNow.length ? <div className="grid-runs">{openNow.map(card)}</div>
          : <Empty image={img('filter-coffee')} title="No run is taking orders right now"
              text={later[0] ? `Next: ${later[0].name} takes orders from ${dayLabel(later[0].opensAt).toLowerCase()} ${time(later[0].opensAt)} until ${time(later[0].orderBy)}, and reaches your desk at ${time(later[0].readyAt)}.` : 'Nothing more is scheduled today. Runs open a few hours before they arrive, so check back tomorrow.'} />}

        {later.length > 0 && (<>
          <h2 className="section-title">Coming up</h2>
          <div className="grid-runs">{later.map(card)}</div>
        </>)}
      </section>

      <section className="container">
        <div className="snap card">
          <div className="snap-head"><BellRing size={20} className="brand" /><div><h2>Want food at a time?</h2><p className="muted">We'll put you on the nearest run with space.</p></div></div>
          <div className="chips-row">{SNAP_TIMES.map((t) => <button key={t} className="chip chip-btn" onClick={() => snap(t)}>{time(`2000-01-01T${t}:00+05:30`)}</button>)}</div>
        </div>
      </section>

      {campus.data && campus.data.kitchens.length > 0 && (
        <section className="container">
          <h2 className="section-title">Kitchens on {campus.data.name.split(' ').slice(0, 2).join(' ')}</h2>
          <div className="kitchens">
            {campus.data.kitchens.map((k) => (
              <Link key={k.id} to={`/search?kitchen=${k.id}&label=${encodeURIComponent(k.name)}`} className="kitchen">
                <Img src={kitchenImage(k.name, k.type)} alt="" />
                <div><b>{k.name}</b><small>{k.type === 'instamart' ? 'Instamart add-ons' : k.type.replace(/_/g, ' ')}{k.opensAt ? ` · ${time(`2000-01-01T${k.opensAt}+05:30`)}–${time(`2000-01-01T${k.closesAt}+05:30`)}` : ''}</small></div>
              </Link>
            ))}
          </div>
        </section>
      )}

      <footer className="container home-foot">
        <p><b>Bell</b> · pre-order campus food, collect at a known time and place.</p>
        <Link to="/about">Photo credits and about</Link>
      </footer>
    </div>
  );
}

/** The soonest run still taking orders, with a live cut-off ring. */
function NextRun({ run, cover, point, now }: { run: RunSummary; cover: string; point?: string; now: number }) {
  const left = Math.max(0, minutesUntil(run.orderBy, now));
  // The ring empties over the last three hours before the cut-off.
  const frac = Math.min(1, left / 180);
  const R = 30; const C = 2 * Math.PI * R;
  const urgent = left <= 20;
  return (
    <Link to={`/run/${run.id}`} className={`next-run ${urgent ? 'next-run-urgent' : ''}`} aria-label={`${run.name}: ${countdown(run.orderBy, now)} left to order`}>
      <Img src={cover} alt="" className="next-run-bg" eager />
      <div className="next-run-ring" aria-hidden="true">
        <svg viewBox="0 0 72 72" width="72" height="72">
          <circle cx="36" cy="36" r={R} className="ring-track" />
          <circle cx="36" cy="36" r={R} className="ring-fill" strokeDasharray={C} strokeDashoffset={C * (1 - frac)} />
        </svg>
        <span><b>{left < 60 ? left : countdown(run.orderBy, now).split(' ')[0]}</b><small>{left < 60 ? 'min' : 'left'}</small></span>
      </div>
      <div className="next-run-copy">
        <span className="next-run-kicker"><Timer size={13} /> {urgent ? 'Closing soon' : 'Next run taking orders'}</span>
        <h2>{run.name}</h2>
        <p>Order by {time(run.orderBy)} · ready {time(run.readyAt)}</p>
        <p className="next-run-point"><MapPin size={13} /> <span>{point ?? 'Your pickup point'}</span> · {run.placesLeft} left</p>
      </div>
      <span className="next-run-cta" aria-hidden="true"><ChevronRight size={20} /></span>
    </Link>
  );
}
