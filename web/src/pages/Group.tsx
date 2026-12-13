import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Copy, Share2, Crown, Clock, MapPin, PackageCheck } from 'lucide-react';
import { ErrorState, Img, Skeleton, useNow } from '../components/ui';
import { DishRow } from '../components/food';
import { api } from '../lib/api';
import { kitchenImage } from '../lib/images';
import { countdown, initials, time } from '../lib/format';
import { useCart } from '../state/cart';
import { useToast } from '../state/toast';
import { canNativeShare, shareText } from '../integration/host';

export default function Group() {
  const { code = '' } = useParams();
  const [params] = useSearchParams();
  const nav = useNavigate();
  const toast = useToast();
  const cart = useCart();
  const now = useNow(15_000);
  const link = useQuery({ queryKey: ['share', code], queryFn: () => api.shareLink(code), refetchInterval: 20_000 });

  if (link.error) return <div className="page narrow"><ErrorState error={link.error} retry={() => link.refetch()} /></div>;
  const g = link.data;
  if (!g) return <div className="page"><Skeleton h={220} r={0} /></div>;

  const open = g.status === 'open' && new Date(g.run.orderBy).getTime() > now;
  const need = Math.max(0, g.hostFreeAt - g.paidMembers);
  const pct = Math.min(100, Math.round((g.paidMembers / Math.max(1, g.hostFreeAt)) * 100));
  const inGroup = cart.cart.shareCode === g.code;
  const inviteText = `Join my Bell group order from ${g.kitchen}! Order by ${time(g.run.orderBy)}, collect at ${g.pickupPoint}. Code: ${g.code}`;
  const inviteUrl = `${location.origin}/g/${g.code}`;

  const invite = async () => {
    if (await shareText({ title: 'Bell group order', text: inviteText, url: inviteUrl }) === 'copied') toast.ok('Invite copied');
  };
  const join = () => {
    if (cart.count && cart.cart.runId !== g.run.id) cart.clear();
    cart.setShareCode(g.code);
    if (!cart.count) toast.ok(`You're in! Add your items from ${g.kitchen}.`);
  };

  return (
    <div className="page group-page">
      <div className="run-hero run-hero-short">
        <Img src={kitchenImage(g.kitchen)} alt="" eager />
        <div className="run-hero-shade" />
        <button className="icon-btn run-back" onClick={() => nav(-1)} aria-label="Back"><ArrowLeft size={22} /></button>
        <div className="container run-hero-copy">
          <span className="pill pill-glass">Bell Share · {g.code}</span>
          <h1>{g.youAreHost ? 'Your group order' : `${g.host.split(' ')[0]}'s group order`}</h1>
          <p>{g.kitchen} · {g.run.name}</p>
        </div>
      </div>

      <div className="container narrow-inner">
        {params.get('new') === '1' && g.youAreHost && (
          <div className="notice notice-ok">Group created. Share the link, then add your own items below.</div>
        )}
        <section className="card group-card">
          <div className="group-meta">
            <span><Clock size={15} /> {open ? <>Order by {time(g.run.orderBy)} · <b>{countdown(g.run.orderBy, now)}</b> left</> : 'Closed for orders'}</span>
            <span><MapPin size={15} /> {g.pickupPoint} · ready {time(g.run.readyAt)}</span>
          </div>
          <div className="avatars">
            <div className="avatar avatar-host" title={`${g.host} (host)`}><Crown size={12} />{initials(g.host)}</div>
            {g.members.filter((m) => m.name !== g.host).map((m, i) => <div key={i} className={`avatar ${m.paid ? 'avatar-paid' : ''}`} title={`${m.name}${m.paid ? ' · paid' : ''}`}>{initials(m.name)}</div>)}
            <span className="muted small">{g.members.length} {g.members.length === 1 ? 'member' : 'members'}</span>
          </div>
          <div className="progress"><span style={{ width: `${pct}%` }} /></div>
          <p className="small">{g.hostRidesFree ? <b className="ok">The host's fee is free!</b> : <>{need} more paid {need === 1 ? 'friend' : 'friends'} and the host's fee is free ({g.paidMembers}/{g.hostFreeAt})</>}</p>
          <p className="muted small">Everyone pays for their own items. Nobody sees what others spent. Share the code only with friends: anyone with it can join this group.</p>
          <div className="row-gap">
            <button className="btn btn-outline grow" onClick={invite}>{canNativeShare() ? <Share2 size={18} /> : <Copy size={18} />} Invite friends</button>
            {open && !inGroup && <button className="btn grow" onClick={join}>Join and order</button>}
          </div>
        </section>

        {open && inGroup && (
          <section className="menu-section">
            <div className="menu-section-head"><Img src={kitchenImage(g.kitchen)} alt="" /><div><h2>{g.kitchen}</h2><p>Add your items; you'll pay for your own share.</p></div></div>
            {g.menu.map((d) => <DishRow key={d.id} dish={d} run={{ id: g.run.id, name: g.run.name }} shareCode={g.code} />)}
          </section>
        )}

        <section className="card">
          <h3><PackageCheck size={18} /> Collecting</h3>
          <p className="muted small">The whole group's food arrives together at {g.pickupPoint} around {time(g.run.readyAt)}. Each person collects their own bag from their order page.</p>
          <p className="muted small">Collecting for a friend? Ask them to open their order, tap <b>Friend collects</b> and send you the one-time code.</p>
        </section>
      </div>
    </div>
  );
}
