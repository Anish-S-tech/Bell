/**
 * Asking for food in plain words, in two places: "Ask Huddle" inside Swiggy, and an assistant of the
 * student's own that they connect to Huddle (the way Claude or ChatGPT would). Both are real MCP
 * clients: every fact comes from a tool call, and nothing is ordered until Huddle's server has asked
 * the student. The wording here follows plain rules (understand.ts); it is not an AI model, and says so.
 */
import { $, api, at, esc, I, MARK, NAME, rupees, toast, wait } from './core';
import { assistant, beginConnect, connected, disconnect, inApp, type Question, type ToolError } from './mcp';
import { pic } from './pack';
import { act, go, onLeave, page, paint, route } from './shell';
import { allDishes, cart, cartLines, current, day, desk, findItem, lanes, live, loadLane, lockTime, me, pointFor, readyTime, S, save, seen, sidesOnly, statusLine, WAY } from './store';
import { follow, type Order, orderChanged, payHeld } from './student';
import { type Dish, type Lane, matches, type Meaning, understand } from './understand';

type Where = 'ask' | 'ai';
interface Msg { who: 'me' | 'bot'; html: string; tools?: { name: string; args: unknown; out: unknown }[] }
interface Memory { msgs: Msg[]; shown: Dish[]; quote: { dish: Dish; also?: Dish[]; quantity: number } | null; lane: Lane | null }
const fresh = (): Memory => ({ msgs: [], shown: [], quote: null, lane: null });
const saved = (k: string): Memory => ({ ...fresh(), ...JSON.parse(sessionStorage.getItem(k) ?? '{}') });
const all: Record<Where, Memory> = { ask: saved('huddle.ask'), ai: saved('huddle.ai') };
let where: Where = 'ask', mem = all.ask, thinking = false;
/** A question from Huddle's server, waiting for the student's yes or no. */
let asked: (Question & { reply: (yes: boolean) => void }) | null = null;
const use = (w: Where) => { where = w; mem = all[w]; };
const keep = (w: Where, m: Memory) => { m.msgs = m.msgs.slice(-30); sessionStorage.setItem(`huddle.${w}`, JSON.stringify(m)); };
export const forget = () => { asked?.reply(false); for (const w of ['ask', 'ai'] as Where[]) { all[w] = fresh(); sessionStorage.removeItem(`huddle.${w}`); } use(where); };

const first = () => esc(me?.name.split(' ')[0] ?? 'there');
const orderOf = () => { const l = current(); return l ? { l, id: S.orders[l]!, s: live[l]! } : null; };
/** Three things worth asking next, given what is happening right now. */
function chips(): string[] {
  if (asked) return ['Yes', 'No'];
  const o = orderOf();
  if (o) return ["Where's my order?", ...(o.s.status === 'open' ? ['Cancel it'] : ['Can a friend collect it?']), 'How much have I saved?'];
  if (mem.shown.length) return ['Something cheaper', 'Only veg', 'Something else'];
  return [sidesOnly('L2') ? 'What goes with biryani?' : 'Biryani and an energy drink', 'Something to stay awake', 'A snack at the canteen', 'How is this different?'];
}
const nowIs = (l: Lane, s: string, ready: boolean) => (s === 'open' ? 'placed' : s === 'at_handover' && !ready ? 'just in, not quite ready' : s === 'pending_payment' ? 'waiting for payment' : statusLine(s, l, ready).toLowerCase());
/** The opening line, and the answer to "hi": what matters to this student at this moment. */
function hello(): string {
  const o = orderOf();
  if (o) return `Hi ${first()}. Your order is <b>${esc(nowIs(o.l, o.s.status, o.s.readySent))}</b>${o.s.readySent ? `. Bag ${esc(o.s.bagCode)}, go get it.` : o.l === 'L3' ? '. Tell them when you leave.' : `, for ${readyTime(o.l)}.`}`;
  const c = cartLines();
  if (c.length) return `Hi ${first()}. You have ${esc(c[0].m.name.toLowerCase())} in your cart for ${esc(day(cart.lane).toLowerCase())}, ${readyTime(cart.lane)}. Want to finish that, or look at something else?`;
  return `Hi ${first()}. Where will you be: your hostel, the canteen, or going out?`;
}

