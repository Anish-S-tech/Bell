import { NavLink, Outlet, useLocation, useNavigate, Link } from 'react-router-dom';
import { Home, Search, Clock4, ReceiptText, UserRound, ShoppingBag, MapPin, ChevronDown, Briefcase, Cpu } from 'lucide-react';
import { Logo } from './ui';
import { ErrorBoundary, OfflineBanner } from './system';
import { OPS_HOME, useAuth } from '../state/auth';
import { useCart } from '../state/cart';
import { rupees } from '../lib/format';
import { host } from '../integration/host';

const TABS = [
  { to: '/', label: 'Bell', icon: Home, end: true },
  { to: '/search', label: 'Search', icon: Search },
  { to: '/last-bite', label: 'Last-Bite', icon: Clock4 },
  { to: '/orders', label: 'Orders', icon: ReceiptText },
  { to: '/account', label: 'Account', icon: UserRound },
];
/** In a host tab, the host owns the bottom bar; Bell's sections move into a strip under its header. */
const EMBED_TABS = [
  { to: '/', label: 'Runs', end: true },
  { to: '/last-bite', label: 'Last-Bite' },
  { to: '/orders', label: 'Orders' },
  { to: '/account', label: 'Account' },
];
const CART_BAR_ON = [/^\/$/, /^\/search/, /^\/run\//, /^\/g\//];
/** Bell ops see only their dashboard and account: no ordering screens. */
const OPS_TABS = [
  { to: OPS_HOME, label: 'Ops', icon: Cpu, end: false },
  { to: '/account', label: 'Account', icon: UserRound, end: false },
];

/** In place of the pickup point: ops are not tied to a college or a desk. */
function OpsBadge() {
  return (
    <Link to={OPS_HOME} className="topbar-loc" aria-label="Bell Ops dashboard">
      <Cpu size={18} className="brand" />
      <span className="topbar-loc-text"><b>Bell Ops</b><small>All colleges</small></span>
    </Link>
  );
}

function PickupButton() {
  const { me } = useAuth();
  const nav = useNavigate();
  return (
    <button className="topbar-loc" onClick={() => nav('/location')} aria-label={`Pickup point: ${me?.pickupPoint?.name ?? 'not set'}. Change`}>
      <MapPin size={18} className="brand" />
      <span className="topbar-loc-text">
        <b>{me?.pickupPoint?.name ?? 'Set pickup point'} <ChevronDown size={14} /></b>
        <small>{me?.campus?.name ?? 'Choose your college'}</small>
      </span>
    </button>
  );
}

function CartLink({ count }: { count: number }) {
  return (
    <NavLink to="/cart" className="icon-btn embed-cart" aria-label={`Cart, ${count} item${count === 1 ? '' : 's'}`}>
      <ShoppingBag size={20} />{count > 0 && <span className="badge badge-dot">{count}</span>}
    </NavLink>
  );
}

export function AppShell() {
  const { isOps } = useAuth();
  return isOps ? <OpsShell /> : <CustomerShell />;
}

function CustomerShell() {
  const { isPartner } = useAuth();
  const cart = useCart();
  const loc = useLocation();
  const showCartBar = cart.count > 0 && CART_BAR_ON.some((r) => r.test(loc.pathname));
  const embedded = host.embedded;

  return (
    <div className="shell">
      {embedded ? (
        <header className="topbar topbar-embed">
          <div className="container topbar-inner">
            <Link to="/" className="topbar-logo" aria-label="Bell home"><Logo size={28} /></Link>
            <PickupButton />
            <div className="embed-actions">
              <NavLink to="/search" className="icon-btn" aria-label="Search"><Search size={20} /></NavLink>
              <CartLink count={cart.count} />
            </div>
          </div>
          {host.hostNav && (
            <nav className="container subnav" aria-label="Bell">
              {EMBED_TABS.map((t) => <NavLink key={t.to} to={t.to} end={t.end} className="subnav-link">{t.label}</NavLink>)}
            </nav>
          )}
        </header>
      ) : (
        <header className="topbar">
          <div className="container topbar-inner">
            <Link to="/" className="topbar-logo" aria-label="Bell home"><Logo /></Link>
            <PickupButton />
            <nav className="topnav" aria-label="Main">
              {TABS.slice(1).map((t) => (
                <NavLink key={t.to} to={t.to} className="topnav-link"><t.icon size={18} />{t.label}</NavLink>
              ))}
              {isPartner && <NavLink to="/partner" className="topnav-link"><Briefcase size={18} />Partner</NavLink>}
              <NavLink to="/cart" className="topnav-link topnav-cart">
                <ShoppingBag size={18} />Cart{cart.count > 0 && <span className="badge">{cart.count}</span>}
              </NavLink>
            </nav>
          </div>
        </header>
      )}

      <OfflineBanner />
      <main className="main">
        <ErrorBoundary key={loc.pathname}><Outlet /></ErrorBoundary>
      </main>

      {showCartBar && (
        <Link to="/cart" className="cartbar">
          <span><b>{cart.count} item{cart.count > 1 ? 's' : ''} added</b><small>{rupees(cart.foodPaise)} · {cart.cart.runName}</small></span>
          <span className="cartbar-cta">View cart <ShoppingBag size={18} /></span>
        </Link>
      )}

      {!host.hostNav && (
        <nav className="bottomnav" aria-label="Main">
          {TABS.map((t) => (
            <NavLink key={t.to} to={t.to} end={t.end} className="bottomnav-link">
              <t.icon size={22} /><span>{t.label}</span>
            </NavLink>
          ))}
        </nav>
      )}
    </div>
  );
}

/** The ops version of the shell: dashboard and account only, no cart or pickup point. */
function OpsShell() {
  const loc = useLocation();
  return (
    <div className="shell">
      <header className="topbar">
        <div className="container topbar-inner">
          <Link to={OPS_HOME} className="topbar-logo" aria-label="Bell Ops dashboard"><Logo /></Link>
          <OpsBadge />
          <nav className="topnav" aria-label="Main">
            {OPS_TABS.map((t) => <NavLink key={t.to} to={t.to} className="topnav-link"><t.icon size={18} />{t.label}</NavLink>)}
          </nav>
        </div>
      </header>
      <OfflineBanner />
      <main className="main">
        <ErrorBoundary key={loc.pathname}><Outlet /></ErrorBoundary>
      </main>
      <nav className="bottomnav" aria-label="Main">
        {OPS_TABS.map((t) => <NavLink key={t.to} to={t.to} className="bottomnav-link"><t.icon size={22} /><span>{t.label}</span></NavLink>)}
      </nav>
    </div>
  );
}
