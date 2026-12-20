/** Shared by every screen: helpers, the engine drawing, signed-in sessions and the MCP client. */
import type { Lane } from './understand';

// ---------- helpers ----------
export const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector(s) as T;
export const esc = (s: string) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const rupees = (p: number) => `₹${(p / 100).toLocaleString('en-IN', { minimumFractionDigits: p % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const screen = $('#screen');
export const NAME = 'Huddle';
export const MARK = '<svg class="mk" viewBox="0 0 40 40" aria-hidden="true"><circle cx="13" cy="16" r="6"/><circle cx="27" cy="16" r="6"/><circle cx="20" cy="28" r="6"/></svg>';
export const SPARK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2l1.8 6.2L20 10l-6.2 1.8L12 18l-1.8-6.2L4 10l6.2-1.8zM19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9z"/></svg>';
export const I = {
  back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15.4 4.6 8 12l7.4 7.4-1.4 1.4L5.2 12 14 3.2z"/></svg>',
  search: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 3a7 7 0 1 0 4.2 12.6l4.6 4.6 1.4-1.4-4.6-4.6A7 7 0 0 0 10 3zm0 2a5 5 0 1 1 0 10 5 5 0 0 1 0-10z"/></svg>',
  pin: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2a7 7 0 0 1 7 7c0 5-7 13-7 13S5 14 5 9a7 7 0 0 1 7-7zm0 4a3 3 0 1 0 0 6 3 3 0 0 0 0-6z"/></svg>',
  send: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 20.5 21 12 3 3.5v6.6l12 1.9-12 1.9z"/></svg>',
  bike: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 18a3 3 0 1 1 0-6 3 3 0 0 1 0 6zm0-1.6a1.4 1.4 0 1 0 0-2.8 1.4 1.4 0 0 0 0 2.8zM19 18a3 3 0 1 1 0-6 3 3 0 0 1 0 6zm0-1.6a1.4 1.4 0 1 0 0-2.8 1.4 1.4 0 0 0 0 2.8zM12.6 6H15l1.5 4.2A4.6 4.6 0 0 1 19 10v1.6a3.4 3.4 0 0 0-3.3 2.4H9.6L7.8 10H4V8.4h4.8l1.7 3.6h3.6l-1-3H12z"/></svg>',
};

export const clean = (n: string) => n.replace(/\s*\(stand-in\)/i, '').replace(/^Stand-in\s+/i, '');
/** Times are campus times, whatever the viewer's time zone. */
export const at = (d: string | Date) => new Date(d).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }).toUpperCase();
export const plus = (d: string | Date, min: number) => new Date(+new Date(d) + min * 60_000);
/** Hides something after its short way out has played. */
const hiding = new WeakMap<HTMLElement, number>();
export function hide(el: HTMLElement) { if (el.hidden) return; el.classList.add('out'); clearTimeout(hiding.get(el)); hiding.set(el, window.setTimeout(() => { el.hidden = true; el.classList.remove('out'); }, 180)); }
export function reveal(el: HTMLElement) { clearTimeout(hiding.get(el)); el.hidden = false; el.classList.remove('in', 'out'); void el.offsetWidth; el.classList.add('in'); }
let toastT = 0;
export function toast(t: string) {
  const el = $('#toast'); el.textContent = t; reveal(el);
  clearTimeout(toastT); toastT = window.setTimeout(() => hide(el), 2400);
}
/** Runs on every frame the screen draws, and a few times a second while the window is hidden. Returns its stop. */
export function everyFrame(f: () => void) {
  let on = true, last = 0;
  const run = () => { if (!on) return; last = performance.now(); f(); requestAnimationFrame(run); };
  requestAnimationFrame(run);
  const slow = setInterval(() => { if (performance.now() - last > 200) f(); }, 100);
  return () => { on = false; clearInterval(slow); };
}
/** Fetches pictures before they are needed, so menus open with their photos in place. */
export const preload = (urls: string[]) => [...new Set(urls)].filter((u) => !u.startsWith('data:')).forEach((u) => { const i = new Image(); i.decoding = 'async'; i.src = u; });
// ---------- live architecture: lit by each real call ----------
export const arch = (() => {
  const N: Record<string, [number, number, string, string]> = {
    app: [180, 30, 'Swiggy app', 'student · Huddle tab'],
    as: [55, 112, 'AI assistant', 'Ask Huddle · Claude'],
    pay: [305, 112, 'Swiggy Pay', 'payment page'],
    mcp: [55, 200, 'Huddle MCP', '/mcp · tools'],
    push: [305, 200, 'Swiggy push', 'notifications'],
    api: [180, 288, 'Huddle backend', 'orders · scheduler · ledger'],
    sw: [305, 288, 'Swiggy MCP', 'menus · prices · cart'],
    k: [55, 392, 'Restaurant', 'run sheet · bags'],
    d: [180, 438, 'Swiggy dispatch', 'existing fleet'],
    desk: [305, 392, 'Hostel desk', 'scan to collect'],
  };
  const E: Record<string, [string, string, boolean]> = { // [from, to, isMcp]
    'app-as': ['app', 'as', false], 'as-mcp': ['as', 'mcp', true], 'mcp-api': ['mcp', 'api', true], 'app-api': ['app', 'api', false],
    'app-pay': ['app', 'pay', false], 'pay-api': ['pay', 'api', false], 'api-sw': ['api', 'sw', true], 'api-push': ['api', 'push', false],
    'push-app': ['push', 'app', false], 'api-k': ['api', 'k', false], 'api-d': ['api', 'd', false], 'd-desk': ['d', 'desk', false], 'desk-api': ['desk', 'api', false],
  };
  const svg = $('#arch');
  const edge = ([a, b]: [string, string, boolean]) => { const [x1, y1] = N[a], [x2, y2] = N[b]; return `M${x1} ${y1} L${x2} ${y2}`; };
  svg.innerHTML = `${Object.entries(E).map(([id, e]) => `<path id="e-${id}" class="edge ${e[2] ? 'mcp' : ''}" d="${edge(e)}"/>`).join('')}
    ${Object.entries(N).map(([id, [x, y, t, s]]) => `<g id="n-${id}" class="node ${['mcp', 'sw'].includes(id) ? 'mcp' : id === 'api' ? 'core' : ''}" transform="translate(${x},${y})">
      <rect x="${id === 'api' ? -66 : -52}" y="-21" width="${id === 'api' ? 132 : 104}" height="42" rx="12"/><text y="-3" class="nt">${t}</text><text y="12" class="ns">${s}</text></g>`).join('')}`;
  const list = $('#flow');
  function flow(edges: string[], who: string, what: string) {
    for (const id of edges) {
      const p = svg.querySelector<SVGPathElement>(`#e-${id}`);
      if (!p) continue;
      p.classList.remove('hot'); void p.getBoundingClientRect(); p.classList.add('hot');
      const [a, b] = E[id];
      [a, b].forEach((n) => { const g = svg.querySelector(`#n-${n}`)!; g.classList.remove('hot'); void (g as SVGGElement).getBoundingClientRect(); g.classList.add('hot'); });
      const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      dot.setAttribute('r', '4.5'); dot.setAttribute('class', `dot ${E[id][2] ? 'mcp' : ''}`);
      const [x1, y1] = N[a], [x2, y2] = N[b];
      dot.animate([{ transform: `translate(${x1}px,${y1}px)` }, { transform: `translate(${x2}px,${y2}px)` }], { duration: 650, easing: 'ease-in-out' }).onfinish = () => dot.remove();
      svg.appendChild(dot);
    }
    const li = document.createElement('li');
    const mcp = edges.some((e) => E[e]?.[2]);
    li.innerHTML = `<b class="${mcp ? 'mcp' : ''}">${esc(who)}</b><span>${esc(what)}</span>`;
    list.prepend(li);
    while (list.children.length > 6) list.lastElementChild!.remove();
  }
  return { flow };
})();

