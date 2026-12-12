/**
 * Downloads freely licensed food photos from Wikimedia Commons into public/img/food and
 * writes their credits to src/data/image-credits.json. Re-run with `npm run images`.
 *
 * Each image is the lead photo of a Wikipedia article. Candidates are tried in order;
 * non-free (fair use) files and non-photos are skipped.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(root, 'public', 'img', 'food');
const CREDITS = join(root, 'src', 'data', 'image-credits.json');
const UA = 'BellPrototype/1.0 (local development build)';
const WIDTH = 800;

/** slug -> Wikipedia article titles to try, best first. */
const IMAGES = {
  'masala-dosa': ['Masala dosa'], 'dosa': ['Dosa', 'Dosa (food)'], 'medu-vada': ['Medu vada'], 'bonda': ['Bonda', 'Aloo bonda'],
  'kothu-parotta': ['Kottu', 'Kothu parotta'], 'parotta': ['Parotta', 'Kerala parotta'], 'chicken-65': ['Chicken 65'],
  'biryani': ['Biryani'], 'mutton-biryani': ['Hyderabadi biryani', 'Ambur biryani'], 'veg-biryani': ['Tahari', 'Pulao'],
  'curd-rice': ['Curd rice'], 'egg-bhurji': ['Egg bhurji', 'Anda bhurji', 'Scrambled eggs'], 'paneer': ['Paneer makhani', 'Shahi paneer', 'Paneer tikka masala'],
  'rajma': ['Rajma'], 'kathi-roll': ['Kati roll', 'Kathi roll'], 'wrap': ['Wrap (food)', 'Shawarma'], 'samosa': ['Samosa'],
  'puff': ['Curry puff', 'Puff pastry'], 'sandwich': ['Bombay sandwich', 'Vegetable sandwich', 'Sandwich'], 'chaat': ['Chaat', 'Bhelpuri'],
  'filter-coffee': ['Indian filter coffee'], 'chai': ['Masala chai'], 'sukku-coffee': ['Chukku kaapi', 'Ginger tea'],
  'cold-coffee': ['Iced coffee'], 'lassi': ['Lassi'], 'rose-milk': ['Rose milk', 'Falooda'], 'lemon-juice': ['Nimbu pani', 'Lemonade'],
  'fruit-bowl': ['Fruit salad'], 'kulfi': ['Kulfi'], 'gulab-jamun': ['Gulab jamun'],
  'chocolate': ['Chocolate bar'], 'cola': ['Cola'], 'chips': ['Potato chip'], 'noodles': ['Instant noodles'],
  'thali': ['Thali', 'South Indian cuisine'], 'idli': ['Idli'], 'juice': ['Juice']
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** GET with retries on 429/5xx, honouring Retry-After. */
async function get(url) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const res = await fetch(url, { headers: { 'User-Agent': UA } });
    if (res.ok) return res;
    if (res.status !== 429 && res.status < 500) throw new Error(`${res.status} ${url}`);
    const wait = Number(res.headers.get('retry-after')) * 1000 || 2000 * 2 ** attempt;
    console.warn(`  ${res.status}, waiting ${Math.round(wait / 1000)}s`);
    await sleep(wait);
  }
  throw new Error(`gave up on ${url}`);
}
async function api(params) {
  const url = 'https://en.wikipedia.org/w/api.php?' + new URLSearchParams({ format: 'json', formatversion: '2', ...params });
  return (await get(url)).json();
}
const strip = (html) => String(html ?? '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

await mkdir(OUT, { recursive: true });
await mkdir(dirname(CREDITS), { recursive: true });
let credits = {};
try { credits = JSON.parse(await readFile(CREDITS, 'utf8')); } catch {}

// 1. Lead image of every candidate article, in batches of 50 titles.
const titles = [...new Set(Object.values(IMAGES).flat())];
const fileOf = new Map(); // requested title -> { file, article }
for (let i = 0; i < titles.length; i += 50) {
  const r = await api({ action: 'query', redirects: '1', prop: 'pageimages', piprop: 'name', titles: titles.slice(i, i + 50).join('|') });
  const alias = new Map(titles.slice(i, i + 50).map((t) => [t, t]));
  for (const n of r.query?.normalized ?? []) alias.set(n.from, n.to);
  const redirect = new Map((r.query?.redirects ?? []).map((x) => [x.from, x.to]));
  const page = new Map((r.query?.pages ?? []).map((p) => [p.title, p]));
  for (const t of titles.slice(i, i + 50)) {
    let k = alias.get(t) ?? t; k = redirect.get(k) ?? k;
    const p = page.get(k);
    if (p && !p.missing && p.pageimage && /\.(jpe?g|png|webp)$/i.test(p.pageimage)) fileOf.set(t, { file: p.pageimage, article: p.title });
  }
  await sleep(1000);
}

// 2. License and an 800px URL for each file, in batches of 50.
const files = [...new Set([...fileOf.values()].map((v) => v.file))];
const infoOf = new Map();
for (let i = 0; i < files.length; i += 50) {
  const r = await api({ action: 'query', prop: 'imageinfo', iiprop: 'url|extmetadata', iiurlwidth: String(WIDTH), titles: files.slice(i, i + 50).map((f) => 'File:' + f).join('|') });
  for (const p of r.query?.pages ?? []) {
    const ii = p.imageinfo?.[0]; if (!ii) continue;
    const meta = ii.extmetadata ?? {};
    const license = strip(meta.LicenseShortName?.value);
    if (!license || /fair use|non-free/i.test(license) || meta.NonFree?.value === 'true') continue;
    infoOf.set(p.title.replace(/^File:/, '').replace(/ /g, '_'), {
      src: ii.thumburl ?? ii.url, page: ii.descriptionurl, author: strip(meta.Artist?.value) || 'Unknown', license, licenseUrl: meta.LicenseUrl?.value ?? null,
    });
  }
  await sleep(1000);
}
const info = (file) => infoOf.get(file.replace(/ /g, '_'));

// 3. Pick the first free candidate per slug and download it.
for (const [slug, cands] of Object.entries(IMAGES)) {
  const dest = join(OUT, `${slug}.jpg`);
  if (credits[slug] && existsSync(dest)) continue;
  const pick = cands.map((t) => fileOf.get(t)).find((v) => v && info(v.file));
  if (!pick) { console.warn(`- ${slug}: no free image`); continue; }
  const inf = info(pick.file);
  try {
    const res = await get(inf.src);
    await writeFile(dest, Buffer.from(await res.arrayBuffer()));
  } catch (e) { console.warn(`- ${slug}: ${e.message}`); continue; }
  credits[slug] = { article: pick.article, file: pick.file, page: inf.page, author: inf.author, license: inf.license, licenseUrl: inf.licenseUrl };
  console.log(`+ ${slug}  ${pick.file}  (${inf.license})`);
  await writeFile(CREDITS, JSON.stringify(credits, null, 2) + '\n');
  await sleep(1200);
}
await writeFile(CREDITS, JSON.stringify(credits, null, 2) + '\n');
console.log(`\n${Object.keys(credits).length} of ${Object.keys(IMAGES).length} images ready`);
