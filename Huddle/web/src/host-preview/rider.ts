/**
 * The Swiggy partner's phone: one trip, from the offer to the photo at the desk. Every tap sends the
 * signed job event Swiggy's delivery app would send, so the student's map moves with this one.
 */
import { api, arch, at, DEMO, esc, everyFrame, screen, toast, wait } from './core';
import { active, loading, world } from './crew';
import { buildMap, type Pt } from './map';
import { act, onLeave, page, paint, route } from './shell';
import { lanes, live, S, save, seen } from './store';

interface Stop { jobId: string; kitchen: Pt; bagCodes: string[]; rider: string | null; packed: boolean; pickedUp: boolean; dropped: boolean; photoUrl: string | null }
interface Trip { status: string; desk: Pt | null; stops: Stop[] }
type Map = ReturnType<typeof buildMap>;
let trip: Trip | null = null, stage = '', online = true, busy = false;
interface Week { trips: number; bags: number; minutes: number }
let week: Week | null = null, doneWith = '';
let nav: { geo: Map; from: number; sent: number } | null = null;
const RIDE_MS = 9_000, H = 846;
const km = (m: number) => (m >= 950 ? `${(m / 1000).toFixed(1)} km` : `${Math.max(10, Math.round(m / 10) * 10)} m`);
const bagsOf = (t: Trip) => [...new Set(t.stops.flatMap((s) => s.bagCodes))];
const post = (step: string, where?: number) => api<Trip>(`${DEMO}/orders/${S.orders.L2}/trip`, 'POST', { step, ...(where === undefined ? {} : { at: where }) });
/** Where the partner waits before the trip: a few streets from the kitchen. */
const start = (k: Pt): Pt => ({ name: 'You', lat: k.lat - 0.0042, lng: k.lng - 0.0061 });

