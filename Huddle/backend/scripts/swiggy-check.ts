/**
 * Is Bell ready for the Swiggy it points at (SWIGGY_MCP_URL)? Read-only: it never touches a cart,
 * an address or an order, and prints no personal data.
 *
 *   npm run swiggy:check                       sign-in endpoints and settings
 *   npm run swiggy:check -- --phone 9000010001 also, as a Bell user who connected Swiggy: compares
 *                                              Swiggy's live tool list with what Bell calls
 *
 * Run it after getting access, and again before each release: Swiggy's tools can change.
 */
import 'dotenv/config';
import { JwtService } from '@nestjs/jwt';
import { eq } from 'drizzle-orm';
import { createDb, createPool } from '../src/db/client';
import { users } from '../src/db/schema';
import { SwiggyAuth, swiggyBase, swiggyRedirectUri } from '../src/swiggy/swiggy-auth';
import { SwiggyMcp, type SwiggyServer } from '../src/swiggy/swiggy-mcp';
import { swiggyEnvironment, swiggyOrdering } from '../src/swiggy/flags';

/** Every tool Bell calls, with every argument it may send. */
const USES: Record<SwiggyServer, Record<string, string[]>> = {
  food: {
    get_addresses: ['page', 'pageSize'],
    create_address: ['fullAddress', 'addressLine', 'addressLine2', 'city', 'postalCode', 'latitude', 'longitude', 'addressCategory', 'addressTag', 'userName', 'userPhone'],
    search_restaurants: ['query', 'addressId', 'latitude', 'longitude'],
    search_menu: ['query', 'addressId', 'restaurantIdOfAddedItem', 'vegFilter'],
    get_restaurant_menu: ['restaurantId', 'addressId', 'latitude', 'longitude', 'page', 'pageSize'],
    update_food_cart: ['restaurantId', 'addressId', 'restaurantName', 'cartItems'],
    get_food_cart: ['addressId', 'restaurantName'],
    flush_food_cart: [],
    fetch_food_coupons: ['restaurantId', 'addressId'],
    apply_food_coupon: ['couponCode', 'addressId'],
    get_payment_options: ['addressId'],
    place_food_order: ['addressId', 'paymentMethod', 'intentApp', 'generateUPIQR'],
    check_payment_status: ['paasId', 'orderId', 'addressId', 'cartId', 'lat', 'lng'],
    confirm_order: ['orderId', 'addressId', 'cartId', 'lat', 'lng'],
    get_food_orders: ['addressId', 'activeOnly', 'orderCount'],
    track_food_order: ['orderId'],
    get_food_delivery_status: ['orderId'],
  },
  im: {
    search_products: ['query', 'addressId'], your_go_to_items: ['addressId'], get_cart: [], clear_cart: [],
    update_cart: ['selectedAddressId', 'items'], get_payment_options: [],
    checkout: ['addressId', 'paymentMethod', 'intentApp', 'generateUPIQR', 'confirmDuplicate'],
    check_payment_status: ['paasId', 'orderId'], confirm_order: ['orderId', 'paasId'],
    get_orders: ['activeOnly', 'count'], get_delivery_status: ['orderId', 'addressId'],
  },
  dineout: {
    search_restaurants_dineout: ['query', 'latitude', 'longitude'], get_available_slots: ['restaurantId', 'date', 'latitude', 'longitude'],
    book_table: ['restaurantId', 'slotId', 'itemId', 'reservationTime', 'guestCount', 'latitude', 'longitude'],
  },
};

let problems = 0;
const good = (m: string) => console.log(`  ok   ${m}`);
const bad = (m: string) => { problems++; console.log(`  FIX  ${m}`); };
const check = (ok: unknown, yes: string, no: string) => (ok ? good(yes) : bad(no));

async function main() {
  const base = swiggyBase();
  if (!base) throw new Error('SWIGGY_MCP_URL is not set.');
  console.log(`\n${base.origin} (${swiggyEnvironment()}), ordering ${swiggyOrdering() ? 'ON' : 'off'}`);

  console.log('\nSettings');
  const redirect = new URL(swiggyRedirectUri());
  check(redirect.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(redirect.hostname), `redirect URI ${redirect.href} (Swiggy must have allowed exactly this)`, `redirect URI ${redirect.href} must be https outside localhost: set SWIGGY_REDIRECT_URI or PUBLIC_URL`);
  if (swiggyEnvironment() !== 'stand-in') check(process.env.SWIGGY_TOKEN_KEY, 'SWIGGY_TOKEN_KEY is set', 'set SWIGGY_TOKEN_KEY (a long random string), so changing JWT_SECRET does not disconnect everyone');

  console.log('\nSign-in');
  const r = await fetch(new URL('/.well-known/oauth-authorization-server', base), { signal: AbortSignal.timeout(10_000) }).catch((e: Error) => e);
  if (r instanceof Error || !r.ok) bad(`no OAuth description at ${base.origin} (${r instanceof Error ? r.message : r.status})`);
  else {
    const m = await r.json() as Record<string, any>;
    for (const k of ['authorization_endpoint', 'token_endpoint', 'registration_endpoint']) check(m[k], `${k} ${m[k]}`, `no ${k}`);
    check(m.code_challenge_methods_supported?.includes('S256'), 'PKCE S256', 'PKCE S256 is not offered');
    check(m.grant_types_supported?.includes('refresh_token'), 'refresh tokens', 'refresh tokens are not offered: people must sign in again when the token ends');
  }

  const i = process.argv.indexOf('--phone');
  if (i < 0) { console.log('\nAdd --phone <a Bell user who connected Swiggy> to compare the tools too.'); return; }
  const pool = createPool();
  const db = createDb(pool);
  const mcp = new SwiggyMcp(new SwiggyAuth(db, new JwtService({ secret: process.env.JWT_SECRET || 'dev-only-secret' })));
  try {
    const u = await db.query.users.findFirst({ where: eq(users.phone, process.argv[i + 1] ?? '') });
    if (!u) throw new Error('No Bell user with that phone.');
    for (const server of Object.keys(USES) as SwiggyServer[]) {
      console.log(`\n/${server}`);
      const live = await mcp.tools(u.id, server).catch((e: Error) => { bad(`cannot list tools: ${e.message}`); return null; });
      if (!live) continue;
      for (const [name, args] of Object.entries(USES[server])) {
        const t = live.find((x) => x.name === name);
        if (!t) { bad(`${name} is not offered to this account`); continue; }
        const known = Object.keys(t.inputSchema.properties ?? {});
        const unknown = args.filter((a) => !known.includes(a));
        const missing = (t.inputSchema.required ?? []).filter((a) => !args.includes(a));
        if (unknown.length) bad(`${name}: Swiggy no longer takes ${unknown.join(', ')}`);
        if (missing.length) bad(`${name}: Swiggy now requires ${missing.join(', ')}`);
        if (!unknown.length && !missing.length) good(name);
      }
    }
  } finally {
    await mcp.onApplicationShutdown();
    await pool.end();
  }
}
main().then(() => { console.log(problems ? `\n${problems} to fix.` : '\nAll good.'); process.exit(problems ? 1 : 0); }, (e) => { console.error(e.message ?? e); process.exit(1); });