// ---------- sessions: the student, and the staff whose screens the story visits ----------
const tokens = new Map<string, Promise<string>>();
export const STUDENT = '9000010001';
const owner = (t: string) => { try { return JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).sub as string; } catch { return ''; } };
async function signIn(phone: string): Promise<string> {
  const key = `huddle.token.${phone}`;
  const c = sessionStorage.getItem(key);
  if (c && await fetch('/me', { headers: { Authorization: `Bearer ${c}`, Accept: 'application/json' } }).then((r) => r.ok).catch(() => false)) return c;
  const r = await fetch('/integration/v1/dev/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone }) });
  if (!r.ok) throw new Error('The prototype needs the development backend running.');
  const t = (await r.json()).token as string;
  // The backend was set up afresh: same student, new account. What this page remembers belongs to the old one, so start clean.
  if (c && phone === STUDENT && owner(c) !== owner(t)) {
    Object.keys(sessionStorage).filter((k) => k.startsWith('huddle.')).forEach((k) => sessionStorage.removeItem(k));
    sessionStorage.setItem(key, t); location.reload();
    return new Promise(() => undefined);
  }
  sessionStorage.setItem(key, t);
  return t;
}
/** What the backend refused, with its reason code. */
export class ApiError extends Error { constructor(message: string, readonly code: string) { super(message); } }
const token = (phone: string) => { if (!tokens.has(phone)) { const p = signIn(phone); p.catch(() => tokens.delete(phone)); tokens.set(phone, p); } return tokens.get(phone)!; };
/** One call to the real backend, as the student unless another person's phone is given. */
export async function api<T = any>(path: string, method = 'GET', body?: unknown, phone = STUDENT, again = true): Promise<T> {
  const mine = await token(phone), signed = tokens.get(phone);
  const r = await fetch(path, { method, headers: { Accept: 'application/json', Authorization: `Bearer ${mine}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  // A sign-in that ran out is renewed here, so nobody is ever told about it.
  if (r.status === 401 && again) { if (tokens.get(phone) === signed) tokens.delete(phone); return api<T>(path, method, body, phone, false); }
  if (r.status >= 502 && method === 'GET' && again) { await wait(1200); return api<T>(path, method, body, phone, false); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(j.message ?? r.statusText, j.code ?? String(r.status));
  return j as T;
}
export const DEMO = '/integration/v1/dev/demo';
export type { Lane };
