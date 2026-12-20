/**
 * Pictures for packaged things. Dishes use the bundled photos; packets and cans are drawn here, plain
 * and without anybody's logo, on the pale tile a grocery list uses.
 */
import { dishImage } from '../lib/images';

type Shape = 'can' | 'carton' | 'cup' | 'bar' | 'bag' | 'sweet';
const PACKS: [RegExp, Shape, string, string, string][] = [ // match, shape, body, band, two-letter label
  [/energy drink/i, 'can', '#1f9d6b', '#e4f6ee', 'ENERGY'],
  [/iced coffee/i, 'can', '#7a4a2b', '#f1ddc6', 'COFFEE'],
  [/^cola|cola 500/i, 'can', '#7d1a1a', '#e9d3d3', 'COLA'],
  [/buttermilk/i, 'carton', '#4e9a63', '#e6f5ea', 'MASALA'],
  [/toned milk/i, 'carton', '#5aa7d6', '#eaf6fd', 'MILK'],
  [/noodle cup/i, 'cup', '#c8322b', '#ffe3b8', 'SPICY'],
  [/brownie/i, 'bar', '#4a2a1c', '#e8c9a8', 'BROWNIE'],
  [/chocolate/i, 'bar', '#3c2016', '#d7b08a', 'DARK'],
  [/instant noodles/i, 'bag', '#e0a526', '#fff2cf', 'NOODLES'],
  [/potato chips/i, 'bag', '#e3b53a', '#fff6d8', 'CHIPS'],
  [/mysore pak/i, 'sweet', '#e0a02f', '#c9871f', ''], // no photo of it is bundled
  [/bread/i, 'bag', '#c98d52', '#fbeeda', 'BREAD'],
];
const BODY: Record<Shape, (c: string, b: string) => string> = {
  can: (c, b) => `<path d="M39 22h42l5 8v68l-5 8H39l-5-8V30z" fill="${c}"/><path d="M39 22h42l2 4H37z" fill="#9aa1ab"/><path d="M37 102h46l-2 4H39z" fill="#9aa1ab"/><path d="M34 52h52v30H34z" fill="${b}"/><path d="M41 30v68" stroke="#fff" stroke-opacity=".55" stroke-width="5" stroke-linecap="round"/>`,
  carton: (c, b) => `<path d="M38 36 46 22h28l8 14v70H38z" fill="${c}"/><path d="M38 36h44" stroke="#fff" stroke-opacity=".5" stroke-width="2"/><path d="M38 52h44v28H38z" fill="${b}"/><path d="M66 22V10h8" stroke="#c9ced6" stroke-width="4" fill="none"/>`,
  cup: (c, b) => `<path d="M28 36h64l-8 70H36z" fill="${c}"/><path d="M24 28h72v9H24z" rx="3" fill="#f4f4f6"/><path d="M31 54h58l-3 28H34z" fill="${b}"/>`,
  bar: (c, b) => `<path d="M16 42l5 4-5 4 5 4-5 4 5 4-5 4 5 4-5 4 5 4h78l5-4-5-4 5-4-5-4 5-4-5-4 5-4-5-4 5-4H16z" fill="${c}"/><path d="M34 48h52v24H34z" fill="${b}"/>`,
  sweet: (c, b) => [[26, 62], [62, 62], [44, 30]].map(([x, y]) => `<path d="M${x} ${y}l8-8h30l-8 8z" fill="#f3c565"/><path d="M${x + 30} ${y}l8-8v28l-8 10z" fill="${b}"/><path d="M${x} ${y}h30v30H${x}z" fill="${c}"/><g fill="${b}"><circle cx="${x + 8}" cy="${y + 9}" r="1.8"/><circle cx="${x + 20}" cy="${y + 13}" r="2.2"/><circle cx="${x + 11}" cy="${y + 22}" r="1.6"/></g>`).join(''),
  bag: (c, b) => `<path d="M32 18l4 3 4-3 4 3 4-3 4 3 4-3 4 3 4-3 4 3 4-3 4 3 4-3 4 3v84l-4 3-4-3-4 3-4-3-4 3-4-3-4 3-4-3-4 3-4-3-4 3-4-3-4 3-4-3z" fill="${c}"/><path d="M36 48h48v28H36z" fill="${b}"/>`,
};
const TEXT_Y: Record<Shape, number> = { sweet: 0, can: 71, carton: 70, cup: 72, bar: 64, bag: 66 };
function packshot(name: string) {
  const p = PACKS.find(([re]) => re.test(name)); if (!p) return null;
  const [, shape, body, band, label] = p, size = Math.min(13, 62 / label.length);
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><rect width="120" height="120" fill="#f3f4f7"/><ellipse cx="60" cy="108" rx="34" ry="5" fill="#000" opacity=".1"/>${BODY[shape](body, band)}<text x="60" y="${TEXT_Y[shape]}" font-family="Arial,sans-serif" font-weight="900" font-size="${size}" text-anchor="middle" fill="${body}">${label}</text></svg>`)}`;
}
/** The picture for anything on a menu. */
export const pic = (name: string, category?: string) => packshot(name) ?? dishImage(name, category);
