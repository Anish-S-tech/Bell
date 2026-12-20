import { useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { applyTheme, emit, host, onCommand, PROTOCOL_VERSION } from './host';
import { useAuth } from '../state/auth';
import { useCart } from '../state/cart';

/** Paths a host may open with `navigate`. Anything else is ignored. */
const NAVIGABLE = /^\/(?:$|search|run\/|cart|orders|g\/|last-bite|location|account|about)/;
/** Commands Bell understands, and what it asks of the host (checkout, open-host). */
const CAPABILITIES = ['auth', 'navigate', 'theme', 'back', 'visibility', 'refresh', 'insets', 'checkout-result', 'emits:checkout', 'emits:open-host'];

/** History depth inside Bell (React Router stores it in history.state.idx). */
const canGoBack = () => ((window.history.state as { idx?: number } | null)?.idx ?? 0) > 0;

/**
 * Connects Bell's state to the host app: announces readiness, route and cart changes,
 * and carries out the host's commands. Renders nothing; does nothing when not embedded.
 */
export function HostBridge() {
  const loc = useLocation();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { token, adoptToken } = useAuth();
  const cart = useCart();
  const announced = useRef(false);

  // Commands from the host.
  useEffect(() => {
    if (!host.embedded) return;
    const off = [
      onCommand('auth', ({ token: t }) => {
        if (t === null) { adoptToken(null); return; }
        if (typeof t === 'string' && t.length > 20 && t.length < 4096) adoptToken(t);
      }),
      onCommand('navigate', ({ path }) => {
        if (typeof path === 'string' && NAVIGABLE.test(path) && !path.includes('//')) nav(path);
      }),
      onCommand('theme', ({ theme, accent }) => {
        applyTheme(theme === 'light' || theme === 'dark' || theme === 'system' ? theme : host.theme,
          accent === null ? null : typeof accent === 'string' && /^#[0-9a-f]{6}$/i.test(accent) ? accent : host.accent);
      }),
      onCommand('back', (_, id) => {
        // Close an open sheet first, like a phone's back button would.
        const sheet = document.querySelector('.sheet-backdrop');
        if (sheet) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); emit('back-result', { id, handled: true }); return; }
        if (canGoBack()) { nav(-1); emit('back-result', { id, handled: true }); return; }
        emit('back-result', { id, handled: false });
      }),
      onCommand('visibility', ({ visible }) => {
        // Coming back to the tab: refresh what may have changed (runs, orders, countdowns).
        if (visible) qc.invalidateQueries({ refetchType: 'active' });
      }),
      onCommand('refresh', () => { qc.invalidateQueries({ refetchType: 'active' }); }),
      onCommand('insets', ({ top, bottom }) => {
        if (typeof top === 'number') host.insets.top = Math.max(0, top);
        if (typeof bottom === 'number') host.insets.bottom = Math.max(0, bottom);
        applyTheme();
      }),
    ];
    return () => off.forEach((f) => f());
  }, [adoptToken, nav, qc]);

  // Ready, once handlers are in place.
  useEffect(() => {
    if (!host.embedded || announced.current) return;
    announced.current = true;
    emit('ready', { version: PROTOCOL_VERSION, path: loc.pathname, authenticated: !!token, capabilities: CAPABILITIES });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Session: the person is signed in to Swiggy, so Bell never shows a login of its own. With no
  // session, or one that ran out, Bell asks the host for one (the SDK calls the host's getToken).
  const hadToken = useRef(!!token);
  useEffect(() => {
    if (!host.embedded) return;
    if (!token) emit('auth-required', { reason: hadToken.current ? 'expired' : 'no-session' });
    hadToken.current = !!token;
  }, [token]);

  useEffect(() => { emit('route', { path: loc.pathname + loc.search, canGoBack: canGoBack() }); }, [loc.pathname, loc.search]);

  useEffect(() => {
    emit('cart', { count: cart.count, totalPaise: cart.foodPaise, runName: cart.cart.runName });
  }, [cart.count, cart.foodPaise, cart.cart.runName]);

  return null;
}