function chat(top: string, hint: string) {
  const msgs: Msg[] = mem.msgs.length ? mem.msgs : [{ who: 'bot', html: where === 'ai' ? 'Huddle is connected. What do you feel like eating?' : hello() }];
  const tools = (m: Msg) => (m.tools?.length ? `<details class="used"><summary>${MARK}Used ${NAME} · ${m.tools.length} step${m.tools.length > 1 ? 's' : ''}</summary>${m.tools.map((t) => `<details class="tool"><summary><i>MCP</i>${esc(t.name)}</summary><pre>→ ${esc(JSON.stringify(t.args))}\n← ${esc(JSON.stringify(t.out, null, 1).slice(0, 900))}</pre></details>`).join('')}</details>` : '');
  const q = asked && `<div class="msg bot"><div class="okc-card"><small>${MARK}${NAME} is asking you</small><p>${esc(asked.message)}</p><div>${/cancel/i.test(asked.title) ? '<button class="alt sm" data-act="reply" data-yes="0">Keep it</button><button class="stop solid sm grow" data-act="reply" data-yes="1">' : '<button class="stop sm" data-act="reply" data-yes="0">No</button><button class="go sm grow" data-act="reply" data-yes="1">'}${esc(asked.title)}</button></div></div></div>`;
  paint(`
    <div class="scr ask ${where}">${top}
      <div class="body chat" id="chat">${msgs.map((m) => `<div class="msg ${m.who}">${tools(m)}<div class="bubble">${m.html}</div></div>`).join('')}
        ${q || (thinking ? '<div class="msg bot"><div class="bubble typing"><i></i><i></i><i></i></div></div>' : '')}</div>
      <div class="ask-foot"><div class="sugg">${chips().map((s) => `<button data-act="say" data-text="${esc(s)}">${esc(s)}</button>`).join('')}</div>
        <form class="ask-in" id="askForm"><input id="askText" aria-label="Message" placeholder="${hint}" autocomplete="off"/><button aria-label="Send">${I.send}</button></form></div>
    </div>`);
  const c = $('#chat'); c.style.scrollBehavior = 'auto'; c.scrollTop = c.scrollHeight;
  $<HTMLFormElement>('#askForm').onsubmit = (e) => { e.preventDefault(); const i = $<HTMLInputElement>('#askText'), v = i.value.trim(); if (!v || (thinking && !asked)) return; i.value = ''; void say(v); };
}
route('ask', () => {
  use('ask');
  chat(`<div class="topbar ask-top"><button data-back aria-label="Back">${I.back}</button><span class="tb-t"><b>Ask ${NAME}</b><small>Say it, confirm it, pay</small></span><button class="clr" data-act="ask-clear">Clear</button></div>`, `Ask ${NAME}`);
});

