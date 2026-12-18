/**
 * Swiggy app preview: a stand-in for the Swiggy app that mounts Bell as its Bell tab through the
 * public SDK (/sdk/bell-tab.js), exactly as Swiggy would. It also plays Swiggy's side of the
 * contract on a development server: the session exchange, Swiggy Pay's checkout, and Swiggy's
 * own Food, Instamart and Dineout screens that Bell hands over to. Development and demo use only.
 */
import './preview.css';

type Theme = 'light' | 'dark' | 'system';
interface Tab {
  ready: boolean;
  on(type: string, fn: (payload: any, type: string) => void): () => void;
  navigate(path: string): void;
  setToken(t: string | null): void;
  setTheme(theme?: Theme, accent?: string | null): void;
  setVisible(v: boolean): void;
  back(): Promise<boolean>;
  checkoutResult(checkoutId: string, status: 'success' | 'failed' | 'cancelled'): void;
}
declare global { interface Window { BellTab: { mount(el: HTMLElement, o: Record<string, unknown>): Tab } } }

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector(s) as T;
const $$ = <T extends HTMLElement = HTMLElement>(s: string) => [...document.querySelectorAll(s)] as T[];
const img = (s: string) => `/img/food/${s}.jpg`;

// ---------- host content (illustrative only) ----------
const CATS = [['Biryani', 'biryani'], ['Dosa', 'masala-dosa'], ['Rolls', 'kathi-roll'], ['Coffee', 'filter-coffee'], ['Thali', 'thali'], ['Desserts', 'gulab-jamun']];
const RESTAURANTS = [
  ['Annapoorna Mess', 'South Indian · 1.2 km', '4.4', 'idli'], ['Biryani Junction', 'Biryani · 2.1 km', '4.2', 'mutton-biryani'],
  ['Roll Republic', 'Rolls · 1.8 km', '4.1', 'kathi-roll'], ['Kulfi Corner', 'Desserts · 0.9 km', '4.6', 'kulfi'],
];
const MART = [['Chips', 'chips'], ['Cola', 'cola'], ['Chocolate', 'chocolate'], ['Juice', 'juice'], ['Fruit bowl', 'fruit-bowl'], ['Lassi', 'lassi']];
$('#cats').innerHTML = CATS.map(([l, s]) => `<span class="cat"><img src="${img(s)}" alt="" loading="lazy"/><b>${l}</b></span>`).join('');
const restHtml = (list: string[][]) => list.map(([n, m, r, s]) => `<article class="r"><img src="${img(s)}" alt="" loading="lazy"/><div><b>${n}</b><small>★ ${r} · ${m}</small></div></article>`).join('');
$('#rest').innerHTML = restHtml(RESTAURANTS);
$('#dine').innerHTML = restHtml([...RESTAURANTS].reverse());
$('#mart').innerHTML = MART.map(([l, s]) => `<span class="g"><img src="${img(s)}" alt="" loading="lazy"/><b>${l}</b><small>10 mins</small></span>`).join('');

const clock = () => { $('#clock').textContent = new Date().toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }).replace(/\s?[ap]m/i, ''); };
clock(); setInterval(clock, 30_000);

// ---------- event log ----------
let count = 0;
function log(type: string, payload: unknown, dir: 'in' | 'out' = 'in') {
  count += 1; $('#count').textContent = String(count);
  const li = document.createElement('li');
  li.className = `ev ev-${dir} ev-${type.replace(/[^a-z-]/g, '')}`;
  const t = new Date().toLocaleTimeString('en-IN', { hour12: false });
  const body = payload && Object.keys(payload as object).length ? JSON.stringify(payload) : '';
  li.innerHTML = `<span class="ev-time">${t}</span><b>${dir === 'out' ? '→ ' : ''}${type}</b><code></code>`;
  li.querySelector('code')!.textContent = body;
  $('#log').prepend(li);
  while ($('#log').children.length > 120) $('#log').lastElementChild?.remove();
}
$('#clear').onclick = () => { $('#log').innerHTML = ''; count = 0; $('#count').textContent = '0'; };

