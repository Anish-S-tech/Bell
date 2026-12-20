/**
 * The people behind an order, each with their own working app: the kitchen's tablet, the Swiggy
 * partner's phone (rider.ts) and the college's console. They sign in as themselves and use the real
 * APIs, so what they tap is what the student sees.
 */
import { api, arch, at, DEMO, esc, rupees, screen, toast } from './core';
import { act, page, paint, render, route, spinner } from './shell';
import { cart, ENDED, LANES, lanes, lead, live, loadLane, loadWeek, S, save, seen, WAY, week } from './store';
import type { Lane } from './understand';

interface Bag { bagCode: string; sealed: boolean; slotAt: string | null; items: { item: string; quantity: number }[] }
interface Guest { bagCode: string; sealed: boolean; arrivesAt: string; items: { item: string; quantity: number }[] }
interface Sheet { guests: (Guest & { batchKitchenId: string })[]; batchKitchenId: string; kitchen: string; run: string; pickupPoint: string; status: string; lockAt: string; packBy: string; readyAt: string; lane: Lane; sheet: { orderCount: number; bagCodes: string[]; lines: { item: string; quantity: number }[]; bags: Bag[] } | null }
interface Cast { kitchenId: string; kitchen: { phone: string; name: string } | null; serviceDate: string }
interface MenuRow { runId: string; run: string; lockAt: string; menuItemId: string; item: string; soldOut: boolean; ordered: number }
export interface World { advance: (l: Lane) => Promise<void>; sync: () => Promise<void>; night: (n: number) => Promise<void> }
export let world: World;
export const connect = (w: World) => { world = w; };
/** Repaints only when something changed, so taps and scrolling are never interrupted. */
let shown = '';
const put = (html: string) => { if (html !== shown || !screen.querySelector('.crew')) { shown = html; paint(html); } };
export const loading = () => { if (!screen.querySelector('.crew')) { shown = ''; paint(spinner.replace('"scr"', '"scr crew"')); } };
const oops = (who: string, e: unknown) => put(`<div class="scr crew"><header class="kds-h"><b>${who}</b></header><div class="body empty"><b>Couldn't load</b><small>${esc((e as Error).message)}</small></div></div>`);

const casts = new Map<string, Promise<Cast>>(), phones = new Map<string, Promise<string>>();
const castOf = (id: string) => { if (!casts.has(id)) { const p = api<Cast>(`${DEMO}/orders/${id}/cast`); p.catch(() => casts.delete(id)); casts.set(id, p); } return casts.get(id)!; };
const phoneOf = (kid: string) => { if (!phones.has(kid)) { const p = api<{ phone: string }>(`${DEMO}/kitchens/${kid}/phone`).then((r) => r.phone); p.catch(() => phones.delete(kid)); phones.set(kid, p); } return phones.get(kid)!; };
export const active = (l: Lane) => !!S.orders[l] && !!live[l] && !ENDED.includes(live[l]!.status);

// ---------- kitchen: a tablet on the counter ----------
interface Board { kid: string; phone: string; kitchens: { id: string; name: string; lane: Lane }[]; sheets: Sheet[]; menu: MenuRow[]; lane: Lane; myBags: string[]; guests: Sheet['guests'] }
let kid: string | null = null, kidFor = '', sel: string | null = null, tab: 'orders' | 'menu' = 'orders', board: Board | null = null, busy = false;
const open = (s: Sheet) => ['sheet_sent', 'late'].includes(s.status);
const ticks = (id: string) => (S.kit[id] ??= { cooked: [], sealed: [] });

