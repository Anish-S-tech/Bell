/** The live map: kitchen, desk and the Swiggy partner, drawn without a map library. */
import { I } from './core';

const SHOP = '<path d="M-6-1h12v7h-12zM-7-2l2-5h10l2 5z"/>', HOME = '<path d="M0-7l7 6h-2v6h-10v-6h-2z"/>', DOT = '<circle r="5"/>';

export interface Pt { name: string; lat: number; lng: number }

// Map: kitchen, desk and the Swiggy partner over OpenStreetMap tiles (Web Mercator), along an L of two streets.
const MW = 390, TILE = 256, PAD = 56;
const proj = (lat: number, lng: number, z: number) => { const n = TILE * 2 ** z, s = Math.sin((lat * Math.PI) / 180); return { x: ((lng + 180) / 360) * n, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n }; };
/** `from` is where the trip starts: the kitchen, or (for the partner riding to it) where they are now. */
export function buildMap(t: { kitchen: Pt; desk: Pt }, o: { height?: number; to?: 'shop' | 'home'; from?: 'shop' | 'dot' } = {}) {
  const MH = o.height ?? 340;
  const a = t.kitchen, c = t.desk, b = { lat: a.lat, lng: c.lng };
  const l1 = Math.abs(b.lng - a.lng), l2 = Math.abs(c.lat - b.lat), total = l1 + l2 || 1;
  const pts = [a, b, c];
  let z = 17;
  for (; z > 11; z--) {
    const ps = pts.map((p) => proj(p.lat, p.lng, z));
    if (Math.max(...ps.map((p) => p.x)) - Math.min(...ps.map((p) => p.x)) <= MW - PAD * 2 && Math.max(...ps.map((p) => p.y)) - Math.min(...ps.map((p) => p.y)) <= MH - PAD * 2 - 60) break;
  }
  const ps = pts.map((p) => proj(p.lat, p.lng, z));
  const ox = (Math.max(...ps.map((p) => p.x)) + Math.min(...ps.map((p) => p.x))) / 2 - MW / 2;
  const oy = (Math.max(...ps.map((p) => p.y)) + Math.min(...ps.map((p) => p.y))) / 2 - MH / 2 - 22;
  const at = (p: { lat: number; lng: number }) => { const q = proj(p.lat, p.lng, z); return { x: q.x - ox, y: q.y - oy }; };
  let tiles = '';
  const max = 2 ** z;
  for (let tx = Math.floor(ox / TILE); tx <= Math.floor((ox + MW) / TILE); tx++)
    for (let ty = Math.floor(oy / TILE); ty <= Math.floor((oy + MH) / TILE); ty++)
      if (ty >= 0 && ty < max) tiles += `<image href="https://tile.openstreetmap.org/${z}/${((tx % max) + max) % max}/${ty}.png" x="${tx * TILE - ox}" y="${ty * TILE - oy}" width="${TILE}" height="${TILE}"/>`;
  const A = at(a), B = at(b), C = at(c);
  const posAt = (f: number) => {
    const d = Math.max(0, Math.min(1, f)) * total;
    if (d <= l1 && l1 > 0) { const u = d / l1; return { x: A.x + (B.x - A.x) * u, y: A.y + (B.y - A.y) * u, leg: 1 }; }
    const u = l2 > 0 ? (d - l1) / l2 : 1; return { x: B.x + (C.x - B.x) * u, y: B.y + (C.y - B.y) * u, leg: 2 };
  };
  const svg = `<svg class="map" viewBox="0 0 ${MW} ${MH}" preserveAspectRatio="xMidYMid slice" role="img" aria-label="Live delivery map">
    <rect width="${MW}" height="${MH}" fill="#eef0ea"/><g class="tiles">${tiles}</g>
    <polyline points="${A.x},${A.y} ${B.x},${B.y} ${C.x},${C.y}" class="route"/>
    <polyline id="ridden" points="" class="route-done"/>
    <g transform="translate(${A.x},${A.y})"><circle r="14" class="pin-k"/><g fill="#3d4152">${o.from === 'dot' ? DOT : SHOP}</g></g>
    <g transform="translate(${C.x},${C.y})"><circle r="15" class="pin-d"/><g fill="#fff">${o.to === 'shop' ? SHOP : HOME}</g></g>
    <g id="rider" style="display:none"><circle r="22" class="pulse"/><circle r="16" class="pin-r"/><g transform="translate(-9,-9) scale(.75)" fill="#fff">${I.bike.replace(/<\/?svg[^>]*>/g, '')}</g></g>
    <text x="${MW - 6}" y="${MH - 30}" text-anchor="end" class="credit">© OpenStreetMap</text>
  </svg>`;
  let lastF = -1, lastShow = false;
  const metres = { leg1: l1 * 108_000, leg2: l2 * 111_000 };
  // East then north is a left turn, east then south a right one; west is the mirror.
  const turn = (b.lng > a.lng) === (c.lat > b.lat) ? 'left' : 'right';
  return {
    svg, metres: metres.leg1 + metres.leg2,
    /** What the partner sees at the top: how far to the next thing, and what it is. */
    next(f: number) { const d = Math.max(0, Math.min(1, f)) * total; return d < l1 ? { in: (l1 - d) * 108_000, do: turn as 'left' | 'right' | 'arrive' } : { in: (total - d) * 111_000, do: 'arrive' as const }; },
    frac: (r: { lat: number; lng: number }) => Math.max(0, Math.min(1, Math.abs(r.lat - a.lat) < 1e-6 ? Math.abs(r.lng - a.lng) / total : (l1 + Math.abs(r.lat - b.lat)) / total)),
    place(f: number, show: boolean) {
      if (Math.abs(f - lastF) < 0.0004 && show === lastShow) return;
      lastF = f; lastShow = show;
      const g = document.getElementById('rider'), line = document.getElementById('ridden');
      if (!g || !line) return;
      g.style.display = show ? '' : 'none';
      const p = posAt(f);
      g.setAttribute('transform', `translate(${p.x.toFixed(1)},${p.y.toFixed(1)})`);
      line.setAttribute('points', show && f > 0.005 ? (p.leg === 1 ? `${A.x},${A.y} ${p.x},${p.y}` : `${A.x},${A.y} ${B.x},${B.y} ${p.x},${p.y}`) : '');
    },
  };
}

