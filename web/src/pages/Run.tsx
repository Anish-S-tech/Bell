import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Clock, MapPin, ChevronDown, Users, Search, TrendingUp, Timer, Share2, Check } from 'lucide-react';
import { Empty, ErrorState, Img, Sheet, Skeleton, Spinner, useNow } from '../components/ui';
import { DishRow } from '../components/food';
import { SwiggyCompareCard, SwiggyFallback } from '../components/swiggy';
import { api } from '../lib/api';
import { img, kitchenImage, runCover } from '../lib/images';
import { countdown, dayLabel, LANE_LABEL, time } from '../lib/format';
import { useAuth } from '../state/auth';
import { mainKitchenOf, pickPoint, useCart } from '../state/cart';
import { useToast } from '../state/toast';
import type { MenuItem } from '../lib/types';

export default function Run() {
  const { id = '' } = useParams();
  const nav = useNavigate();
  const toast = useToast();
  const { me } = useAuth();
  const cart = useCart();
  const now = useNow(15_000);
  const run = useQuery({ queryKey: ['run', id], queryFn: () => api.run(id), refetchInterval: 30_000 });
  const [pickOpen, setPickOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [q, setQ] = useState('');
  const [kitchen, setKitchen] = useState<string>('all');
  const [best, setBest] = useState(false);
  const [busy, setBusy] = useState(false);
  const [chosen, setChosen] = useState<string>();

  const r = run.data;
  const sameRun = cart.cart.runId === id;
  const points = r?.pickupPoints ?? [];
  // The point used for this run: the cart's choice, else the user's pick, else the saved
  // default; always one that can take the cart's kitchen.
  const cartKitchen = sameRun ? mainKitchenOf(cart.cart) : undefined;
  const pointId = pickPoint(points, cartKitchen, sameRun ? cart.cart.pointId : undefined, chosen, me?.pickupPoint?.id);
  const point = points.find((p) => p.id === pointId);
  const kitchenName = (kid: string | null) => r?.menu.find((m) => m.kitchenId === kid)?.kitchenName;
  useEffect(() => { if (sameRun && pointId && cart.cart.pointId !== pointId) cart.setPoint(pointId); }, [sameRun, pointId]); // eslint-disable-line react-hooks/exhaustive-deps

  // For the "closed" state: the next run of this kind that is or will be taking orders.
  const later = useQuery({ queryKey: ['runs', me?.campus?.id, r?.lane], queryFn: () => api.runs(me!.campus!.id, { lane: r!.lane }), enabled: !!me?.campus && !!r && !r.canOrder });
  const nextRun = later.data?.find((x) => x.id !== id && (x.canOrder || x.status === 'scheduled') && (!r || +new Date(x.readyAt) > +new Date(r.readyAt) || x.canOrder));

  const activity = useQuery({ queryKey: ['activity', id, pointId], queryFn: () => api.activity(id, pointId!), enabled: !!pointId && !!r });

  const kitchens = useMemo(() => {
    const m = new Map<string, { name: string; type: string; items: MenuItem[] }>();
    r?.menu.forEach((d) => { if (!m.has(d.kitchenId)) m.set(d.kitchenId, { name: d.kitchenName, type: d.kitchenType, items: [] }); m.get(d.kitchenId)!.items.push(d); });
    return [...m.entries()];
  }, [r]);
  const mainKitchens = kitchens.filter(([, k]) => k.type !== 'instamart');
  const filtered = kitchens
    .filter(([kid]) => kitchen === 'all' || kid === kitchen)
    .map(([kid, k]) => [kid, { ...k, items: k.items.filter((d) => (!best || d.featured) && (!q || d.name.toLowerCase().includes(q.toLowerCase()))) }] as const)
    .filter(([, k]) => k.items.length);

  if (run.error) return <div className="page"><ErrorState error={run.error} retry={() => run.refetch()} /></div>;
  if (!r) return <div className="page"><Skeleton h={260} r={0} /><div className="container" style={{ paddingTop: 16 }}><Skeleton h={24} w="60%" /><Skeleton h={16} w="40%" /></div></div>;

  const startGroup = async (kitchenId: string) => {
    if (!pointId) return;
    setBusy(true);
    try {
      const link = await api.createShareLink({ runId: r.id, kitchenId, handoverPointId: pointId });
      nav(`/g/${link.code}?new=1`);
    } catch (e) { toast.error(e); } finally { setBusy(false); setShareOpen(false); }
  };
  const waitlist = async () => {
    try { const w = await api.waitlist(r.id); toast.ok(`You're on the waitlist (${w.waiting} waiting). We'll add a vehicle at ${w.vehicleAddedAt}.`); } catch (e) { toast.error(e); }
  };

  const closed = !r.canOrder;
  return (
    <div className="page run-page">
      <div className="run-hero">
        <Img src={runCover(r.menu)} alt="" eager />
        <div className="run-hero-shade" />
        <button className="icon-btn run-back" onClick={() => nav(-1)} aria-label="Back"><ArrowLeft size={22} /></button>
        <div className="container run-hero-copy">
          <span className="pill pill-glass">{LANE_LABEL[r.lane]}{r.womenOnly ? " · Women's hostel" : ''}</span>
          <h1>{r.name}</h1>
          <p>{dayLabel(r.readyAt)} · ready {time(r.readyAt)}–{time(r.windowEndAt)}</p>
        </div>
      </div>

      <div className="container run-body">
        <div className="card run-info">
          <div className="run-stats">
            <div><Timer size={18} /><b>{r.canOrder ? countdown(r.orderBy, now) : 'Closed'}</b><small>{r.canOrder ? `to order (by ${time(r.orderBy)})` : 'for orders'}</small></div>
            <div><Clock size={18} /><b>{time(r.readyAt)}</b><small>{r.windowEndAt ? `ready until ${time(r.windowEndAt)}` : ''}</small></div>
            <div><Users size={18} /><b>{r.placesLeft}</b><small>places left</small></div>
          </div>
          <button className="point-picker" onClick={() => setPickOpen(true)} disabled={!!(sameRun && cart.cart.shareCode)}>
            <MapPin size={18} className="brand" />
            <span className="grow"><small>Collect at</small><b>{sameRun && cart.cart.shareCode ? 'Your group’s pickup point' : point?.name ?? 'Choose a pickup point'}</b></span>
            <ChevronDown size={18} />
          </button>
          {activity.data && (
            <p className="activity"><TrendingUp size={16} />{activity.data.ordersAtYourPoint
              ? <>{activity.data.ordersAtYourPoint} {activity.data.ordersAtYourPoint === 1 ? 'person has' : 'people have'} ordered for {point?.name}{activity.data.topDish ? <> · most ordered: <b>{activity.data.topDish}</b></> : ''}</>
              : <>Be the first to order for {point?.name}</>}
            </p>
          )}
        </div>

        {r.status !== 'cancelled' && (
          <SwiggyCompareCard runId={r.id} onAdd={r.canOrder ? (id) => {
            const d = r.menu.find((m) => m.id === id);
            if (!d) return;
            if (cart.conflictFor(r.id, d)) { toast.error(new Error('Your cart has dishes from another run or kitchen. Open the dish below to replace them.')); return; }
            cart.add(r, d); toast.ok(`${d.name} added`);
          } : undefined} />
        )}

        <ol className="run-steps" aria-label="How this run works">
          <li className={r.canOrder ? 'on' : 'done'}><b>Order by {time(r.orderBy)}</b><small>Cancel free until then</small></li>
          <li className={!r.canOrder && ['locked', 'dispatched'].includes(r.status) ? 'on' : ['at_handover', 'closed'].includes(r.status) ? 'done' : ''}><b>Kitchen cooks</b><small>One batch for your desk</small></li>
          <li className={r.status === 'at_handover' ? 'on' : r.status === 'closed' ? 'done' : ''}><b>At your desk {time(r.readyAt)}</b><small>We alert you when it lands</small></li>
          <li><b>Collect by {time(r.windowEndAt)}</b><small>Later bags go to Last-Bite</small></li>
        </ol>

        {closed && (
          <div className="notice">
            {r.status === 'scheduled' ? <>Orders open at <b>{time(r.opensAt)}</b>{dayLabel(r.opensAt) !== 'Today' ? ` ${dayLabel(r.opensAt).toLowerCase()}` : ''}. You can look at the menu now.</>
              : r.placesLeft <= 0 && r.status === 'open' ? <>This run is full. <button className="link" onClick={waitlist}>Join the waitlist</button></>
              : r.status === 'cancelled' ? <>This run was cancelled. Anyone who paid is refunded in full.</>
              : <>Orders closed at {time(r.orderBy)}. The kitchen is cooking this batch now.</>}
            {r.status !== 'scheduled' && (nextRun
              ? <> Next: <button className="link" onClick={() => nav(`/run/${nextRun.id}`)}>{nextRun.name}</button>{nextRun.canOrder ? `, order by ${time(nextRun.orderBy)}` : `, orders open ${dayLabel(nextRun.opensAt).toLowerCase()} ${time(nextRun.opensAt)}`}.</>
              : later.data ? <> No more {LANE_LABEL[r.lane].toLowerCase()} runs today. Check back tomorrow.</> : null)}
          </div>
        )}
        {closed && r.status !== 'scheduled' && (
          <SwiggyFallback returnTo={`/run/${r.id}`} nextRun={nextRun}
            query={activity.data?.topDish ?? r.menu.find((d) => d.featured)?.name ?? r.menu[0]?.name ?? 'meals'} />
        )}

        {r.canOrder && mainKitchens.length > 0 && (
          <div className="offers">
            <button className="offer" onClick={() => (mainKitchens.length === 1 ? startGroup(mainKitchens[0][0]) : setShareOpen(true))} disabled={busy}>
              <span className="offer-icon"><Share2 size={18} /></span>
              <span><b>Order as a group</b><small>Share one link; everyone pays their own share</small></span>
              {busy && <Spinner />}
            </button>
            {sameRun && cart.cart.shareCode && <div className="offer offer-on"><span className="offer-icon"><Check size={18} /></span><span><b>Ordering into group {cart.cart.shareCode}</b><small><button className="link" onClick={() => cart.setShareCode(null)}>Order on my own instead</button></small></span></div>}
          </div>
        )}

        <div className="menu-tools">
          <label className="menu-search"><Search size={18} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search the menu" aria-label="Search the menu" /></label>
          <div className="chips-row">
            <button className={`chip chip-btn ${best ? 'on' : ''}`} onClick={() => setBest((b) => !b)}>Bestsellers</button>
            {kitchens.length > 1 && <button className={`chip chip-btn ${kitchen === 'all' ? 'on' : ''}`} onClick={() => setKitchen('all')}>All kitchens</button>}
            {kitchens.length > 1 && kitchens.map(([kid, k]) => <button key={kid} className={`chip chip-btn ${kitchen === kid ? 'on' : ''}`} onClick={() => setKitchen(kid)}>{k.name}</button>)}
          </div>
        </div>

        {filtered.length === 0 ? <Empty image={img('thali')} title="No dishes match" text="Try another search or filter." /> : filtered.map(([kid, k]) => (
          <section key={kid} className="menu-section">
            <div className="menu-section-head">
              <Img src={kitchenImage(k.name, k.type)} alt="" />
              <div><h2>{k.name}</h2><p>{k.type === 'instamart' ? 'Instamart add-ons ride along with your order, no extra fee' : `${k.items.length} dish${k.items.length > 1 ? 'es' : ''}`}</p></div>
            </div>
            {k.items.map((d) => <DishRow key={d.id} dish={d} run={r} orderable={r.canOrder} />)}
          </section>
        ))}
        <p className="fine center">One order takes food from one kitchen, plus Instamart add-ons. Prices include taxes.</p>
      </div>

      <Sheet open={pickOpen} onClose={() => setPickOpen(false)} title="Collect at">
        <div className="choice-list">
          {points.map((p) => (
            <button key={p.id} className={`choice ${p.id === pointId ? 'on' : ''}`} disabled={!!(cartKitchen && p.kitchenId && p.kitchenId !== cartKitchen)}
              onClick={() => { setChosen(p.id); if (sameRun) cart.setPoint(p.id); setPickOpen(false); }}>
              <span className="choice-icon"><MapPin size={18} /></span>
              <span className="grow"><b>{p.name}</b><small>{[p.kitchenId && `Only ${kitchenName(p.kitchenId) ?? 'its own kitchen'}'s food`, p.womenOnly && "Women's hostel · collect from the warden", p.hasFreezer && 'Has freezer'].filter(Boolean).join(' · ') || ' '}</small></span>
              {p.id === pointId && <Check size={18} className="brand" />}
            </button>
          ))}
        </div>
      </Sheet>

      <Sheet open={shareOpen} onClose={() => setShareOpen(false)} title="Which kitchen is the group ordering from?">
        <div className="choice-list">
          {mainKitchens.map(([kid, k]) => (
            <button key={kid} className="choice" onClick={() => startGroup(kid)} disabled={busy}>
              <Img src={kitchenImage(k.name, k.type)} alt="" className="choice-thumb" />
              <span className="grow"><b>{k.name}</b><small>{k.items.length} dishes</small></span>
            </button>
          ))}
        </div>
      </Sheet>
    </div>
  );
}