// ---------- session (Swiggy's session exchange) ----------
/**
 * Swiggy's backend calls Bell's signed POST /integration/v1/session for the signed-in Swiggy
 * user and hands the Bell token to the tab. Here Bell's development-only /integration/v1/dev/session
 * plays Swiggy's backend for a seeded demo student (and, with the Swiggy stand-in running,
 * brings that student's Swiggy token too).
 */
const TOKEN_CACHE = 'host-preview.bellToken';
async function exchangeToken(): Promise<string | null> {
  // Like a real host, keep the exchanged token for the session instead of minting one per request.
  const cached = sessionStorage.getItem(TOKEN_CACHE);
  if (cached) {
    const ok = await fetch('/me', { headers: { Accept: 'application/json', Authorization: `Bearer ${cached}` } }).then((r) => r.ok).catch(() => false);
    if (ok) return cached;
    sessionStorage.removeItem(TOKEN_CACHE);
  }
  const t = await mintToken();
  if (t) sessionStorage.setItem(TOKEN_CACHE, t);
  return t;
}
const post = (path: string, body: unknown) => fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) })
  .then(async (r) => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.message ?? r.statusText); return j; });
async function mintToken(): Promise<string | null> {
  try {
    const r = await post('/integration/v1/dev/session', { phone: '9000010001' });
    return r.token as string;
  } catch (e) {
    throw new Error(`Swiggy session exchange failed (${(e as Error).message}). The preview needs a development Bell server.`);
  }
}
const ssoBox = $<HTMLInputElement>('#sso');

