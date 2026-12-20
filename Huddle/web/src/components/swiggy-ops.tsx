/**
 * Swiggy for Bell ops (doc.txt 11 and 12), on the ops person's linked Swiggy account, which acts
 * as Bell's own Swiggy account.
 *
 *  - Scout kitchens: Swiggy restaurants near a college, with rating, distance and menu; link one to
 *    a Bell kitchen so students see its live Swiggy prices. Inviting it happens outside the app.
 *
 * Bell's batches do not go through Swiggy's MCP. They ride Swiggy's fleet as dispatch jobs over
 * the signed platform API; ops watch them in the "Swiggy dispatch" card on the Ops tab.
 */
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MapPinned, Search, Star, Clock } from 'lucide-react';
import { Skeleton } from './ui';
import { PoweredBySwiggy, SwiggyGate, SwiggyTestBadge } from './swiggy';
import { api } from '../lib/api';
import { useToast } from '../state/toast';

export function SwiggyOpsCards() {
  return (
    <SwiggyGate returnTo="/partner?tab=ops" text="Connect the Swiggy account Bell uses, to scout kitchens near a college.">
      {() => <ScoutCard />}
    </SwiggyGate>
  );
}

function CollegePicker({ value, onChange }: { value: string | undefined; onChange: (id: string) => void }) {
  const campuses = useQuery({ queryKey: ['campuses'], queryFn: api.campuses });
  return (
    <select className="input input-sm" value={value ?? ''} onChange={(e) => onChange(e.target.value)} aria-label="College">
      <option value="" disabled>Choose a college</option>
      {campuses.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
    </select>
  );
}

function ScoutCard() {
  const toast = useToast();
  const qc = useQueryClient();
  const [campusId, setCampusId] = useState<string>();
  const [typed, setTyped] = useState('biryani');
  const [term, setTerm] = useState('');
  const scout = useQuery({ queryKey: ['scout', campusId, term], queryFn: () => api.opsScout({ campusId: campusId!, q: term }), enabled: !!campusId && term.length >= 2, retry: false });
  const [linking, setLinking] = useState<string | null>(null);
  const link = async (kitchenId: string, restaurantId: string | null) => {
    setLinking(kitchenId);
    try { await api.opsLinkKitchen(kitchenId, restaurantId); toast.ok(restaurantId ? 'Kitchen linked to its Swiggy restaurant' : 'Link removed'); qc.invalidateQueries({ queryKey: ['scout'] }); } catch (e) { toast.error(e); } finally { setLinking(null); }
  };
  const kitchens = (scout.data?.kitchens ?? []).filter((k) => k.name);
  return (
    <section className="card span-2">
      <div className="row-between"><h3><MapPinned size={18} /> Find kitchens near a college</h3><span className="row-gap"><SwiggyTestBadge /><PoweredBySwiggy /></span></div>
      <p className="muted small">Swiggy restaurants delivering near the college's pickup points, to choose which to invite as run kitchens. Linking a Bell kitchen to its Swiggy restaurant lets students compare prices.</p>
      <form className="row-gap" onSubmit={(e) => { e.preventDefault(); setTerm(typed.trim()); }}>
        <CollegePicker value={campusId} onChange={setCampusId} />
        <input className="input input-sm grow" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Cuisine or dish" aria-label="Cuisine or dish" maxLength={60} />
        <button className="btn btn-sm" disabled={!campusId || typed.trim().length < 2}><Search size={16} /> Search</button>
      </form>
      {scout.isLoading ? <Skeleton h={80} /> : scout.error ? <p className="bad small">{(scout.error as Error).message}</p> : scout.data && (
        <table className="compare-table">
          <thead><tr><th>Restaurant</th><th>Rating</th><th>Time</th><th>Bell kitchen</th></tr></thead>
          <tbody>{scout.data.restaurants.map((r) => (
            <tr key={r.id}>
              <td><b>{r.name}</b><small className="block muted">{[r.cuisines.join(', '), r.distanceKm != null ? `${r.distanceKm} km` : null, r.costForTwo].filter(Boolean).join(' · ')}</small></td>
              <td>{r.rating != null ? <><Star size={12} /> {r.rating}</> : '—'}{r.ratings && <small className="block muted">{r.ratings}</small>}</td>
              <td>{r.etaMinutes != null ? <><Clock size={12} /> {r.etaMinutes}m</> : '—'}</td>
              <td>{r.kitchenId
                ? <>{kitchens.find((k) => k.id === r.kitchenId)?.name} <button className="link small" onClick={() => link(r.kitchenId!, null)} disabled={!!linking}>Unlink</button></>
                : kitchens.length ? (
                  <select className="input input-sm" value="" onChange={(e) => e.target.value && link(e.target.value, r.id)} disabled={!!linking} aria-label={`Link ${r.name} to a Bell kitchen`}>
                    <option value="">Link to…</option>
                    {kitchens.map((k) => <option key={k.id} value={k.id}>{k.name}{k.swiggyRestaurantId ? ' (linked elsewhere)' : ''}</option>)}
                  </select>
                ) : <small className="muted">Invite outside the app</small>}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
    </section>
  );
}
