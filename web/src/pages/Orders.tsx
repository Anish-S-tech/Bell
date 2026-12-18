import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, HandHelping } from 'lucide-react';
import { CardSkeletons, Empty, ErrorState, Img, PageHeader, StatusPill } from '../components/ui';
import { ScanSheet } from '../components/payment';
import { SwiggyOrdersCard } from '../components/swiggy';
import { api } from '../lib/api';
import { img, kitchenImage } from '../lib/images';
import { dateTime, rupees, time } from '../lib/format';
import { useToast } from '../state/toast';

const ACTIVE = ['pending_payment', 'open', 'locked', 'packed', 'in_transit', 'at_handover'];

export default function Orders() {
  const orders = useQuery({ queryKey: ['orders'], queryFn: api.orders, refetchInterval: 30_000 });
  const [tab, setTab] = useState<'active' | 'past'>('active');
  const [friend, setFriend] = useState(false);
  const [delegateCode, setDelegateCode] = useState('');
  const toast = useToast();
  const qc = useQueryClient();

  const list = (orders.data ?? []).filter((o) => (tab === 'active') === ACTIVE.includes(o.status));

  const collectForFriend = async (bag: string) => {
    try {
      const r = await api.collect(bag, delegateCode.trim());
      toast.ok(`Collected bag ${r.bagCode} for your friend`); setFriend(false); setDelegateCode('');
      qc.invalidateQueries({ queryKey: ['orders'] });
    } catch (e) { toast.error(e); }
  };

  return (
    <div className="page narrow">
      <PageHeader title="Your orders" right={<button className="btn btn-sm btn-ghost" onClick={() => setFriend(true)}><HandHelping size={16} /> Collect for a friend</button>} />
      <div className="seg">
        <button className={tab === 'active' ? 'on' : ''} onClick={() => setTab('active')}>Active</button>
        <button className={tab === 'past' ? 'on' : ''} onClick={() => setTab('past')}>Past orders</button>
      </div>

      {tab === 'active' && <SwiggyOrdersCard />}

      {orders.error ? <ErrorState error={orders.error} retry={() => orders.refetch()} />
        : orders.isLoading ? <CardSkeletons n={3} />
        : list.length === 0 ? <Empty image={img(tab === 'active' ? 'chai' : 'curd-rice')} title={tab === 'active' ? 'No active orders' : 'No past orders yet'} text="Your orders will show up here." action={<Link to="/" className="btn">Browse runs</Link>} />
        : list.map((o) => (
          <Link key={o.id} to={`/orders/${o.id}`} className="card order-card">
            <Img src={kitchenImage(o.kitchen)} alt="" className="order-thumb" />
            <div className="grow">
              <div className="row-between"><b>{o.kitchen}</b><StatusPill s={o.status} /></div>
              <p className="muted small">{o.run} · {o.pickupPoint}</p>
              <p className="muted small">{ACTIVE.includes(o.status) ? `Ready ${time(o.readyAt)}–${time(o.windowEndAt)}` : dateTime(o.readyAt)} · Bag <span className="mono">{o.bagCode}</span></p>
            </div>
            <div className="order-card-end"><b>{rupees(o.totalPaise)}</b><ChevronRight size={18} className="muted" /></div>
          </Link>
        ))}

      <ScanSheet open={friend} title="Collect for a friend" onClose={() => setFriend(false)} onCode={collectForFriend}
        extra={<>
          <label className="label" htmlFor="dcode">Friend's 6-digit code</label>
          <input id="dcode" className="input input-code" inputMode="numeric" maxLength={6} value={delegateCode} onChange={(e) => setDelegateCode(e.target.value.replace(/\D/g, ''))} placeholder="••••••" />
          <p className="muted small">Your friend creates this code from their order. It works once.</p>
        </>} />
    </div>
  );
}
