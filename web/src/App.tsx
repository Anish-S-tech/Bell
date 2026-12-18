import { lazy, Suspense, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation, Link } from 'react-router-dom';
import { AppShell } from './components/layout';
import { Empty, Spinner } from './components/ui';
import { OPS_HOME, useAuth } from './state/auth';
import { usePlatform } from './state/platform';
import { host } from './integration/host';
import { img } from './lib/images';
import Login from './pages/Login';
import Home from './pages/Home';

// Less-visited screens load on demand.
const Run = lazy(() => import('./pages/Run'));
const Search = lazy(() => import('./pages/Search'));
const Cart = lazy(() => import('./pages/Cart'));
const Orders = lazy(() => import('./pages/Orders'));
const OrderDetail = lazy(() => import('./pages/OrderDetail'));
const Group = lazy(() => import('./pages/Group'));
const LastBite = lazy(() => import('./pages/LastBite'));
const Location = lazy(() => import('./pages/Location'));
const Partner = lazy(() => import('./pages/Partner'));
const Account = lazy(() => import('./pages/Account'));
const TopUps = lazy(() => import('./pages/TopUps'));
const Outing = lazy(() => import('./pages/Outing'));
const CreditsPage = lazy(() => import('./pages/Account').then((m) => ({ default: m.CreditsPage })));
const NotificationsPage = lazy(() => import('./pages/Account').then((m) => ({ default: m.NotificationsPage })));
const AboutPage = lazy(() => import('./pages/Account').then((m) => ({ default: m.AboutPage })));

const Loading = () => <div className="page-loading"><Spinner /></div>;

/**
 * Signed in, and has a college and pickup point (except on screens that don't need one).
 * Bell ops never order and need no college: they only see their dashboard and account.
 */
function Guard({ children }: { children: ReactNode }) {
  const { token, me, meLoading } = useAuth();
  const platform = usePlatform();
  const loc = useLocation();
  if (!token) return <Navigate to="/login" replace state={{ from: loc.pathname }} />;
  if (meLoading || !me || platform.loading) return <Loading />;
  // Customers use Bell inside the Swiggy app. Outside it, only partner staff (and, on a
  // development server, the demo customers) get the app.
  if (!host.embedded && !platform.standaloneCustomers && !me.roles.length) return <OpenInSwiggy />;
  if (me.roles.includes('ops_admin')) {
    const opsPage = ['/partner', '/account', '/about'].some((p) => loc.pathname.startsWith(p));
    return opsPage ? <>{children}</> : <Navigate to={OPS_HOME} replace />;
  }
  const free = ['/welcome', '/location', '/partner', '/account', '/about'].some((p) => loc.pathname.startsWith(p));
  if (!free && (!me.campus || !me.pickupPoint)) return <Navigate to="/welcome" replace />;
  return <>{children}</>;
}

/** A customer who opened Bell outside the Swiggy app on a real server. */
function OpenInSwiggy() {
  const { signOut } = useAuth();
  return (
    <div className="page narrow">
      <Empty image={img('biryani')} title="Bell is in the Swiggy app"
        text="Open the Swiggy app and tap the Bell tab. Your orders, bag codes and payments are all there."
        action={<button className="btn btn-outline" onClick={signOut}>Sign out here</button>} />
    </div>
  );
}

export default function App() {
  const { token } = useAuth();
  return (
    <Suspense fallback={<Loading />}>
      <Routes>
        <Route path="/login" element={token ? <Navigate to="/" replace /> : <Login />} />
        <Route path="/welcome" element={<Guard><Location welcome /></Guard>} />
        <Route element={<Guard><AppShell /></Guard>}>
          <Route index element={<Home />} />
          <Route path="search" element={<Search />} />
          <Route path="run/:id" element={<Run />} />
          <Route path="cart" element={<Cart />} />
          <Route path="orders" element={<Orders />} />
          <Route path="orders/:id" element={<OrderDetail />} />
          <Route path="g/:code" element={<Group />} />
          <Route path="last-bite" element={<LastBite />} />
          <Route path="location" element={<Location />} />
          <Route path="account" element={<Account />} />
          <Route path="account/credits" element={<CreditsPage />} />
          <Route path="account/notifications" element={<NotificationsPage />} />
          <Route path="about" element={<AboutPage />} />
          <Route path="partner" element={<Partner />} />
          <Route path="topups" element={<TopUps />} />
          <Route path="outing" element={<Outing />} />
          <Route path="*" element={<div className="page narrow"><Empty image={img('noodles')} title="Page not found" text="That page doesn't exist." action={<Link to="/" className="btn">Go home</Link>} /></div>} />
        </Route>
      </Routes>
    </Suspense>
  );
}
