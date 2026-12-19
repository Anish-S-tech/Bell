/**
 * Host integration: Bell is a feature of the Swiggy app and runs as its Bell tab (a WebView in
 * the Swiggy app, or an <iframe> on swiggy.com). Swiggy provides the session, the payment
 * (Swiggy Pay), order history, push, and its own Food, Instamart and Dineout screens; Bell asks
 * for them over this bridge. Outside a host, Bell runs only as a development preview and as
 * the partner console for kitchens, riders, desks and college admins.
 *
 * The host tells Bell how it is embedded, either with URL parameters on the first load
 * (`?embed=1&platform=web&origin=https://host.example&theme=dark&accent=%23fc8019`) or by
 * injecting `window.__BELL_HOST__` before the page loads (native WebViews). Bell then:
 *   - hides its own chrome where the host draws it (bottom tabs, safe areas);
 *   - follows the host's theme and accent colour;
 *   - talks to the host over a small, versioned message protocol (see INTEGRATION.md).
 *
 * Messages from Bell:  { source: 'bell', v: 1, type, payload }
 * Messages to Bell:    { source: 'host', v: 1, type, payload, id? }
 */

export const PROTOCOL_VERSION = 1;

export type HostPlatform = 'web' | 'android' | 'ios' | 'react-native';
export type ThemePref = 'light' | 'dark' | 'system';

export interface HostConfig {
  /** True when Bell runs inside a host app (iframe or WebView). */
  embedded: boolean;
  platform: HostPlatform;
  /** The host page's origin, for iframe embedding. Messages go only there and are accepted only from there. */
  hostOrigin: string | null;
  /** Shown in copy such as "Continue with your … account". */
  hostName: string;
  theme: ThemePref;
  /** Optional accent colour (#rrggbb) to match the host's brand. */
  accent: string | null;
  /** The host draws the bottom navigation, so Bell hides its own. */
  hostNav: boolean;
  /** The host can sign the user in (single sign-on). */
  sso: boolean;
  insets: { top: number; bottom: number };
}

/** Events Bell sends to the host. */
export interface BellEvents {
  ready: { version: number; path: string; authenticated: boolean; capabilities: string[] };
  route: { path: string; canGoBack: boolean };
  cart: { count: number; totalPaise: number; runName: string | null };
  'order-placed': { orderId: string; totalPaise: number };
  'auth-required': { reason: 'no-session' | 'expired' | 'user' };
  'signed-out': Record<string, never>;
  share: { text: string; url?: string; title?: string };
  haptic: { style: 'light' | 'medium' | 'success' | 'error' };
  'back-result': { id?: string; handled: boolean };
  error: { message: string; fatal: boolean };
  /**
   * Pay with Swiggy Pay. The host opens Swiggy's own checkout for this checkout id; Swiggy's
   * backend reads the amount from Bell, never from this message. Answered by `checkout-result`.
   */
  checkout: { checkoutId: string; amountPaise: number; label: string };
  /** Open one of the host's own screens instead of Bell rebuilding it. */
  'open-host': HostTarget;
}

/** Swiggy screens Bell hands over to. Ids are Swiggy's own (from Swiggy's MCP results). */
export type HostTarget =
  | { target: 'food-cart' }
  | { target: 'restaurant'; restaurantId: string }
  | { target: 'instamart'; query?: string }
  | { target: 'dineout'; restaurantId?: string; query?: string }
  | { target: 'orders' };

/** Commands the host sends to Bell. */
export interface HostCommands {
  auth: { token: string | null };
  navigate: { path: string };
  theme: { theme?: ThemePref; accent?: string | null };
  back: Record<string, never>;
  visibility: { visible: boolean };
  /** Something changed outside Bell (a Swiggy push, a payment): refetch what is on screen. */
  refresh: Record<string, never>;
  insets: { top?: number; bottom?: number };
  /** The result of a `checkout`. Only updates the screen: Bell marks orders paid on Swiggy's server call alone. */
  'checkout-result': { checkoutId: string; status: 'success' | 'failed' | 'cancelled' };
}

const STORE = 'bell.host';
const injected = (): Partial<HostConfig> & { token?: string } =>
  ((window as unknown as { __BELL_HOST__?: Partial<HostConfig> & { token?: string } }).__BELL_HOST__) ?? {};

/** Origins allowed to embed Bell in an iframe. Comma-separated VITE_HOST_ORIGINS; localhost is allowed in development. */
const ALLOWED = ((import.meta.env.VITE_HOST_ORIGINS as string | undefined) ?? '').split(',').map((s) => s.trim()).filter(Boolean);
export function originAllowed(origin: string | null): boolean {
  if (!origin) return false;
  if (origin === location.origin || ALLOWED.includes(origin) || ALLOWED.includes('*')) return true;
  return import.meta.env.DEV && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
}

const isColor = (c: unknown): c is string => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);
const num = (v: string | null | undefined) => (v && !Number.isNaN(Number(v)) ? Math.max(0, Number(v)) : undefined);