async function loadBoard(): Promise<Board> {
  const orders = await Promise.all(LANES.filter(active).map(async (l) => ({ l, c: await castOf(S.orders[l]!) })));
  const mine = orders.find((o) => o.l === S.lane) ?? orders[0];
  // Walk in for a new order and the tablet shows that order's kitchen; after that it stays where you left it.
  const key = `${S.lane}:${S.orders[S.lane] ?? ''}:${cart.kitchenId ?? ''}`;
  if (key !== kidFor) { kidFor = key; sel = null; tab = 'orders'; kid = mine?.c.kitchenId ?? cart.kitchenId ?? lead(S.lane)?.kitchenId ?? null; }
  const kitchens = new Map<string, { id: string; name: string; lane: Lane }>();
  // One kitchen can serve two lanes: the one the student is using comes first.
  for (const l of [S.lane, ...LANES]) for (const m of lanes[l].run?.menu ?? []) if (!kitchens.has(m.kitchenId)) kitchens.set(m.kitchenId, { id: m.kitchenId, name: m.kitchenName, lane: l });
  if (mine && kitchens.has(mine.c.kitchenId)) kitchens.get(mine.c.kitchenId)!.lane = mine.l;
  if (mine && !kitchens.has(mine.c.kitchenId)) kitchens.set(mine.c.kitchenId, { id: mine.c.kitchenId, name: 'This order\'s kitchen', lane: mine.l });
  kid ??= [...kitchens.keys()][0]; if (!kid) throw new Error('No kitchen has a run today');
  const k = kid, phone = await phoneOf(k), day = (d: string) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const lane = kitchens.get(k)?.lane ?? 'L2', tt = lanes[lane].tt, menuDate = tt ? day(tt.ready) : null;
  const dates = [...new Set([...orders.filter((o) => o.l === lane).map((o) => o.c.serviceDate), ...(menuDate ? [menuDate] : [])])];
  const [sheets, menu] = await Promise.all([
    Promise.all(dates.map((d) => api<Sheet[]>(`/kitchen/run-sheets?date=${d}`, 'GET', undefined, phone))).then((x) => x.flat()),
    menuDate ? api<MenuRow[]>(`/kitchen/menus?date=${menuDate}`, 'GET', undefined, phone) : Promise.resolve([]),
  ]);
  const here = kitchens.get(k), named = sheets.find((s) => s.kitchen)?.kitchen; if (here && named) here.name = named;
  return {
    kid: k, phone, lane, kitchens: [...kitchens.values()], menu: menu.filter((m) => m.runId === lanes[lane].run?.id), myBags: orders.map((o) => live[o.l]!.bagCode),
    guests: sheets.flatMap((s) => s.guests.map((g) => ({ ...g, batchKitchenId: s.batchKitchenId }))),
    // A restaurant cooks guest by guest; everyone else cooks one list.
    sheets: sheets.filter((s) => s.sheet?.orderCount && s.lane !== 'L3').sort((a, b) => Number(open(b)) - Number(open(a)) || a.readyAt.localeCompare(b.readyAt)),
  };
}
const mineOf = (b: Board) => b.sheets.find((s) => s.sheet!.bagCodes.some((c) => b.myBags.includes(c)));
/** The run on screen: the one tapped, else the one with the student's order, else the next to pack. */
function onNow(b: Board): string | null {
  if (sel === 'open' ? b.menu.length : b.sheets.some((s) => s.batchKitchenId === sel)) return sel;
  return (mineOf(b) ?? b.sheets.find(open))?.batchKitchenId ?? (b.menu.length ? 'open' : b.sheets[0]?.batchKitchenId ?? null);
}
const sheetOn = () => board!.sheets.find((s) => s.batchKitchenId === onNow(board!));
function drawBoard() {
  const b = board; if (!b || page !== 'kitchen') return;
  const on = onNow(b), s = b.sheets.find((x) => x.batchKitchenId === on), tt = lanes[b.lane].tt, soFar = b.menu.reduce((a, m) => a + m.ordered, 0);
  const rail = `<aside class="kds-runs">${b.sheets.map((x) => {
    const t = ticks(x.batchKitchenId), n = x.sheet!.orderCount;
    return `<button class="${on === x.batchKitchenId ? 'on' : ''}" data-act="k-run" data-id="${x.batchKitchenId}"><i class="${open(x) ? (x.status === 'late' ? 'late' : 'now') : 'ok'}">${open(x) ? (x.status === 'late' ? 'LATE' : 'PACK') : 'DONE'}</i><b>${esc(x.run)}</b><small>${at(x.readyAt)} · ${n} bag${n > 1 ? 's' : ''}</small>${open(x) ? `<u><s style="width:${Math.round((t.sealed.length / x.sheet!.bags.length) * 100)}%"></s></u>` : ''}</button>`;
  }).join('')}
    ${b.menu.length ? `<button class="${on === 'open' ? 'on' : ''}" data-act="k-run" data-id="open"><i>OPEN</i><b>${esc(b.menu[0].run)}</b><small>${b.guests.some((g) => !g.sealed) ? `${b.guests.filter((g) => !g.sealed).length} on the way` : `${soFar} ordered so far`}</small></button>` : ''}</aside>`;
  let main = '<div class="empty"><b>No orders yet</b></div>', foot = '';
  if (tab === 'menu') {
    main = `<div class="kds-menu">${b.menu.map((m) => `<div class="k-item"><span class="grow"><b class="${m.soldOut ? 'strike' : ''}">${esc(m.item)}</b><small>${m.soldOut ? 'Sold out. Students cannot order it' : `${m.ordered} ordered`}</small></span><button class="sw ${m.soldOut ? '' : 'on'}" role="switch" aria-checked="${!m.soldOut}" aria-label="${esc(m.item)} available" data-act="sold" data-run="${m.runId}" data-id="${m.menuItemId}" data-out="${m.soldOut ? 0 : 1}"><i></i></button></div>`).join('') || '<div class="empty"><b>No menu is open</b></div>'}</div>`;
  } else if (b.lane === 'L3') {
    const coming = b.guests.filter((g) => !g.sealed), ready = b.guests.filter((g) => g.sealed), away = (g: Guest) => Math.max(1, Math.round((new Date(g.arrivesAt).getTime() - Date.now()) / 60_000));
    const card = (g: Sheet['guests'][number]) => `<div class="guest ${g.sealed ? 'on' : ''}"><span class="g-t"><b>${g.sealed ? '✓' : away(g)}</b><small>${g.sealed ? 'on the counter' : 'min away'}</small></span><span class="grow"><code>${esc(g.bagCode)}</code>${g.items.map((x) => `<b>${x.quantity} × ${esc(x.item)}</b>`).join('')}</span>${g.sealed ? '' : `<button class="go" data-act="guest" data-code="${esc(g.bagCode)}" data-id="${g.batchKitchenId}" ${busy ? 'disabled' : ''}>Cooked, on the counter</button>`}</div>`;
    main = `<h2>On the way now</h2>${coming.map(card).join('') || '<p class="calm">Nobody yet. Guests show up here the moment they leave.</p>'}${ready.length ? `<h2>Ready</h2>${ready.map(card).join('')}` : ''}
      <h2>Paid, not left yet</h2><div class="tiles-k two-k">${b.menu.map((m) => ({ ...m, ordered: m.ordered - coming.reduce((n, g) => n + g.items.filter((x) => x.item === m.item).reduce((a, x) => a + x.quantity, 0), 0) })).filter((m) => m.ordered > 0).map((m) => `<span class="ck"><b>${m.ordered}</b>${esc(m.item)}</span>`).join('')}</div>`;
  } else if (on === 'open' && tt) {
    const can = active(b.lane) && live[b.lane]!.status === 'open' ;
    main = `<div class="kds-big"><b>${soFar}</b><span>ordered so far<small>Final list at ${at(tt.lock)}. Nothing to cook yet</small></span>${can ? `<button class="ff" data-act="k-ff">Skip to ${at(tt.lock)} ▸▸</button>` : ''}</div>
      <div class="tiles-k">${b.menu.filter((m) => m.ordered).map((m) => `<span class="ck"><b>${m.ordered}</b>${esc(m.item)}</span>`).join('')}</div>`;
  } else if (s) {
    const t = ticks(s.batchKitchenId), todo = open(s), { lines, bags } = s.sheet!, l2 = s.lane === 'L2', n = bags.length;
    const cooked = (i: string) => !todo || t.cooked.includes(i), can = (g: Bag) => g.items.every((x) => cooked(x.item)), sealed = (g: Bag) => !todo || g.sealed || t.sealed.includes(g.bagCode);
    const left = bags.filter((g) => !sealed(g)).length;
    main = `<header class="kds-run"><span><b>${esc(s.run)} <em>→ ${esc(s.pickupPoint)}</em></b><small>${s.status === 'late' ? 'Running late. Everyone was told and got ₹20 credit' : todo ? `${l2 ? `Seal by ${at(s.packBy)}` : `Ready by ${at(s.readyAt)}`}` : l2 ? 'Sealed' : 'Ready to collect'}</small></span>${todo && l2 && s === mineOf(b) && s.status !== 'late' ? '<button class="stop sm" data-act="late">Running late</button>' : ''}</header>
      <div class="kds-cols"><section><h2>1. Cook${lines.every((x) => cooked(x.item)) ? '' : '<button class="alt sm" data-act="cook-all">All cooked</button>'}</h2><div class="tiles-k">${lines.map((x) => `<button class="ck ${cooked(x.item) ? 'on' : ''}" data-act="cook" data-item="${esc(x.item)}" aria-pressed="${cooked(x.item)}" ${todo ? '' : 'disabled'}><b>${x.quantity}</b>${esc(x.item)}<i>✓</i></button>`).join('')}</div></section>
      <section><h2>2. Pack and seal${todo && left && bags.every(can) ? '<button class="alt sm" data-act="seal-all">Seal all</button>' : ''}</h2><div class="bags-k">${bags.map((g) => `<button class="bg ${sealed(g) ? 'on' : ''}" data-act="bag" data-code="${esc(g.bagCode)}" ${!todo || !can(g) ? 'disabled' : ''}><span class="bg-t"><b>${esc(g.bagCode)}</b>${g.slotAt ? `<small>${at(g.slotAt)}</small>` : ''}</span>${g.items.map((x) => `<span>${x.quantity} × ${esc(x.item)}</span>`).join('')}<em>${sealed(g) ? 'Sealed ✓' : can(g) ? 'Tap to seal' : 'Cooking'}</em></button>`).join('')}</div></section></div>`;
    foot = `<footer class="kds-f">${todo ? `<button class="go wide" data-act="hand" ${left || busy ? 'disabled' : ''}>${busy ? 'Saving…' : left ? `3. ${left} bag${left > 1 ? 's' : ''} still to seal` : l2 ? `3. Ready for the bike · ${n} bags` : `3. Put ${n} on the shelf`}</button>` : `<p class="done-l">✓ ${l2 ? (s.status === 'packed' ? 'Waiting for the bike' : 'The bike has them') : 'Done. Students can collect'}</p>`}</footer>`;
  }
  put(`<div class="scr crew kds"><header class="kds-h"><select data-kitchen aria-label="Kitchen">${b.kitchens.map((k) => `<option value="${k.id}" ${k.id === b.kid ? 'selected' : ''}>${esc(k.name)}</option>`).join('')}</select><nav><button class="${tab === 'orders' ? 'on' : ''}" data-act="k-tab" data-tab="orders">Orders</button><button class="${tab === 'menu' ? 'on' : ''}" data-act="k-tab" data-tab="menu">Menu</button></nav></header><div class="kds-b">${tab === 'orders' ? rail : ''}<main>${main}${foot}</main></div></div>`);
  const pick = screen.querySelector<HTMLSelectElement>('[data-kitchen]');
  if (pick) pick.onchange = () => { kid = pick.value; sel = null; board = null; void kitchen(); };
}
let turn = 0;
/** New orders and other people's taps show up by themselves. */
export async function kitchen() {
  const mine = ++turn;
  if (!board) loading();
  try { const b = await loadBoard(); if (page !== 'kitchen' || mine !== turn) return; board = b; seen('sheet'); drawBoard(); } catch (e) { if (page === 'kitchen' && !board) oops('Kitchen', e); }
}
route('kitchen', () => { shown = ''; return kitchen(); });
const flip = (list: string[], x: string) => { const i = list.indexOf(x); if (i < 0) list.push(x); else list.splice(i, 1); };
act('k-run', (el) => { sel = el.dataset.id!; drawBoard(); });
act('k-tab', (el) => { tab = el.dataset.tab as typeof tab; drawBoard(); });
act('k-ff', async (el) => { (el as HTMLButtonElement).disabled = true; sel = null; await world.advance(board!.lane); await kitchen(); });
act('cook', (el) => {
  const s = sheetOn()!, t = ticks(s.batchKitchenId), item = el.dataset.item!;
  flip(t.cooked, item);
  // Not cooked after all: a bag with that dish in it is open again.
  if (!t.cooked.includes(item)) t.sealed = t.sealed.filter((c) => !s.sheet!.bags.find((g) => g.bagCode === c)?.items.some((x) => x.item === item));
  save(); drawBoard();
});
act('cook-all', () => { const s = sheetOn()!; ticks(s.batchKitchenId).cooked = s.sheet!.lines.map((x) => x.item); save(); drawBoard(); });
act('bag', (el) => { flip(ticks(sheetOn()!.batchKitchenId).sealed, el.dataset.code!); save(); drawBoard(); });
act('seal-all', () => { const s = sheetOn()!; ticks(s.batchKitchenId).sealed = s.sheet!.bags.map((g) => g.bagCode); save(); drawBoard(); });
act('hand', async () => {
  const b = board!, s = sheetOn(); if (!s || busy) return;
  busy = true; sel = s.batchKitchenId; drawBoard();
  try {
    await api(`/kitchen/batches/${s.batchKitchenId}/pack`, 'POST', {}, b.phone);
    arch.flow(['api-k'], 'Kitchen', 'Bags sealed, each with its own code');
    toast(s.lane === 'L2' ? 'The partner has been told' : 'Students are being told');
    await world.sync();
    // Something from Instamart in the same order: its own packers do that part.
    const l = s.lane, id = S.orders[l];
    if (id && live[l]?.status === 'locked' && s === mineOf(b) && (await castOf(id)).kitchenId === b.kid) await world.advance(l);
  } catch (e) { toast((e as Error).message); }
  busy = false; await kitchen();
});
act('guest', async (el) => {
  if (busy) return; busy = true; drawBoard();
  try {
    await api(`/kitchen/batches/${el.dataset.id}/pack`, 'POST', { bagCodes: [el.dataset.code] }, board!.phone);
    arch.flow(['api-k'], 'Kitchen', 'One guest\'s bag is on the counter'); toast('The guest is being told');
    await world.sync();
  } catch (e) { toast((e as Error).message); }
  busy = false; await kitchen();
});
act('sold', async (el) => {
  const d = el.dataset, b = board!;
  try { await api(`/kitchen/runs/${d.run}/items/${d.id}`, 'PATCH', { soldOut: d.out === '1' }, b.phone); arch.flow(['api-k'], 'Kitchen', d.out === '1' ? 'Sold out: off every student\'s menu' : 'Dish back on'); await loadLane(b.lane); } catch (e) { toast((e as Error).message); }
  await kitchen();
});
export async function late() {
  const id = S.orders.L2; if (!id) return;
  try { await api(`${DEMO}/orders/${id}/late`, 'POST'); seen('late'); arch.flow(['api-k', 'api-push', 'push-app'], 'Late kitchen', 'Everyone in the batch is told, and credited ₹20'); toast('Everyone was told, with ₹20 credit each'); } catch (e) { toast((e as Error).message); }
  await world.sync(); await kitchen();
}
act('late', () => late());