// ---------- an assistant of the student's own ----------
let signIn: Awaited<ReturnType<typeof beginConnect>> | null = null;
route('ai', () => {
  use('ai');
  if (connected()) { signIn = null; chat('<div class="topbar ai-top"><span></span><span class="tb-t"><b>My assistant</b><small>Swiggy Huddle connected</small></span><button class="clr" data-act="ai-off">Disconnect</button></div>', 'Message your assistant'); return; }
  if (signIn) {
    // Huddle's own sign-in page. The assistant never sees the number or the code.
    paint(`<div class="scr ai"><div class="sheetbar"><button data-act="ai-stop">Cancel</button><b>Swiggy Huddle sign-in</b><span></span></div><iframe id="oauth" title="Sign in to Huddle" src="${esc(signIn.url)}"></iframe></div>`);
    const f = $<HTMLIFrameElement>('#oauth');
    // A phone fills these in too: its owner's number, then the code from the message.
    f.onload = () => {
      const d = f.contentDocument, i = d?.querySelector<HTMLInputElement>('#phone, #code');
      if (i && !i.value) i.value = i.id === 'phone' ? (me?.phone ?? '').replace(/\D/g, '').slice(-10) : /code is (\d{6})/.exec(d!.body.textContent ?? '')?.[1] ?? '';
    };
    const back = (e: MessageEvent) => {
      if (e.origin !== location.origin || typeof e.data?.oauth !== 'string' || !signIn) return;
      const s = signIn; signIn = null;
      void s.finish(e.data.oauth).then((ok) => { if (ok) seen('connect'); else toast('Not connected'); }, (err) => toast((err as Error).message)).then(() => { if (page === 'ai') go('ai'); });
    };
    addEventListener('message', back); onLeave(() => removeEventListener('message', back));
    return;
  }
  paint(`<div class="scr ai"><div class="topbar ai-top"><span></span><span class="tb-t"><b>My assistant</b><small>Any AI app that takes connectors</small></span><span></span></div>
    <div class="body connect"><span class="cn-ic">${MARK}</span><h1>Connect Swiggy Huddle</h1>
      <ul><li><b>✓</b>Find food you can pre-order</li><li><b>✓</b>Place an order after you say yes</li><li><b>✓</b>Tell you where it is</li><li class="no"><b>✕</b>It can never pay. You do, in Swiggy</li></ul>
      <button class="go wide" data-act="ai-on">Connect</button></div></div>`);
});
act('ai-on', async (el) => { (el as HTMLButtonElement).disabled = true; try { signIn = await beginConnect('My assistant'); } catch (e) { toast((e as Error).message); } if (page === 'ai') go('ai'); });
act('ai-stop', () => { signIn = null; go('ai'); });
act('ai-off', () => { asked?.reply(false); disconnect(); all.ai = fresh(); use('ai'); keep('ai', all.ai); go('ai'); });

act('say', (el) => say(el.dataset.text!));
act('reply', (el) => asked?.reply(el.dataset.yes === '1'));
act('ask-clear', () => { forget(); go('ask'); });

type Call = (name: string, args?: Record<string, unknown>) => Promise<any>;
export async function say(text: string) {
  const here = where, m = mem, show = () => { if (page === here) go(here); };
  const means = () => understand(text, { dishes: allDishes(), shown: m.shown, quoted: !!asked || !!m.quote });
  if (asked) { // typed instead of tapped: only a clear yes is a yes
    const yes = means().intent === 'yes'; m.msgs.push({ who: 'me', html: esc(text) }); asked.reply(yes); return;
  }
  if (thinking) return;
  m.msgs.push({ who: 'me', html: esc(text) });
  thinking = true; keep(here, m); show();
  const tools: NonNullable<Msg['tools']> = [], conn = here === 'ai' ? assistant : inApp;
  const ask = (q: Question) => new Promise<boolean>((res) => { asked = { ...q, reply: (yes) => { asked = null; res(yes); show(); } }; show(); });
  const call: Call = async (name, args = {}) => {
    try { const out = await conn.call(name, args, ask); tools.push({ name, args, out }); seen('ask'); return out; } catch (e) { tools.push({ name, args, out: { error: (e as Error).message } }); throw e; }
  };
  let html: string;
  try { html = await answer(means(), call); } catch (e) {
    const code = (e as ToolError).code;
    html = code === 'cancelled' ? 'Okay, nothing changed.' : code === 'signed_out' ? 'You need to connect Huddle again.' : `That didn't go through: ${esc((e as Error).message)}`;
  }
  thinking = false;
  m.msgs.push({ who: 'bot', html, tools }); keep(here, m);
  if (page === here) { go(here); $<HTMLInputElement>('#askText')?.focus({ preventScroll: true }); }
}

const card = (d: Dish) => `<span class="dc"><img src="${pic(d.name, d.category)}" alt=""/><span><b>${esc(d.name)}</b><small>${rupees(d.pricePaise)}</small></span><button data-act="say" data-text="Order the ${esc(d.name.toLowerCase())}">Order</button></span>`;
const show = (list: Dish[], text: string) => { mem.shown = list.slice(0, 3); mem.quote = null; return `${text}<span class="dcs">${mem.shown.map(card).join('')}</span>`; };
const whenWhere = (l: Lane) => (l === 'L3' ? `${esc(day(l))} from ${readyTime(l)}, at the restaurant` : `${esc(day(l))} ${readyTime(l)}, ${l === 'L2' ? `at ${esc(desk())}` : 'at the counter inside college'}`);