// ---------- theme ----------
let theme: Theme = 'light';
let accent = '#fc8019';
const mq = matchMedia('(prefers-color-scheme: dark)');
function paintHost() {
  const dark = theme === 'dark' || (theme === 'system' && mq.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.documentElement.style.setProperty('--accent', accent);
}
mq.addEventListener('change', paintHost);
paintHost();

// ---------- Bell tab ----------
const tab = window.BellTab.mount($('#bellview'), {
  src: '/',
  hostName: 'Swiggy',
  theme,
  accent,
  visible: false, // lazy: loads the first time the tab opens
  getToken: async () => {
    if (!ssoBox.checked) { log('host: user not signed in, Bell shows its own login', {}, 'out'); return null; }
    const t = await exchangeToken();
    log('auth', { token: `${t!.slice(0, 12)}…` }, 'out');
    return t;
  },
});
tab.on('*', (payload, type) => log(type, payload));
tab.on('cart', ({ count: n }) => {
  const b = $('#badge'); b.hidden = !n; b.textContent = String(n);
  if (n) { b.classList.remove('bump'); void b.offsetWidth; b.classList.add('bump'); }
});
tab.on('order-placed', () => toast("Order placed. Once paid, it appears in Swiggy's Orders tab."));

// ---------- Swiggy Pay (Bell's `checkout` event) ----------
// Real Swiggy: the app opens Swiggy's checkout for the checkout id; Swiggy's backend reads the
// amount from Bell (GET /integration/v1/checkouts/:id, signed) and reports the result
// (POST /integration/v1/payments, signed). Here a development endpoint stands in for that call.
tab.on('checkout', ({ checkoutId, amountPaise, label }) => {
  document.querySelector('.host-pay')?.remove();
  const sheet = document.createElement('div');
  sheet.className = 'host-pay';
  sheet.innerHTML = `<div class="host-pay-card" role="dialog" aria-label="Swiggy checkout">
    <small>Swiggy checkout (preview)</small><b class="host-pay-label"></b><strong>₹${(amountPaise / 100).toFixed(2)}</strong>
    <label><input type="radio" name="pm" checked> Swiggy Money</label><label><input type="radio" name="pm"> UPI · saved</label>
    <button class="host-pay-go">Pay ₹${(amountPaise / 100).toFixed(0)}</button>
    <div class="host-pay-row"><button class="link host-pay-fail">Payment fails</button><button class="link host-pay-cancel">Cancel</button></div></div>`;
  sheet.querySelector('.host-pay-label')!.textContent = label;
  const finish = async (status: 'success' | 'failed' | 'cancelled') => {
    sheet.querySelectorAll('button').forEach((b) => ((b as HTMLButtonElement).disabled = true));
    try {
      if (status !== 'cancelled') await post(`/payments/mock/${encodeURIComponent(checkoutId)}/${status === 'success' ? 'succeed' : 'fail'}`, {});
    } catch (e) { toast((e as Error).message); status = 'failed'; }
    sheet.remove();
    tab.checkoutResult(checkoutId, status);
    log('checkout-result', { checkoutId, status }, 'out');
  };
  (sheet.querySelector('.host-pay-go') as HTMLButtonElement).onclick = () => finish('success');
  (sheet.querySelector('.host-pay-fail') as HTMLButtonElement).onclick = () => finish('failed');
  (sheet.querySelector('.host-pay-cancel') as HTMLButtonElement).onclick = () => finish('cancelled');
  $('#device').appendChild(sheet);
});

// ---------- Bell hands over to Swiggy's own screens ----------
tab.on('open-host', (t: { target: string; restaurantId?: string; query?: string }) => {
  if (t.target === 'instamart') { show('instamart'); toast(t.query ? `Instamart: "${t.query}"` : 'Instamart'); }
  else if (t.target === 'dineout') { show('dineout'); toast(t.restaurantId ? `Dineout: restaurant ${t.restaurantId}` : 'Dineout'); }
  else if (t.target === 'food-cart') { show('food'); toast('Swiggy cart and checkout would open here.'); }
  else if (t.target === 'restaurant') { show('food'); toast(`Swiggy restaurant ${t.restaurantId} would open here.`); }
  else if (t.target === 'orders') toast("Swiggy's Orders tab would open here.");
});
tab.on('haptic', ({ style }) => { if (style !== 'light') $('#device').animate([{ transform: 'translateX(0)' }, { transform: 'translateX(-2px)' }, { transform: 'translateX(2px)' }, { transform: 'translateX(0)' }], { duration: 160 }); });

// ---------- host tab bar ----------
let current = 'food';
function show(name: string) {
  current = name;
  $$('.tabbar button').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
  $$('.panelview').forEach((p) => p.classList.toggle('on', p.dataset.tab === name));
  tab.setVisible(name === 'bell');
  if (name === 'bell') document.querySelector('.tab-new')?.remove();
}
$$('.tabbar button').forEach((b) => (b.onclick = () => show(b.dataset.tab!)));
$$('[data-open-bell]').forEach((b) => (b.onclick = () => { show('bell'); tab.navigate(b.dataset.openBell!); }));

// ---------- console controls ----------
$('#signin').onclick = async () => {
  try { const t = await exchangeToken(); tab.setToken(t); log('auth', { token: `${t!.slice(0, 12)}…` }, 'out'); show('bell'); } catch (e) { toast((e as Error).message); }
};
$('#signout').onclick = () => { tab.setToken(null); log('auth', { token: null }, 'out'); };
$$('#theme button').forEach((b) => (b.onclick = () => {
  theme = b.dataset.v as Theme;
  $$('#theme button').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-checked', String(x === b)); });
  paintHost(); tab.setTheme(theme); log('theme', { theme }, 'out');
}));
$$('#accent button').forEach((b) => (b.onclick = () => {
  accent = b.dataset.v!;
  $$('#accent button').forEach((x) => x.classList.toggle('on', x === b));
  paintHost(); tab.setTheme(undefined, accent); log('theme', { accent }, 'out');
}));
$$('[data-nav]').forEach((b) => (b.onclick = () => { show('bell'); tab.navigate(b.dataset.nav!); log('navigate', { path: b.dataset.nav }, 'out'); }));
$('#back').onclick = async () => {
  if (current !== 'bell') { show('food'); $('#backres').textContent = 'Host handled it (went to Food).'; return; }
  log('back', {}, 'out');
  const handled = await tab.back();
  $('#backres').textContent = handled ? 'Bell handled it.' : 'Bell had nowhere to go back to, so the host returned to Food.';
  if (!handled) show('food');
};

function toast(text: string) {
  const t = document.createElement('div');
  t.className = 'host-toast'; t.textContent = text;
  $('#device').appendChild(t);
  setTimeout(() => t.remove(), 3200);
}
