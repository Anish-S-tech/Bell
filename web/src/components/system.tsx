import { Component, useEffect, useState, type ErrorInfo, type ReactNode } from 'react';
import { RefreshCw, WifiOff } from 'lucide-react';
import { emit } from '../integration/host';
import { img } from '../lib/images';

/** Last line of defence: a crash in one screen shows a recoverable page instead of a blank tab. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[bell] screen crashed', error, info.componentStack);
    emit('error', { message: error.message, fatal: false });
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="crash" role="alert">
        <div className="empty-img"><img src={img('chai')} alt="" /></div>
        <h2>Something went wrong on this screen</h2>
        <p>Your cart and orders are safe. Reload to carry on.</p>
        <div className="row-gap">
          <button className="btn btn-outline" onClick={() => { this.setState({ error: null }); history.back(); }}>Go back</button>
          <button className="btn" onClick={() => location.reload()}><RefreshCw size={18} /> Reload</button>
        </div>
      </div>
    );
  }
}

/** A slim banner while the device is offline. Queries refetch by themselves when it returns. */
export function OfflineBanner() {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true); const off = () => setOnline(false);
    window.addEventListener('online', on); window.addEventListener('offline', off);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, []);
  if (online) return null;
  return <div className="offline" role="status"><WifiOff size={16} /> You're offline. Showing what we last loaded.</div>;
}