/** Prices it, then asks Huddle to place it. Huddle's server puts the total to the student; only a yes places it. */
async function order(d: Dish, quantity: number, call: Call, also: Dish[] = []) {
  const what = { run_id: lanes[d.lane].run!.id, items: [{ menu_item_id: d.id, quantity }, ...also.map((x) => ({ menu_item_id: x.id, quantity: 1 }))], pickup_point_id: pointFor(d.lane, findItem(d.id, d.lane)?.m.kitchenId)?.id };
  mem.quote = { dish: d, also, quantity }; mem.lane = d.lane;
  const q = await call('quote_order', what), r = await call('place_order', what);
  if (!r.order) throw new Error(r.message ?? 'not placed');
  mem.quote = null; mem.shown = [];
  S.paid[d.lane] = { totalPaise: q.totalPaise, feePaise: q.feePaise, onDemandFeePaise: q.onDemandFeePaise ?? q.feePaise + q.youSavePaise, regularPaise: null }; save();
  follow(d.lane, r.order.id); orderChanged();
  return `Done. Your place is held for 10 minutes. <button class="go inline-b" data-act="ask-pay" data-id="${r.order.id}">${where === 'ai' ? 'Open Swiggy to pay' : 'Pay'} ${rupees(q.totalPaise)}</button>`;
}