function detect(): HostConfig {
  const p = new URLSearchParams(location.search);
  const inj = injected();
  let saved: Partial<HostConfig> = {};
  try { saved = JSON.parse(sessionStorage.getItem(STORE) ?? '{}'); } catch { /* storage blocked */ }

  const w = window as unknown as { ReactNativeWebView?: unknown; BellAndroid?: unknown; webkit?: { messageHandlers?: { bell?: unknown } } };
  const nativePlatform: HostPlatform | null = w.ReactNativeWebView ? 'react-native' : w.BellAndroid ? 'android' : w.webkit?.messageHandlers?.bell ? 'ios' : null;
  const framed = (() => { try { return window.self !== window.top; } catch { return true; } })();

  const fromUrl = p.get('embed') === '1';
  // A remembered web embedding counts only while still framed (the same browser tab may later open Bell on its own).
  const embedded = !!(fromUrl || inj.embedded || nativePlatform || (saved.embedded && (framed || saved.platform !== 'web')));
  const mem: Partial<HostConfig> = embedded ? saved : {};
  const platform = (inj.platform ?? (p.get('platform') as HostPlatform | null) ?? nativePlatform ?? mem.platform ?? 'web') as HostPlatform;

  // For iframes, trust only an allow-listed origin, and only if we really are framed.
  const claimedOrigin = p.get('origin') ?? inj.hostOrigin ?? mem.hostOrigin ?? null;
  const hostOrigin = platform === 'web' && framed && originAllowed(claimedOrigin) ? claimedOrigin : null;
  if (embedded && platform === 'web' && framed && claimedOrigin && !hostOrigin) {
    console.warn(`[bell] ${claimedOrigin} is not an allowed host origin; the host bridge is off.`);
  }

  const theme = (inj.theme ?? p.get('theme') ?? mem.theme ?? (embedded ? 'system' : null)) as ThemePref | null;
  const accent = [inj.accent, p.get('accent'), mem.accent].find(isColor) ?? null;
  const cfg: HostConfig = {
    embedded,
    platform,
    hostOrigin,
    hostName: (inj.hostName ?? p.get('host') ?? mem.hostName ?? 'Swiggy').slice(0, 24),
    theme: theme ?? readThemePref(),
    accent,
    hostNav: embedded && (inj.hostNav ?? (p.has('host_nav') ? p.get('host_nav') !== '0' : mem.hostNav ?? true)),
    sso: embedded && (inj.sso ?? (p.has('sso') ? p.get('sso') !== '0' : mem.sso ?? true)),
    insets: {
      top: inj.insets?.top ?? num(p.get('inset_top')) ?? mem.insets?.top ?? 0,
      bottom: inj.insets?.bottom ?? num(p.get('inset_bottom')) ?? mem.insets?.bottom ?? 0,
    },
  };
  if (embedded) {
    try { sessionStorage.setItem(STORE, JSON.stringify(cfg)); } catch { /* ignore */ }
  }
  // Keep app URLs clean: the host parameters were read once and are remembered for this session.
  if (fromUrl) {
    ['embed', 'platform', 'origin', 'host', 'theme', 'accent', 'host_nav', 'sso', 'inset_top', 'inset_bottom'].forEach((k) => p.delete(k));
    const qs = p.toString();
    history.replaceState(history.state, '', location.pathname + (qs ? `?${qs}` : '') + location.hash);
  }
  return cfg;
}

const THEME_KEY = 'bell.theme';
function readThemePref(): ThemePref {
  try { const t = localStorage.getItem(THEME_KEY); return t === 'dark' || t === 'system' ? t : 'light'; } catch { return 'light'; }
}

export const host: HostConfig = detect();
/** A token a native host injected before load (`window.__BELL_HOST__.token`). */
export const injectedToken: string | null = typeof injected().token === 'string' ? injected().token! : null;

// ---------- theme ----------
const dark = window.matchMedia?.('(prefers-color-scheme: dark)');
export function applyTheme(theme: ThemePref = host.theme, accent: string | null = host.accent) {
  host.theme = theme; host.accent = accent;
  const resolved = theme === 'system' ? (dark?.matches ? 'dark' : 'light') : theme;
  const root = document.documentElement;
  root.dataset.theme = resolved;
  if (accent) root.style.setProperty('--brand', accent); else root.style.removeProperty('--brand');
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', resolved === 'dark' ? '#161920' : accent ?? '#fc8019');
  root.style.setProperty('--host-top', `${host.insets.top}px`);
  root.style.setProperty('--host-bottom', `${host.insets.bottom}px`);
  root.classList.toggle('is-embedded', host.embedded);
  root.classList.toggle('host-nav', host.hostNav);
  if (host.embedded) { try { sessionStorage.setItem(STORE, JSON.stringify(host)); } catch { /* ignore */ } }
}
dark?.addEventListener?.('change', () => host.theme === 'system' && applyTheme());

/** The user's own theme choice (standalone only; an embedded Bell follows its host). */
export function setThemePref(t: ThemePref) {
  try { localStorage.setItem(THEME_KEY, t); } catch { /* ignore */ }
  applyTheme(t, host.accent);
}

