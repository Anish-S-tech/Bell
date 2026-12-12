import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQueries } from '@tanstack/react-query';
import { Search as SearchIcon, X, Clock } from 'lucide-react';
import { CardSkeletons, Empty, Img, useNow } from '../components/ui';
import { DishRow } from '../components/food';
import { api } from '../lib/api';
import { CATEGORIES, img } from '../lib/images';
import { countdown, dayLabel, time } from '../lib/format';
import { useAuth } from '../state/auth';
import type { Lane, MenuItem, RunDetail } from '../lib/types';

const LANES: Lane[] = ['L1', 'L2', 'L3'];

export default function Search() {
  const { me } = useAuth();
  const [params, setParams] = useSearchParams();
  const now = useNow(30_000);
  const q = params.get('q') ?? '';
  const kitchen = params.get('kitchen');
  const label = params.get('label');
  const [text, setText] = useState(label && !kitchen ? '' : q);
  const cid = me?.campus?.id;

  const runs = useQueries({ queries: LANES.map((l) => ({ queryKey: ['runs', cid, l], queryFn: () => api.runs(cid!, { lane: l }), enabled: !!cid })) });
  const candidates = runs.flatMap((r) => r.data ?? []).filter((r) => r.canOrder || r.status === 'scheduled')
    .sort((a, b) => Number(b.canOrder) - Number(a.canOrder) || +new Date(a.readyAt) - +new Date(b.readyAt)).slice(0, 12);
  const details = useQueries({ queries: candidates.map((r) => ({ queryKey: ['run', r.id], queryFn: () => api.run(r.id), staleTime: 60_000 })) });
  const loading = runs.some((r) => r.isLoading) || details.some((d) => d.isLoading);

  const active = !!(q || kitchen);
  const results = useMemo(() => {
    if (!active) return [];
    const terms = q.toLowerCase().split('|').map((t) => t.trim()).filter(Boolean);
    const match = (m: MenuItem) => (kitchen ? m.kitchenId === kitchen : true)
      && (!terms.length || terms.some((t) => m.name.toLowerCase().includes(t) || m.kitchenName.toLowerCase().includes(t)));
    return details.map((d) => d.data).filter((d): d is RunDetail => !!d)
      .map((run) => ({ run, items: run.menu.filter(match) })).filter((x) => x.items.length);
  }, [details, q, kitchen, active]);

  const submit = (v: string) => { const t = v.trim(); setParams(t ? { q: t } : {}); };

  return (
    <div className="page narrow">
      <form className="search-head" onSubmit={(e) => { e.preventDefault(); submit(text); }}>
        <label className="searchbar searchbar-input">
          <SearchIcon size={20} />
          <input autoFocus={!active} value={text} onChange={(e) => setText(e.target.value)} placeholder="Search for dishes or kitchens" aria-label="Search" enterKeyHint="search" />
          {(text || active) && <button type="button" className="icon-btn" aria-label="Clear" onClick={() => { setText(''); setParams({}); }}><X size={18} /></button>}
        </label>
      </form>

      {label && <h1 className="search-title">{label}</h1>}

      {!active ? (<>
        <h2 className="section-title">Popular on campus</h2>
        <div className="cat-grid">
          {CATEGORIES.map((c) => (
            <Link key={c.label} to={`/search?q=${encodeURIComponent(c.q)}&label=${encodeURIComponent(c.label)}`} className="cat-tile">
              <Img src={img(c.slug)} alt="" /><span>{c.label}</span>
            </Link>
          ))}
        </div>
      </>) : loading && !results.length ? <CardSkeletons n={2} />
        : results.length === 0 ? <Empty image={img('noodles')} title="Nothing on today's runs" text="Try another dish, or check back when the next run opens." />
        : results.map(({ run, items }) => (
          <section key={run.id} className="card search-group">
            <Link to={`/run/${run.id}`} className="search-group-head">
              <div><b>{run.name}</b><small><Clock size={12} /> {dayLabel(run.readyAt)} · ready {time(run.readyAt)}</small></div>
              <span className={`pill ${run.canOrder ? 'pill-ok' : 'pill-muted'}`}>{run.canOrder ? `${countdown(run.orderBy, now)} left` : 'Opens soon'}</span>
            </Link>
            {items.map((d) => <DishRow key={d.id} dish={d} run={run} orderable={run.canOrder} />)}
          </section>
        ))}
    </div>
  );
}