async function answer(m: Meaning, call: Call): Promise<string> {
  const o = orderOf();
  if (m.lane) mem.lane = m.lane;
  switch (m.intent) {
    case 'greet': if (o) await call('order_status', { order_id: o.id }); return hello();
    case 'howareyou': return `All good. ${o ? `Your order is ${esc(nowIs(o.l, o.s.status, o.s.readySent))}.` : 'Hungry, or just checking in?'}`;
    case 'thanks': return o ? `Anytime. I'll message you when bag ${esc(o.s.bagCode)} is ready.` : 'Anytime.';
    case 'bye': return 'See you. Your orders stay on track without me.';
    case 'who': return `I'm ${NAME}'s assistant. Not an AI model: I follow plain rules, and look everything up live through ${NAME}'s MCP server. Claude or ChatGPT can use the same tools to order for you.`;
    case 'help': return `Tell me what you feel like, a budget, or where you'll be. I can also track, cancel, or tell you what you've saved.${o ? " You have an order on the way, so you can ask about that too." : ''}`;
    case 'yes': {
      if (!mem.quote) return o ? `Your order is ${esc(nowIs(o.l, o.s.status, o.s.readySent))}.` : 'Tell me a dish, and I\'ll price it.';
      return order(mem.quote.dish, mem.quote.quantity, call, mem.quote.also);
    }
    case 'no': mem.quote = null; return 'No problem. Tell me if something else sounds good.';
    case 'status': {
      if (!o) { const r = await call('my_orders'); const x = r.orders?.[0]; return x ? `Nothing on the way. Your last order was from ${esc(x.kitchen)}, ${esc(statusLine(x.status, x.lane, false).toLowerCase())}.` : 'You have no orders yet.'; }
      const r = await call('order_status', { order_id: o.id });
      return `<b>${esc(statusLine(r.status, o.l, o.s.readySent))}</b>. ${r.items.map((i: { name: string }) => esc(i.name)).join(', ')}, bag ${esc(r.bagCode)}, ${o.l === 'L3' ? `at ${esc(r.kitchen.name)}` : `for ${at(r.slot?.at ?? r.run.readyAt)} at ${esc(r.pickupPoint.name)}`}. <button class="link" data-go="track/${o.id}">See it</button>`;
    }
    case 'cancel': {
      if (!o) return "You don't have an order to cancel.";
      const r = await call('order_status', { order_id: o.id });
      if (!r.canCancel) return `It's too late for that: cancelling closed at ${at(r.run.orderBy)}, and the kitchen has started. A friend can collect it for you, if that helps.`;
      const c = await call('cancel_order', { order_id: o.id });
      live[o.l]!.status = 'refunded'; orderChanged();
      return `Cancelled. ${c.refundPaise ? `${rupees(c.refundPaise)} is going back to you.` : 'Nothing was charged.'}`;
    }
    case 'friend': return o ? `Yes. Open the order and tap "Send a friend" for a one-time code. <button class="link" data-go="track/${o.id}">Open it</button>` : 'Yes. Once you have an order, you can give a friend a one-time code for that bag.';
    case 'late': {
      if (!o) return 'Nothing of yours is running late. If a kitchen ever is, you hear it from us first and get ₹20 credit.';
      const r = await call('order_status', { order_id: o.id }), c = r.receipt.creditsEarned.some((x: { reason: string }) => x.reason === 'late_kitchen');
      return c ? "The kitchen ran late, and ₹20 credit is already yours. Your food is still coming." : `It's on time, and ${esc(nowIs(o.l, r.status, o.s.readySent))}.`;
    }
    case 'savings': {
      const r = await call('my_savings'), a = r.savings?.allTime ?? {}, c = r.credit?.balancePaise ?? 0;
      return `<b>${rupees(a.savedPaise ?? 0)}</b> on delivery, over ${a.orders ?? 0} orders.${c ? ` And ${rupees(c)} credit to spend.` : ''}`;
    }
    case 'lastbite': {
      const r = await call('last_bite_nearby'), x = r.listings?.[0];
      return x ? `One bag at ${esc(desk())}: ${esc(x.items.join(', '))}, <b>${rupees(x.pricePaise)}</b>, half price. <button class="link" data-go="lane/L2">Get it</button>` : 'Nothing left over right now. Unclaimed bags go half price about 30 minutes after a run.';
    }
    case 'group': return `Start a cart for your hostel, then tap "Order with your floor". Everyone pays their own, and with five in, your fee is ₹0. <button class="link" data-go="lane/L2">Start one</button>`;
    case 'fees': return 'In your hostel: ₹4 to ₹15, because everyone shares one bike. At the canteen: ₹1 to ₹5. Going out: ₹0.';
    case 'how': return "Order now, and a rider comes just for you. Order ahead, and your food meets you at a fixed time: one bike for the whole hostel, a shelf at the canteen, or a counter at the restaurant. That's why the fee is small.";
    case 'now': return `Then ${NAME} isn't it. Order now on Swiggy, about 30 to 40 minutes with your own rider. <button class="link" data-go="home">Show me</button>`;
    case 'cheaper': {
      const base = mem.quote?.dish ?? [...mem.shown].sort((a, b) => a.pricePaise - b.pricePaise)[0];
      if (!base) return "Cheaper than what? Give me a budget, like “under ₹50”.";
      await call('run_menu', { run_id: lanes[base.lane].run!.id });
      const list = allDishes().filter((d) => d.lane === base.lane && d.pricePaise < base.pricePaise).sort((a, b) => b.pricePaise - a.pricePaise);
      return list.length ? show(list, `Less than ${esc(base.name.toLowerCase())}:`) : `${esc(base.name)} is already the cheapest there.`;
    }
    case 'other': {
      const l = mem.lane ?? 'L2', had = new Set(mem.shown.map((d) => d.id));
      await call('run_menu', { run_id: lanes[l].run!.id });
      const list = allDishes().filter((d) => d.lane === l && !had.has(d.id) && d.id !== mem.quote?.dish.id);
      return list.length ? show(list, 'How about these?') : "That's everything on this run.";
    }
    case 'whatson': {
      const l = mem.lane ?? 'L2';
      const r = await call('whats_on', { lane: l });
      const run = (r.runs ?? []).find((x: { canOrder: boolean }) => x.canOrder);
      if (!run) return `Nothing is open ${l === 'L1' ? 'at the canteen' : l === 'L2' ? 'for the hostel' : 'for going out'} right now.`;
      return show(allDishes().filter((d) => d.lane === l && (l === 'L1' || sidesOnly(l) ? d.category !== 'grocery' : d.category === 'meal')), `<b>${WAY[l].verb}</b>, ${whenWhere(l)}. Order by ${lockTime(l)}, ${run.placesLeft} places left.`);
    }
    case 'goeswith': {
      await call('run_menu', { run_id: lanes.L2.run!.id });
      const pick = (c: string, re = /./) => allDishes().find((d) => d.lane === 'L2' && d.category === c && re.test(d.name));
      const list = [pick('snack'), pick('drink', /energy|buttermilk/i), pick('dessert')].filter((d): d is Dish => !!d);
      mem.lane = 'L2';
      return list.length ? show(list, `You have the main. Add one of these, ${whenWhere('L2')}:`) : 'Nothing on the side right now.';
    }
    case 'food': {
      if (m.dish) {
        if (!lanes[m.dish.lane].run) return 'That one is switched off by your college right now.';
        // Two things named together are an order. Huddle's server still asks before it places anything.
        if (m.wantsOrder || m.also.length) return order(m.dish, m.quantity, call, m.also);
        await call('run_menu', { run_id: lanes[m.dish.lane].run!.id });
        mem.lane = m.dish.lane;
        const one = show([m.dish], `${whenWhere(m.dish.lane)}:`);
        mem.quote = { dish: m.dish, quantity: m.quantity };
        return one;
      }
      let l: Lane = m.lane ?? (m.time && m.time < '12:00' ? 'L1' : mem.lane ?? 'L2');
      let near = '';
      if (m.time) {
        const r = await call('snap_to_run', { lane: l, time: m.time });
        if (!r.run) return `Nothing near that time. ${WAY[l].verb} is at ${readyTime(l)}.`;
        const ready = () =>  new Date(lanes[l].tt!.ready).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' }), min = (x: string) => Number(x.slice(0, 2)) * 60 + Number(x.slice(3)), far = () => Math.abs(min(ready()) - min(m.time!)) > 20;
        // Show the run at the time they asked for; say so plainly when that one can't be booked.
        if (far()) await loadLane(l, r.run.id);
        if (far()) near = 'The nearest I can book. ';
      } else if (lanes[l].run) await call('run_menu', { run_id: lanes[l].run!.id });
      let list = matches(m, allDishes(), l);
      if (!list.length) { const other = (['L2', 'L1', 'L3'] as Lane[]).find((x) => x !== l && matches(m, allDishes(), x).length); if (other) { l = other; list = matches(m, allDishes(), l); } }
      mem.lane = l;
      // The mess is serving the main that night, so a "dinner" is what goes with it.
      if (!list.length && m.kind === 'meal' && sidesOnly('L2')) {
        mem.lane = 'L2'; list = matches({ ...m, kind: null }, allDishes(), 'L2').filter((d) => d.category !== 'grocery');
        if (list.length) return show(list, `Your mess already has the main that night. These go with it, ${whenWhere('L2')}:`);
      }
      if (!list.length) return `Nothing like that${m.maxPaise ? ` under ${rupees(m.maxPaise)}` : ''} right now. Want to see everything on the run?`;
      const said = [m.veg && 'veg', m.taste, m.maxPaise && `under ${rupees(m.maxPaise)}`].filter(Boolean).join(', ');
      return show(list, `${near}${said ? `${said[0].toUpperCase()}${said.slice(1)}. ` : ''}${whenWhere(l)}:`);
    }
    default: if (m.wantsOrder) {
      const l = mem.lane ?? 'L2';
      if (lanes[l].run) { await call('run_menu', { run_id: lanes[l].run!.id }); return show(allDishes().filter((d) => d.lane === l && d.category !== 'grocery'), `That isn't on the menu right now. This is, ${whenWhere(l)}:`); }
    }
    return `I didn't get that. ${o ? 'Are you asking about your order, or something new to eat?' : "Tell me a dish, a budget, or where you'll be."}`;
  }
}
act('ask-pay', async (el) => {
  const o = await api<Order>(`/me/orders/${el.dataset.id}`);
  // From another app, Swiggy opens first. Paying only ever happens here.
  if (page === 'ai') { go(`track/${o.id}`); await wait(700); }
  if (o.pendingPayment) payHeld(o); else go(`track/${o.id}`);
});