// ---------- college ----------
interface Month { delivered: number; onTime: { pct: number | null }; foodAge: { avg_minutes: number }; payouts: { attendantPaise: number } }
const WHAT: Record<Lane, string> = { L2: 'Delivery to the hostel desk', L1: 'Canteen pickup', L3: 'Eating out' };
const DAYS = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], SELLS = { replace: 'Full dinners', alongside: 'What goes with it', usual: 'Dinners and sides' };
route('college', async () => {
  loading();
  try {
    const c = await api<{ campusId: string; phone: string }>(`${DEMO}/college`);
    const [m, pts, camp] = await Promise.all([
      api<Month>(`/reports/campuses/${c.campusId}/monthly`, 'GET', undefined, c.phone),
      api<{ name: string; orders: number }[]>(`/reports/campuses/${c.campusId}/density`, 'GET', undefined, c.phone),
      fetch(`/campuses/${c.campusId}`).then((r) => r.json()) as Promise<{ lanes: { lane: Lane; enabled: boolean }[] }>,
      week.length ? null : loadWeek(),
    ]);
    if (page !== 'college') return;
    seen('ledger');
    const top = Math.max(1, ...pts.map((p) => p.orders)), num = (v: string, t: string) => `<span><b>${v}</b><small>${t}</small></span>`;
    put(`<div class="scr crew col"><header class="kds-h"><b>Kaveri Institute</b><span>College console</span></header><div class="body col-g">
      <section><h2>What students can use</h2>${LANES.map((l) => { const on = camp.lanes.find((x) => x.lane === l)?.enabled; return `<div class="k-item"><span class="way-ic">${WAY[l].icon}</span><span class="grow"><b>${WHAT[l]}</b><small>${on ? 'On' : 'Off. Students cannot order this way'}</small></span><button class="sw ${on ? 'on' : ''}" role="switch" aria-checked="${!!on}" aria-label="${WHAT[l]}" data-act="lane-sw" data-lane="${l}" data-on="${on ? 0 : 1}" data-campus="${c.campusId}" data-phone="${c.phone}"><i></i></button></div>`; }).join('')}
        <h2>This month</h2><div class="nums">${num(String(m.delivered), 'orders')}${num(m.onTime.pct === null ? '—' : `${m.onTime.pct}%`, 'on time')}${num(`${m.foodAge.avg_minutes} min`, 'sealed to desk')}${num(rupees(m.payouts.attendantPaise), 'to desk staff')}</div></section>
      <section><h2>Mess dinner, and what Huddle sells that night</h2><div class="wk">${week.map((w) => `<button data-act="night" data-n="${w.weekday}"><b>${DAYS[w.weekday]}</b><span>${esc(w.dishes.split(',')[0])}</span><em class="${w.mode}">${SELLS[w.mode]}</em><i>›</i></button>`).join('')}</div>
        <h2>Where students collect</h2>${pts.filter((p) => p.orders).slice(0, 5).map((p) => `<div class="bar"><span>${esc(p.name)}</span><i><u style="width:${Math.round((p.orders / top) * 100)}%"></u></i><b>${p.orders}</b></div>`).join('')}</section></div></div>`);
  } catch (e) { oops('College', e); }
});
act('night', (el) => world.night(Number(el.dataset.n)));
act('lane-sw', async (el) => {
  const d = el.dataset, l = d.lane as Lane;
  try {
    await api(`/admin/campuses/${d.campus}/lanes/${l}`, 'PATCH', { enabled: d.on === '1' }, d.phone);
    seen('switch'); await loadLane(l);
    toast(d.on === '1' ? `${WHAT[l]} is on` : `${WHAT[l]} is off for every student`);
  } catch (e) { toast((e as Error).message); }
  render();
});