// ---------- bridge ----------
type Handler<K extends keyof HostCommands> = (payload: HostCommands[K], id?: string) => void;
const handlers = new Map<string, Set<Handler<never>>>();

export function emit<K extends keyof BellEvents>(type: K, payload: BellEvents[K]) {
  if (!host.embedded) return;
  const msg = { source: 'bell', v: PROTOCOL_VERSION, type, payload };
  const w = window as unknown as {
    ReactNativeWebView?: { postMessage: (s: string) => void };
    BellAndroid?: { postMessage: (s: string) => void };
    webkit?: { messageHandlers?: { bell?: { postMessage: (m: unknown) => void } } };
  };
  try {
    if (w.ReactNativeWebView) w.ReactNativeWebView.postMessage(JSON.stringify(msg));
    else if (w.BellAndroid) w.BellAndroid.postMessage(JSON.stringify(msg));
    else if (w.webkit?.messageHandlers?.bell) w.webkit.messageHandlers.bell.postMessage(msg);
    else if (host.hostOrigin && window.parent !== window) window.parent.postMessage(msg, host.hostOrigin);
  } catch (e) { console.warn('[bell] could not reach the host', e); }
}

export function onCommand<K extends keyof HostCommands>(type: K, fn: Handler<K>): () => void {
  if (!handlers.has(type)) handlers.set(type, new Set());
  handlers.get(type)!.add(fn as Handler<never>);
  return () => { handlers.get(type)?.delete(fn as Handler<never>); };
}

function dispatch(data: unknown) {
  const m = (typeof data === 'string' ? safeJson(data) : data) as { source?: string; type?: string; payload?: unknown; id?: string } | null;
  if (!m || m.source !== 'host' || typeof m.type !== 'string') return;
  handlers.get(m.type)?.forEach((h) => { try { (h as (p: unknown, id?: string) => void)(m.payload ?? {}, m.id); } catch (e) { console.error('[bell] host command failed', m.type, e); } });
}
const safeJson = (s: string) => { try { return JSON.parse(s); } catch { return null; } };

if (host.embedded) {
  // Web hosts: postMessage from the allow-listed parent only.
  window.addEventListener('message', (e) => {
    if (host.platform !== 'web' || !host.hostOrigin) return;
    if (e.origin !== host.hostOrigin || e.source !== window.parent) return;
    dispatch(e.data);
  });
  // Native hosts call window.BellBridge.receive({ source: 'host', type, payload }) from their WebView.
  (window as unknown as { BellBridge: unknown }).BellBridge = Object.freeze({
    version: PROTOCOL_VERSION,
    receive: (m: unknown) => { if (host.platform !== 'web') dispatch(m); },
  });
}

/** Shares text through the host's native share sheet when embedded, else the Web Share API or the clipboard. */
export async function shareText(o: { text: string; url?: string; title?: string }): Promise<'host' | 'shared' | 'copied' | 'cancelled'> {
  if (host.embedded && host.platform !== 'web') { emit('share', o); return 'host'; }
  try {
    if (navigator.share) { await navigator.share(o); return 'shared'; }
    await navigator.clipboard.writeText(o.url ? `${o.text}\n${o.url}` : o.text);
    return 'copied';
  } catch { return 'cancelled'; }
}
export const canNativeShare = () => (host.embedded && host.platform !== 'web') || typeof navigator.share === 'function';

/** Opens a Swiggy screen in the host. Returns false outside a host (the caller shows its own fallback). */
export function openInHost(t: HostTarget): boolean {
  if (!host.embedded) return false;
  emit('open-host', t);
  return true;
}

/** Asks the host for a fresh session (an expired Bell session, or an expired Swiggy token). */
export const refreshHostSession = () => { if (host.embedded) emit('auth-required', { reason: 'expired' }); };

// ---------- Swiggy Pay through the host ----------
type CheckoutStatus = HostCommands['checkout-result']['status'] | 'timeout';
const pendingCheckouts = new Map<string, (s: CheckoutStatus) => void>();
if (host.embedded) {
  onCommand('checkout-result', ({ checkoutId, status }) => {
    const done = pendingCheckouts.get(checkoutId);
    if (!done || !['success', 'failed', 'cancelled'].includes(status)) return;
    pendingCheckouts.delete(checkoutId);
    done(status);
  });
}
/**
 * Opens Swiggy's checkout in the host and waits for the person to finish (up to 15 minutes).
 * 'success' means the host says it went through; the order still turns paid only when Swiggy's
 * backend confirms it to Bell, so callers refresh the order rather than trusting this.
 */
export function requestCheckout(p: BellEvents['checkout']): Promise<CheckoutStatus> {
  return new Promise((resolve) => {
    pendingCheckouts.get(p.checkoutId)?.('cancelled');
    pendingCheckouts.set(p.checkoutId, resolve);
    emit('checkout', p);
    setTimeout(() => { if (pendingCheckouts.get(p.checkoutId) === resolve) { pendingCheckouts.delete(p.checkoutId); resolve('timeout'); } }, 15 * 60_000);
  });
}

export const haptic = (style: BellEvents['haptic']['style'] = 'light') => {
  if (host.embedded) emit('haptic', { style });
};
