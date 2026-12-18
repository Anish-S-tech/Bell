/**
 * "Ask Bell" (Swiggy use 10, backend/README.md), without an AI model: a student types, or says, "something spicy under
 * ₹150 for tonight". Bell reads it with plain rules on the server and lists dishes on runs they
 * can still order, with the reasons, and shows how it read the request so nothing is hidden.
 * Speaking uses the browser's own speech recognition, where the browser has it.
 */
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Mic, Sparkles } from 'lucide-react';
import { Skeleton } from './ui';
import { api } from '../lib/api';
import { rupees, time } from '../lib/format';

type Recognition = { lang: string; interimResults: boolean; onresult: ((e: any) => void) | null; onend: (() => void) | null; onerror: (() => void) | null; start(): void; stop(): void };
const SpeechRec: (new () => Recognition) | undefined = typeof window !== 'undefined' ? ((window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition) : undefined;

const EXAMPLES = ['something spicy under ₹150 tonight', 'cold drink under 50', 'light veg dinner', 'something sweet'];

export function AskBell() {
  const [typed, setTyped] = useState('');
  const [asked, setAsked] = useState('');
  const [listening, setListening] = useState(false);
  const rec = useRef<Recognition | null>(null);
  const r = useQuery({ queryKey: ['suggest', asked], queryFn: () => api.suggest(asked), enabled: asked.length >= 2, retry: false, staleTime: 60_000 });
  useEffect(() => () => rec.current?.stop(), []);

  const listen = () => {
    if (!SpeechRec) return;
    if (listening) { rec.current?.stop(); return; }
    const x = new SpeechRec();
    x.lang = 'en-IN'; x.interimResults = false;
    x.onresult = (e) => { const text = String(e.results?.[0]?.[0]?.transcript ?? ''); setTyped(text); if (text.trim().length >= 2) setAsked(text.trim()); };
    x.onend = () => setListening(false);
    x.onerror = () => setListening(false);
    rec.current = x; setListening(true); x.start();
  };
  const u = r.data?.understood;
  const chips = u ? [
    u.maxPaise != null && `under ₹${u.maxPaise / 100}`, u.veg === true && 'veg', u.veg === false && 'non-veg',
    ...u.tastes, ...u.kinds, u.when === 'now' ? 'soonest run' : u.when === 'tonight' ? 'tonight' : u.when ? `around ${u.when}` : null, ...u.words.map((w) => `"${w}"`),
  ].filter(Boolean) as string[] : [];

  return (
    <section className="card ask-bell" aria-labelledby="ask-h">
      <h3 id="ask-h"><Sparkles size={18} /> Ask Bell</h3>
      <form className="row-gap" onSubmit={(e) => { e.preventDefault(); if (typed.trim().length >= 2) setAsked(typed.trim()); }}>
        <input className="input grow" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="e.g. something spicy under ₹150 for tonight" aria-label="What do you feel like?" maxLength={200} />
        {SpeechRec && <button type="button" className={`btn btn-ghost ${listening ? 'on' : ''}`} onClick={listen} aria-label={listening ? 'Stop listening' : 'Say it'} aria-pressed={listening}><Mic size={18} /></button>}
        <button className="btn">Find</button>
      </form>
      {!asked && <div className="chips-row">{EXAMPLES.map((x) => <button key={x} className="chip chip-btn" onClick={() => { setTyped(x); setAsked(x); }}>{x}</button>)}</div>}
      {asked && (r.isLoading ? <><Skeleton h={44} /><Skeleton h={44} /></> : r.error ? <p className="bad small">{(r.error as Error).message}</p> : r.data && (<>
        {chips.length > 0 && <p className="muted small">Looking for: {chips.join(' · ')}</p>}
        {r.data.dishes.length ? (
          <ul className="ask-list">{r.data.dishes.map((d) => (
            <li key={`${d.runId}-${d.menuItemId}`}><Link to={`/run/${d.runId}`} className="row-between">
              <span className="grow"><b>{d.name}</b> <small className="muted">{d.kitchenName}</small>
                <small className="block muted">{d.runName}: order by {time(d.orderBy)}, ready {time(d.readyAt)}{d.why.length ? ` · ${d.why.join(', ')}` : ''}</small></span>
              <b>{rupees(d.pricePaise)}</b>
            </Link></li>
          ))}</ul>
        ) : <p className="muted small">{r.data.runsLookedAt ? 'Nothing on the open runs matches that. Try fewer words.' : 'No run is taking orders for that time right now.'}</p>}
      </>))}
    </section>
  );
}
