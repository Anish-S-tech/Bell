import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Clock4, MapPin, Leaf } from 'lucide-react';
import { CardSkeletons, Empty, ErrorState, Img, PageHeader } from '../components/ui';
import { PaymentSheet } from '../components/payment';
import { api } from '../lib/api';
import { dishImage, img } from '../lib/images';
import { dateTime, rupees } from '../lib/format';
import { useAuth, useCampus } from '../state/auth';
import { useToast } from '../state/toast';
import type { GatewayPayment } from '../lib/types';

export default function LastBite() {
  const { me } = useAuth();
  const campus = useCampus();
  const toast = useToast();
  const qc = useQueryClient();
  const [pointId, setPointId] = useState<string>();
  const [buying, setBuying] = useState<{ payment: GatewayPayment; pricePaise: number; label: string } | null>(null);
  const pid = pointId ?? me?.pickupPoint?.id;
  const point = campus.data?.pickupPoints.find((p) => p.id === pid);
  const shelf = useQuery({ queryKey: ['lastbite', pid], queryFn: () => api.lastBite(pid!), enabled: !!pid, refetchInterval: 30_000 });

  const buy = async (id: string, label: string) => {
    try { const r = await api.buyLastBite(id); setBuying({ ...r, label }); } catch (e) { toast.error(e); }
  };

  return (
    <div className="page narrow">
      <div className="lastbite-hero">
        <Img src={img('gulab-jamun')} alt="" eager />
        <div className="lastbite-hero-copy">
          <PageHeader title="Last-Bite" sub="Good food, half price, nothing wasted" />
          <p><Leaf size={16} /> Bags not collected within 30 minutes of the ready time go on sale here.</p>
        </div>
      </div>

      <div className="chips-row">
        {campus.data?.pickupPoints.map((p) => (
          <button key={p.id} className={`chip chip-btn ${p.id === pid ? 'on' : ''}`} onClick={() => setPointId(p.id)}><MapPin size={13} /> {p.name}</button>
        ))}
      </div>

      {shelf.error ? <ErrorState error={shelf.error} retry={() => shelf.refetch()} />
        : shelf.isLoading ? <CardSkeletons n={2} />
        : !shelf.data?.length ? <Empty image={img('chai')} title="The shelf is empty right now" text={`Nothing unclaimed at ${point?.name ?? 'this pickup point'}. Check back about 30 minutes after a run arrives.`} />
        : <div className="grid-deals">{shelf.data.map((l) => {
          const label = l.items.join(', ');
          const first = l.items[0]?.replace(/^\d+ × /, '') ?? '';
          return (
            <article key={l.id} className="card deal">
              <div className="deal-img"><Img src={dishImage(first)} alt="" /><span className="deal-badge">50% OFF</span></div>
              <div className="deal-body">
                <h3>{label}</h3>
                <p className="muted small"><Clock4 size={13} /> Listed {dateTime(l.listedAt)}</p>
                <div className="row-between"><b className="deal-price">{rupees(l.pricePaise)}</b><button className="btn btn-sm" onClick={() => buy(l.id, label)}>Buy</button></div>
              </div>
            </article>
          );
        })}</div>}

      <PaymentSheet payment={buying?.payment ?? null} amountPaise={buying?.pricePaise ?? 0} label={`Last-Bite · ${buying?.label ?? ''}`}
        onPaid={() => { setBuying(null); toast.ok(`It's yours! Collect it at ${point?.name ?? 'the pickup point'}.`); qc.invalidateQueries({ queryKey: ['lastbite'] }); }}
        onClose={() => setBuying(null)} />
    </div>
  );
}
