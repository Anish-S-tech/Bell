/**
 * Better test data (Swiggy use 15, backend/README.md): pulls a few restaurants and their dishes from Swiggy's staging
 * server (or the local stand-in) into seed/swiggy-sample.json, so seeded menus can use realistic
 * dish names and prices. Staging holds test data; production is refused, because Swiggy forbids
 * bulk copying of its real menus.
 *
 *   npm run swiggy:sample -- --phone 9000010001 [--queries "biryani,dosa,rolls"] [--lat 12.99 --lng 80.22]
 *
 * The Bell user (by phone) must have connected Swiggy in Bell first (Account > Swiggy).
 */
import 'dotenv/config';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JwtService } from '@nestjs/jwt';
import { eq } from 'drizzle-orm';
import { createDb, createPool } from '../src/db/client';
import { users } from '../src/db/schema';
import { SwiggyAuth } from '../src/swiggy/swiggy-auth';
import { SwiggyMcp } from '../src/swiggy/swiggy-mcp';
import { swiggyEnvironment } from '../src/swiggy/flags';

const arg = (name: string, def?: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : def; };

async function main() {
  const env = swiggyEnvironment();
  if (env === 'off') throw new Error('Set SWIGGY_MCP_URL (the stand-in or Swiggy staging) first.');
  if (env === 'production') throw new Error('Refusing: this is Swiggy production. Swiggy forbids bulk copying of real menus; use staging test data.');
  const phone = arg('phone');
  if (!phone) throw new Error('Give --phone of a Bell user who connected Swiggy.');
  const queries = (arg('queries', 'biryani,dosa,rolls,bowl,shake') as string).split(',').map((s) => s.trim()).filter(Boolean);
  const lat = Number(arg('lat', '12.9902')); const lng = Number(arg('lng', '80.2180'));

  const pool = createPool();
  const db = createDb(pool);
  const mcp = new SwiggyMcp(new SwiggyAuth(db, new JwtService({ secret: process.env.JWT_SECRET || 'dev-only-secret' })));
  try {
    const u = await db.query.users.findFirst({ where: eq(users.phone, phone) });
    if (!u) throw new Error(`No Bell user with phone ${phone}.`);
    const seen = new Map<string, { name: string; cuisines: string[]; dishes: { name: string; price: number; veg: boolean; category: string }[] }>();
    for (const query of queries) {
      const d = await mcp.call<any>(u.id, 'food', 'search_restaurants', { query, latitude: lat, longitude: lng });
      for (const r of ((d.restaurants ?? []) as any[]).filter((x) => (x.availabilityStatus ?? 'OPEN') === 'OPEN').slice(0, 3)) {
        if (seen.has(String(r.id))) continue;
        const m = await mcp.call<any>(u.id, 'food', 'get_restaurant_menu', { restaurantId: String(r.id), latitude: lat, longitude: lng, page: 1, pageSize: 8 });
        const dishes = ((m.categories ?? []) as any[]).flatMap((c) => ((c.items ?? []) as any[]).map((i) => ({ name: String(i.name), price: Number(i.price), veg: !!i.isVeg, category: String(c.title ?? '') }))).slice(0, 12);
        seen.set(String(r.id), { name: String(r.name), cuisines: r.cuisines ?? [], dishes });
      }
    }
    const out = { source: env, pulledAt: new Date().toISOString(), note: 'Test data from Swiggy staging or the local stand-in. Never real Swiggy menus.', restaurants: [...seen].map(([id, r]) => ({ swiggyId: id, ...r })) };
    const file = join(__dirname, '..', 'seed', 'swiggy-sample.json');
    writeFileSync(file, JSON.stringify(out, null, 2));
    console.log(`Wrote ${out.restaurants.length} restaurants, ${out.restaurants.reduce((a, r) => a + r.dishes.length, 0)} dishes to ${file}`);
  } finally {
    await mcp.onApplicationShutdown();
    await pool.end();
  }
}
main().catch((e) => { console.error(e.message ?? e); process.exit(1); });