function stageNow() {
  const st = live.L2?.status, id = S.orders.L2;
  if (!online) return 'off';
  if (!id || !st || ['pending_payment', 'open', 'refunded', 'expired', 'cancelled'].includes(st) || !trip?.stops.length) return 'idle';
  if (trip.stops.every((s) => s.dropped)) return doneWith === id ? 'idle' : 'done';
  const t = S.trip?.id === id ? S.trip : null;
  if (trip.stops.every((s) => s.pickedUp)) return t?.step === 'photo' ? 'photo' : 'ride';
  return t && trip.stops.some((s) => s.rider) ? (t.step === 'scan' ? 'scan' : 'go') : 'offer';
}
function draw() {
  if (page !== 'rider') return;
  const s = stageNow(), t = trip, got = S.trip?.got ?? [], waiting = active('L2') && live.L2!.status === 'open';
  const key = [s, busy, waiting, !!week, lanes.L2.batches.map((b) => b.ordered).join('.'), s === 'scan' && got.join() + t!.stops.map((x) => x.packed)].join('|');
  if (key === stage && screen.querySelector('.rd')) return;
  stage = key; nav = null;
  const codes = t ? bagsOf(t) : [], k = t?.stops[0]?.kitchen, n = codes.length, shops = t ? [...new Set(t.stops.map((x) => x.kitchen.name))].join(' + ') : '', off = busy ? 'disabled' : '';
  const map = (a: Pt, z: Pt, o: Parameters<typeof buildMap>[1] = {}) => buildMap({ kitchen: a, desk: z }, { height: H, ...o });
  const top = `<div class="rd-top"><span class="pav">M</span><b>${online ? 'Online' : 'Offline'}</b><button class="sw ${online ? 'on' : ''}" role="switch" aria-checked="${online}" aria-label="Online" data-act="rd-online"><i></i></button></div>`;
  const over = (geo: Map, above: string, sheet: string, c = '') => paint(`<div class="scr crew rd ${c}"><div class="rd-map">${geo.svg}</div>${above}<div class="rd-sheet">${sheet}</div></div>`);
  if (s === 'off' || s === 'idle') {
    const here = { name: 'You', lat: 12.981, lng: 80.2171 }, lock = (waiting && S.times.L2 || lanes.L2.tt)?.lock;
    over(map(here, { name: '', lat: here.lat - 0.004, lng: here.lng + 0.005 }, { from: 'dot' }), top, s === 'off' ? '<h2>You are offline</h2><button class="go wide" data-act="rd-online">Go online</button>'
      : `<h2>${waiting ? 'A trip is coming' : 'Your evening'}</h2>${lock && waiting ? `<p class="muted">Hostel orders close at ${at(lock)}.</p>` : ''}
        <div class="rd-next">${lanes.L2.batches.slice(0, 4).map((b) => `<div><b>${at(new Date(+new Date(b.readyAt) - 35 * 60_000))}</b><span>Pick up for the hostel<small>${b.ordered ? `${b.ordered} bag${b.ordered > 1 ? 's' : ''} · ${b.bikes} bike${b.bikes > 1 ? 's' : ''}` : 'Orders still open'}</small></span><em>by ${at(b.readyAt)}</em></div>`).join('')}</div>
        ${weekRow()}${waiting ? `<button class="go wide" data-act="rd-ff" ${off}>Skip to ${at(lock!)} ▸▸</button>` : ''}`, 'idle');
  } else if (s === 'offer') {
    const geo = map(k!, t!.desk!);
    over(geo, top, `<div class="rd-offer"><b>${n}</b><span>order${n > 1 ? 's' : ''}, one trip<small>${km(geo.metres)} · one drop, no doors to knock</small></span></div>${times()}<div class="rd-end"><span><i></i>${esc(shops)}</span><span><i class="to"></i>${esc(t!.desk!.name)}</span></div><div class="two"><button class="stop" data-act="rd-no" ${off}>Decline</button><button class="go" data-act="rd-yes" ${off}>Accept</button></div>`);
  } else if (s === 'go' || s === 'ride') {
    const shop = s === 'go', geo = shop ? map(start(k!), k!, { from: 'dot', to: 'shop' }) : map(k!, t!.desk!);
    over(geo, '<div class="rd-dir"><svg viewBox="0 0 24 24" id="rdA"></svg><span><b id="rdIn"></b><small id="rdDo"></small></span></div>', `<div class="rd-eta"><b id="rdEta"></b><span>${esc(shop ? k!.name : t!.desk!.name)}<small>${shop ? 'Pick up' : 'Drop'} ${n} bag${n > 1 ? 's' : ''}</small></span></div>${shop ? `<p class="rd-note ${t!.stops.every((x) => x.packed) ? 'ok' : ''}">${t!.stops.every((x) => x.packed) ? 'Kitchen has sealed every bag' : 'Kitchen is still sealing'}</p>` : `<button class="alt wide" data-act="rd-gate" ${off}>Held at the gate</button>`}<button class="go wide" data-act="rd-there" data-wait>I've arrived</button>`);
    nav = { geo, from: performance.now(), sent: 0 };
  } else if (s === 'scan') {
    const ready = t!.stops.every((x) => x.packed), done = codes.every((c) => got.includes(c));
    paint(`<div class="scr crew rd"><div class="rd-head"><small>PICK UP</small><h1>${esc(shops)}</h1></div><div class="body">${ready ? '' : `<div class="wait-row"><span>The kitchen is still sealing</span><button data-act="rd-ff" ${off}>Skip the wait ▸▸</button></div>`}
      <h3 class="sec">${got.length} of ${n} scanned</h3>${t!.stops.map((x) => `${t!.stops.length > 1 ? `<p class="muted rd-shop">${esc(x.kitchen.name)}</p>` : ''}<div class="rd-codes">${x.bagCodes.map((c) => `<button class="${got.includes(c) ? 'on' : ''}" data-act="rd-scan" data-code="${esc(c)}" ${ready ? '' : 'disabled'}><span class="qr"></span><b>${esc(c)}</b><i>${got.includes(c) ? '✓' : ''}</i></button>`).join('')}</div>`).join('')}</div>
      <div class="paybar">${done ? `<button class="go wide" data-act="rd-pick" ${off}>Start trip with ${n} bag${n > 1 ? 's' : ''}</button>` : `<button class="go wide" data-act="rd-all" ${ready ? '' : 'disabled'}>Scan all ${n}</button>`}</div></div>`);
  } else if (s === 'photo') {
    paint(`<div class="scr crew rd cam"><div class="cam-v"><span class="cam-b">${codes.slice(0, 8).map(() => '<i></i>').join('')}</span><em>${esc(t!.desk!.name)}</em></div><p>All ${n} bags in the frame</p><button class="shut" data-act="rd-photo" aria-label="Take photo" ${off}></button></div>`);
  } else {
    paint(`<div class="scr crew rd"><div class="body rd-done"><span class="tick">✓</span><h1>Trip done</h1><div class="nums"><span><b>${n}</b><small>orders dropped</small></span><span><b>1</b><small>trip</small></span><span><b>${km(map(k!, t!.desk!).metres)}</b><small>kitchen to desk</small></span><span><b>1</b><small>stop at the gate</small></span></div>${t!.stops[0].photoUrl ? `<a class="alt wide" href="${esc(t!.stops[0].photoUrl)}" target="_blank" rel="noreferrer">See the drop photo</a>` : ''}<h3 class="sec">Last 7 days</h3>${weekRow()}<button class="go wide" data-act="rd-next">Next trip</button></div></div>`);
  }
}
/** The two times this trip works to. */
const times = () => { const t = S.times.L2; return t ? `<div class="rd-times"><span><b>${at(t.sealed)}</b><small>at the kitchen</small></span><span><b>${at(t.desk)}</b><small>at the desk</small></span></div>` : ''; };
const weekRow = () => (week ? `<div class="rd-week"><span><b>${week.trips}</b><small>trips this week</small></span><span><b>${week.bags}</b><small>bags</small></span><span><b>${week.minutes} min</b><small>a trip</small></span></div>` : '');
const ARROW = { left: 'M20 20h-4v-8H9v4L3 10l6-6v4h11z', right: 'M4 20h4v-8h7v4l6-6-6-6v4H4z', arrive: 'M12 2a7 7 0 0 1 7 7c0 5-7 13-7 13S5 14 5 9a7 7 0 0 1 7-7z' };
function frame() {
  if (!nav || page !== 'rider') return;
  const f = Math.min(1, (performance.now() - nav.from) / RIDE_MS), n = nav.geo.next(f), here = f >= 1;
  nav.geo.place(f, true);
  const set = (id: string, v: string) => { const e = document.getElementById(id); if (e && e.dataset.v !== v) { e.dataset.v = v; e.innerHTML = v; } };
  set('rdA', `<path d="${ARROW[here ? 'arrive' : n.do]}"/>`); set('rdIn', here ? 'You are here' : km(n.in)); set('rdDo', here ? '' : n.do === 'arrive' ? 'then you are there' : `then turn ${n.do}`); set('rdEta', here ? 'Here' : `${Math.max(1, Math.ceil(nav.geo.metres * (1 - f) / 300))} min`);
  if (f >= 0.97) document.querySelector('[data-wait]')?.removeAttribute('data-wait');
  // Swiggy's live location, for the student's map.
  if (stage.startsWith('ride')) for (const p of [0.4, 0.78]) if (f >= p && nav.sent < p) { nav.sent = p; void post('move', p).catch(() => undefined); }
}
export async function rider() {
  if (!screen.querySelector('.rd')) loading();
  const id = S.orders.L2, st = live.L2?.status;
  trip = id && st && !['pending_payment', 'open'].includes(st) ? await api<Trip>(`${DEMO}/orders/${id}/trip`).catch(() => null) : null;
  draw();
  if (!week) { week = await api<Week>(`${DEMO}/rider-week`).catch(() => null); if (week) draw(); }
}
route('rider', () => { stage = ''; const stop = everyFrame(frame); onLeave(() => { stop(); nav = null; }); return rider(); });
const step = (s: NonNullable<typeof S.trip>['step'], got = S.trip?.got ?? []) => { S.trip = { id: S.orders.L2!, step: s, got }; save(); };
/** One tap, one signed dispatch event. */
const tap = (f: () => Promise<unknown>) => async () => { if (busy) return; busy = true; try { await f(); } catch (e) { toast((e as Error).message); } busy = false; await world.sync(); await rider(); };
act('rd-online', () => { online = !online; draw(); });
act('rd-ff', tap(() => world.advance('L2')));
act('rd-yes', tap(async () => { trip = await post('accept'); step('go', []); arch.flow(['api-d'], 'Swiggy dispatch', 'One partner takes the whole run'); }));
act('rd-no', tap(async () => { trip = await post('decline'); toast('Passed on. Swiggy asks the next partner'); online = false; draw(); await wait(1800); online = true; }));
act('rd-gate', tap(async () => { await post('gate'); toast('Students and the desk were told'); }));
act('rd-next', () => { doneWith = S.orders.L2 ?? ''; week = null; void rider(); });
act('rd-there', async () => { if (stage.startsWith('ride')) step('photo'); else step('scan', []); await rider(); });
act('rd-scan', (el) => { const c = el.dataset.code!, g = S.trip?.got ?? []; step('scan', g.includes(c) ? g.filter((x) => x !== c) : [...g, c]); draw(); });
act('rd-all', async () => { for (const c of bagsOf(trip!)) { if (page !== 'rider' || S.trip?.step !== 'scan') return; if (!S.trip.got.includes(c)) { step('scan', [...S.trip.got, c]); draw(); await wait(110); } } });
act('rd-pick', tap(async () => { trip = await post('pickup'); step('ride'); arch.flow(['api-d'], 'Swiggy dispatch', 'Picked up: every student is told'); }));
act('rd-photo', tap(async () => { screen.querySelector('.cam')?.classList.add('flash'); await wait(450); trip = await post('drop'); arch.flow(['d-desk', 'desk-api'], 'Swiggy dispatch', 'Dropped at the desk, with a photo'); seen('bike'); }));
