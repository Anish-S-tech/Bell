import { Bike, Camera, Store, Home } from 'lucide-react';
import { time } from '../lib/format';
import type { OrderTracking } from '../lib/types';

/**
 * Live map for hostel runs: kitchen, hostel desk and the Swiggy delivery partner, positioned
 * from Swiggy's job.location events. Plain SVG over OpenStreetMap tiles; no map library.
 */
const W = 360, H = 210, TILE = 256, PAD = 46;

const proj = (lat: number, lng: number, z: number) => {
  const n = TILE * 2 ** z, s = Math.sin((lat * Math.PI) / 180);
  return { x: ((lng + 180) / 360) * n, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n };
};

export function RiderMap({ t }: { t: OrderTracking }) {
  const corner = { lat: t.kitchen.lat, lng: t.desk.lng }; // the route runs along two streets
  const pts = [t.kitchen, t.desk, corner, ...(t.rider ? [t.rider] : [])];
  let z = 17;
  for (; z > 11; z--) {
    const ps = pts.map((p) => proj(p.lat, p.lng, z));
    const w = Math.max(...ps.map((p) => p.x)) - Math.min(...ps.map((p) => p.x));
    const h = Math.max(...ps.map((p) => p.y)) - Math.min(...ps.map((p) => p.y));
    if (w <= W - PAD * 2 && h <= H - PAD * 2) break;
  }
  const ps = pts.map((p) => proj(p.lat, p.lng, z));
  const cx = (Math.max(...ps.map((p) => p.x)) + Math.min(...ps.map((p) => p.x))) / 2;
  const cy = (Math.max(...ps.map((p) => p.y)) + Math.min(...ps.map((p) => p.y))) / 2;
  const ox = cx - W / 2, oy = cy - H / 2;
  const at = (p: { lat: number; lng: number }) => { const q = proj(p.lat, p.lng, z); return { x: q.x - ox, y: q.y - oy }; };

  const tiles: { x: number; y: number; href: string }[] = [];
  const max = 2 ** z;
  for (let tx = Math.floor(ox / TILE); tx <= Math.floor((ox + W) / TILE); tx++) {
    for (let ty = Math.floor(oy / TILE); ty <= Math.floor((oy + H) / TILE); ty++) {
      if (ty < 0 || ty >= max) continue;
      tiles.push({ x: tx * TILE - ox, y: ty * TILE - oy, href: `https://tile.openstreetmap.org/${z}/${((tx % max) + max) % max}/${ty}.png` });
    }
  }

  const k = at(t.kitchen), d = at(t.desk), c = at(corner);
  const rider = t.phase === 'delivered' ? d : t.phase === 'riding' && t.rider ? at(t.rider) : k;
  const showRider = t.phase !== 'preparing';
  const name = t.partner?.name ?? 'Your Swiggy partner';
  const headline = t.phase === 'preparing' ? 'Kitchen is cooking your batch'
    : t.phase === 'assigned' ? `${name} is at the kitchen`
    : t.phase === 'riding' ? `${name} is on the way${t.etaAt ? ` · arrives ~${time(t.etaAt)}` : ''}`
    : `Delivered at ${t.desk.name}`;

  return (
    <section className="card rider-map" aria-label="Live delivery map">
      <div className="rm-canvas">
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid slice" role="img" aria-label={headline}>
          <rect width={W} height={H} className="rm-bg" />
          <g className="rm-tiles">{tiles.map((tl) => <image key={tl.href} href={tl.href} x={tl.x} y={tl.y} width={TILE} height={TILE} />)}</g>
          <polyline points={`${k.x},${k.y} ${c.x},${c.y} ${d.x},${d.y}`} className="rm-route" />
          {showRider && t.phase !== 'assigned' && (
            <polyline points={done(k, c, d, rider)} className="rm-route-done" />
          )}
          <g transform={`translate(${k.x},${k.y})`}><circle r="13" className="rm-pin-k" /><foreignObject x="-8" y="-8" width="16" height="16"><Store size={16} color="#3d4152" /></foreignObject></g>
          <g transform={`translate(${d.x},${d.y})`}><circle r="14" className="rm-pin-d" /><foreignObject x="-8" y="-8" width="16" height="16"><Home size={16} color="#fff" /></foreignObject></g>
          {showRider && (
            <g className="rm-rider" style={{ transform: `translate(${rider.x}px, ${rider.y}px)` }}>
              <circle r="20" className="rm-pulse" />
              <circle r="15" className="rm-pin-r" />
              <foreignObject x="-9" y="-9" width="18" height="18"><Bike size={18} color="#fff" /></foreignObject>
            </g>
          )}
        </svg>
        <span className="rm-head">{headline}</span>
        <span className="rm-credit">© OpenStreetMap</span>
      </div>
      <div className="rm-legend">
        <span><i className="dot k" />{t.kitchen.name}</span>
        <span><i className="dot d" />{t.desk.name}</span>
      </div>
      {t.partner?.name && (
        <div className="rm-partner">
          <span className="rm-avatar" aria-hidden="true">{t.partner.name[0]}</span>
          <div>
            <b>{t.partner.name}</b>
            <small>Swiggy delivery partner · bike · {t.partner.bags} sealed {t.partner.bags === 1 ? 'bag' : 'bags'}{t.partner.dispatchRef ? ` · ${t.partner.dispatchRef}` : ''}</small>
          </div>
          {t.partner.photoUrl && <a className="rm-photo" href={t.partner.photoUrl} target="_blank" rel="noreferrer"><Camera size={15} /> Drop photo</a>}
        </div>
      )}
    </section>
  );
}

/** The part of the route already ridden: kitchen → (corner) → rider. */
function done(k: Pt, c: Pt, d: Pt, r: Pt) {
  const onFirst = Math.abs(r.y - k.y) < 1.5 && (Math.min(k.x, c.x) - 1.5 <= r.x && r.x <= Math.max(k.x, c.x) + 1.5);
  if (r === d) return `${k.x},${k.y} ${c.x},${c.y} ${d.x},${d.y}`;
  return onFirst ? `${k.x},${k.y} ${r.x},${r.y}` : `${k.x},${k.y} ${c.x},${c.y} ${r.x},${r.y}`;
}
type Pt = { x: number; y: number };
