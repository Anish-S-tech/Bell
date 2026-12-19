/**
 * A local stand-in for Swiggy's MCP servers (Food, Instamart, Dineout), for development and
 * tests only.
 *
 * Swiggy's production MCP is invite-only for third-party apps and its staging host is given to
 * approved builders, so this lets Bell's Swiggy features be built, demoed and tested now. It
 * follows Swiggy's documented contract (mcp.swiggy.com/builders): OAuth 2.1 + PKCE with dynamic
 * registration, JSON token requests, rotating refresh tokens, Streamable HTTP at /food, /im and
 * /dineout, the same tool names, and results in structuredContent as { success, data }.
 * Where Swiggy's docs do not name a parameter or field, the names here are Bell's best reading
 * and are kept in one place on Bell's side (src/swiggy/*.ts).
 *
 * Orders and bookings are pretend: no money moves, nothing reaches a restaurant. UPI orders wait
 * for a test "Pay" page (/pay/:orderId), as Swiggy's PENDING_PAYMENT flow does.
 * The data is invented and labelled as such. It is not Swiggy and must never be deployed.
 *
 *   npm run swiggy:stand-in            (http://localhost:3901; then SWIGGY_MCP_URL=http://localhost:3901)
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express, { type Request, type Response } from 'express';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { platformSecret, SIGNATURE_HEADER, signedHeaders, TIMESTAMP_HEADER, verifySigned } from '../integration/platform';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const sha = (s: string) => createHash('sha256').update(s).digest('base64url');

interface Dish { id: string; name: string; price: number; isVeg: boolean; inStock: boolean; isBestseller?: boolean; hasVariants?: boolean; category: string }
interface Restaurant { id: string; name: string; cuisines: string[]; avgRating: number; totalRatings: string; costForTwo: string; areaName: string; distanceKm: number; deliveryTimeMinutes: number; veg: boolean; offer: string | null; open: boolean; dishes: Dish[] }

const d = (id: string, name: string, price: number, isVeg: boolean, category: string, extra: Partial<Dish> = {}): Dish => ({ id, name, price, isVeg, inStock: true, category, ...extra });

const RESTAURANTS: Restaurant[] = [
  { id: 'si-101', name: 'Stand-in Biryani Point', cuisines: ['Biryani', 'North Indian'], avgRating: 4.3, totalRatings: '1K+', costForTwo: '₹350 for two', areaName: 'Test Nagar', distanceKm: 2.1, deliveryTimeMinutes: 34, veg: false, offer: '20% off up to ₹50', open: true, dishes: [
    d('si-101-1', 'Chicken Dum Biryani', 249, false, 'Biryani', { isBestseller: true }),
    d('si-101-2', 'Veg Biryani', 189, true, 'Biryani'),
    d('si-101-3', 'Paneer Biryani (choose size)', 219, true, 'Biryani', { hasVariants: true }),
    d('si-101-4', 'Raita', 39, true, 'Sides'),
  ] },
  { id: 'si-102', name: 'Stand-in Dosa Corner', cuisines: ['South Indian'], avgRating: 4.5, totalRatings: '500+', costForTwo: '₹200 for two', areaName: 'Sample Street', distanceKm: 1.2, deliveryTimeMinutes: 22, veg: true, offer: null, open: true, dishes: [
    d('si-102-1', 'Masala Dosa', 89, true, 'Dosa', { isBestseller: true }),
    d('si-102-2', 'Ghee Roast', 119, true, 'Dosa'),
    d('si-102-3', 'Filter Coffee', 35, true, 'Drinks', { inStock: false }),
  ] },
  { id: 'si-103', name: 'Stand-in Late Night Rolls', cuisines: ['Rolls', 'Fast Food'], avgRating: 4.0, totalRatings: '200+', costForTwo: '₹250 for two', areaName: 'Demo Road', distanceKm: 3.4, deliveryTimeMinutes: 41, veg: false, offer: 'Free delivery', open: true, dishes: [
    d('si-103-1', 'Paneer Tikka Roll', 129, true, 'Rolls'),
    d('si-103-2', 'Chicken Kathi Roll', 149, false, 'Rolls', { isBestseller: true }),
  ] },
  { id: 'si-104', name: 'Stand-in Closed Kitchen', cuisines: ['Biryani'], avgRating: 3.9, totalRatings: '50+', costForTwo: '₹300 for two', areaName: 'Test Nagar', distanceKm: 1.0, deliveryTimeMinutes: 25, veg: false, offer: null, open: false, dishes: [] },
  // The seeded Bell kitchens as they might appear on Swiggy (seed/data.ts links them by these ids).
  { id: 'si-201', name: 'Bowl Theory Kitchen (stand-in)', cuisines: ['Bowls', 'South Indian'], avgRating: 4.2, totalRatings: '1K+', costForTwo: '₹250 for two', areaName: 'Velachery', distanceKm: 2.6, deliveryTimeMinutes: 31, veg: false, offer: null, open: true, dishes: [
    d('si-201-1', 'Egg Bhurji Bowl', 89, false, 'Bowls'), d('si-201-2', 'Curd Rice Bowl', 79, true, 'Bowls'),
    d('si-201-3', 'Rajma Chawal Bowl', 109, true, 'Bowls'), d('si-201-4', 'Paneer Butter Masala Bowl', 129, true, 'Bowls', { isBestseller: true }),
    d('si-201-5', 'Chicken 65 Rice Bowl', 139, false, 'Bowls'), d('si-201-6', 'Masala Dosa', 85, true, 'Dosa'),
  ] },
  { id: 'si-202', name: 'Madras Wraps & Rolls (stand-in)', cuisines: ['Rolls', 'Street Food'], avgRating: 4.1, totalRatings: '500+', costForTwo: '₹200 for two', areaName: 'Velachery', distanceKm: 3.1, deliveryTimeMinutes: 35, veg: false, offer: '₹50 off above ₹249', open: true, dishes: [
    d('si-202-1', 'Kothu Parotta', 129, false, 'Mains', { isBestseller: true }), d('si-202-2', 'Chicken Wrap', 115, false, 'Wraps'),
    d('si-202-3', 'Paneer Wrap', 99, true, 'Wraps'), d('si-202-4', 'Egg Roll', 75, false, 'Rolls'),
  ] },
  { id: 'si-203', name: 'Kumaran Biryani Point (stand-in)', cuisines: ['Biryani'], avgRating: 4.4, totalRatings: '2K+', costForTwo: '₹400 for two', areaName: 'Guindy', distanceKm: 1.8, deliveryTimeMinutes: 28, veg: false, offer: null, open: true, dishes: [
    d('si-203-1', 'Chicken Biryani', 199, false, 'Biryani', { isBestseller: true }), d('si-203-2', 'Mutton Biryani', 289, false, 'Biryani'),
    d('si-203-3', 'Veg Biryani', 159, true, 'Biryani'), d('si-203-4', 'Chicken 65 (Half)', 169, false, 'Starters'),
  ] },
  { id: 'si-204', name: 'Kulfi & Shakes Corner (stand-in)', cuisines: ['Desserts', 'Beverages'], avgRating: 4.6, totalRatings: '1K+', costForTwo: '₹150 for two', areaName: 'Adyar', distanceKm: 4.0, deliveryTimeMinutes: 38, veg: true, offer: null, open: true, dishes: [
    d('si-204-1', 'Rose Milk', 45, true, 'Drinks'), d('si-204-2', 'Cold Coffee', 79, true, 'Drinks', { isBestseller: true }),
    d('si-204-3', 'Mango Lassi', 65, true, 'Drinks'), d('si-204-4', 'Kulfi', 59, true, 'Desserts'), d('si-204-5', 'Gulab Jamun (2 Pcs)', 49, true, 'Desserts'),
  ] },
];

const COUPONS: Record<string, { code: string; description: string; flat?: number; percent?: number; upTo?: number; minOrder: number }[]> = {
  '*': [{ code: 'STANDINFIRST', description: 'Flat ₹40 off on orders above ₹199 (test coupon)', flat: 40, minOrder: 199 }],
  'si-101': [{ code: 'STANDIN20', description: '20% off up to ₹50 (test coupon)', percent: 20, upTo: 50, minOrder: 149 }],
  'si-202': [{ code: 'WRAP50', description: '₹50 off above ₹249 (test coupon)', flat: 50, minOrder: 249 }],
};

interface Product { spinId: string; name: string; brand: string; pack: string; price: number; mrp: number; inStock: boolean }
const PRODUCTS: Product[] = [
  { spinId: 'im-1', name: 'Masala Instant Noodles', brand: 'Stand-in Foods', pack: '70 g', price: 14, mrp: 15, inStock: true },
  { spinId: 'im-2', name: 'Toned Milk', brand: 'Stand-in Dairy', pack: '500 ml', price: 29, mrp: 29, inStock: true },
  { spinId: 'im-3', name: 'Salted Potato Chips', brand: 'Stand-in Snacks', pack: '52 g', price: 20, mrp: 20, inStock: true },
  { spinId: 'im-4', name: 'Dark Chocolate Bar', brand: 'Stand-in Cocoa', pack: '40 g', price: 45, mrp: 50, inStock: true },
  { spinId: 'im-5', name: 'Bread (White)', brand: 'Stand-in Bakery', pack: '400 g', price: 40, mrp: 40, inStock: false },
  { spinId: 'im-6', name: 'Cola', brand: 'Stand-in Drinks', pack: '750 ml', price: 40, mrp: 40, inStock: true },
  { spinId: 'im-7', name: 'Cup Noodles', brand: 'Stand-in Foods', pack: '70 g', price: 50, mrp: 55, inStock: true },
  { spinId: 'im-8', name: 'Iced coffee', brand: 'Stand-in Dairy', pack: '200 ml', price: 62, mrp: 65, inStock: true },
  { spinId: 'im-9', name: 'Energy drink', brand: 'Stand-in Drinks', pack: '250 ml', price: 100, mrp: 105, inStock: true },
  { spinId: 'im-11', name: 'Masala buttermilk', brand: 'Stand-in Dairy', pack: '200 ml', price: 20, mrp: 20, inStock: true },
  { spinId: 'im-12', name: 'Chocolate brownie', brand: 'Stand-in Bakery', pack: '60 g', price: 48, mrp: 50, inStock: true },
  { spinId: 'im-13', name: 'Spicy noodle cup', brand: 'Stand-in Foods', pack: '80 g', price: 82, mrp: 85, inStock: true },
];

interface Table { id: string; name: string; cuisines: string[]; rating: number; costForTwo: string; area: string; distanceKm: number; freeSlots: string[]; paidSlots: string[] }
const TABLES: Table[] = [
  { id: 'do-301', name: 'Stand-in Rooftop Grill', cuisines: ['Barbecue', 'North Indian'], rating: 4.4, costForTwo: '₹1,200 for two', area: 'Velachery', distanceKm: 2.4, freeSlots: ['12:30', '13:00', '13:30', '19:30'], paidSlots: ['20:00'] },
  { id: 'do-302', name: 'Stand-in Filter Kaapi House', cuisines: ['South Indian', 'Cafe'], rating: 4.6, costForTwo: '₹500 for two', area: 'Adyar', distanceKm: 3.9, freeSlots: ['12:00', '12:30', '13:00', '17:00'], paidSlots: [] },
  { id: 'do-303', name: 'Stand-in Pizza Garage', cuisines: ['Pizza', 'Italian'], rating: 4.1, costForTwo: '₹800 for two', area: 'Guindy', distanceKm: 1.7, freeSlots: ['13:00', '14:00', '20:30'], paidSlots: ['21:00'] },
];

interface Line { name: string; quantity: number; price: number; isVeg: boolean }
interface Order { orderId: string; kind: 'food' | 'im'; restaurantId: string; restaurantName: string; items: Line[]; toPay: number; paymentMethod: string; paid: boolean; status: 'PENDING_PAYMENT' | 'CONFIRMED' | 'CANCELLED'; placedAt: number; addressId: string }
interface Cart { restaurantId: string; restaurantName: string; items: { dish: Dish; quantity: number }[]; coupon: string | null }
interface Address { id: string; addressLine: string; phoneNumber: string; addressCategory: string; addressTag: string; latitude?: number; longitude?: number }

export interface StandIn { url: string; close(): Promise<void>; calls: { user: string; server: string; tool: string; args: unknown }[] }

/** Minutes after placing when a stand-in order moves on: preparing, out for delivery, delivered. */
const STAGES = [1, 3, 6];

export async function startSwiggyStandIn(port = Number(process.env.SWIGGY_STANDIN_PORT ?? 3901), accessTtlSec = Number(process.env.SWIGGY_STANDIN_ACCESS_TTL ?? 432000)): Promise<StandIn> {
  const base = `http://localhost:${port}`;
  // Registrations survive restarts, as they do at Swiggy.
  const clientsFile = join(tmpdir(), `swiggy-stand-in-clients-${port}.json`);
  const clients = new Map<string, { redirectUris: string[] }>(existsSync(clientsFile) ? JSON.parse(readFileSync(clientsFile, 'utf8')) : []);
  const codes = new Map<string, { clientId: string; user: string; challenge: string; redirectUri: string; exp: number }>();
  const access = new Map<string, { user: string; exp: number }>();
  const refresh = new Map<string, { user: string; clientId: string }>();
  const carts = new Map<string, Cart>();
  const imCarts = new Map<string, Map<string, number>>();
  const addresses = new Map<string, Address[]>();
  const orders = new Map<string, Order[]>();
  const bookings = new Map<string, { bookingId: string; restaurantId: string; restaurantName: string; date: string; time: string; guests: number; status: string }[]>();
  const calls: StandIn['calls'] = [];

  const addressesOf = (user: string) => {
    if (!addresses.has(user)) addresses.set(user, [
      { id: 'addr-hostel', addressLine: 'Cauvery Hostel, Kaveri Institute (test address)', phoneNumber: '99xxxxxx00', addressCategory: 'Other', addressTag: 'Hostel' },
      { id: 'addr-home', addressLine: '12 Sample Street (test address)', phoneNumber: '99xxxxxx00', addressCategory: 'Home', addressTag: 'Home' },
    ]);
    return addresses.get(user)!;
  };
  /** Every stand-in account starts with four delivered orders, for "my usual". */
  const ordersOf = (user: string) => {
    if (!orders.has(user)) {
      const past = (rid: string, dishId: string, q: number, daysAgo: number): Order => {
        const r = RESTAURANTS.find((x) => x.id === rid)!; const dish = r.dishes.find((x) => x.id === dishId)!;
        return { orderId: `so-past-${randomBytes(3).toString('hex')}`, kind: 'food', restaurantId: r.id, restaurantName: r.name, items: [{ name: dish.name, quantity: q, price: dish.price, isVeg: dish.isVeg }], toPay: dish.price * q + 48, paymentMethod: 'UPI', paid: true, status: 'CONFIRMED', placedAt: Date.now() - daysAgo * 86_400_000, addressId: 'addr-hostel' };
      };
      orders.set(user, [past('si-203', 'si-203-1', 1, 2), past('si-201', 'si-201-4', 1, 5), past('si-203', 'si-203-1', 2, 9), past('si-204', 'si-204-2', 1, 12)]);
    }
    return orders.get(user)!;
  };
  const stage = (o: Order) => {
    if (o.status !== 'CONFIRMED') return { status: o.status as string, statusMessage: o.status === 'PENDING_PAYMENT' ? 'Waiting for payment' : 'Cancelled', etaMinutes: null as number | null };
    const m = (Date.now() - o.placedAt) / 60_000;
    if (m < STAGES[0]) return { status: 'CONFIRMED', statusMessage: o.kind === 'im' ? 'Order confirmed by Instamart' : 'Order confirmed by the restaurant', etaMinutes: 30 as number | null };
    if (m < STAGES[1]) return { status: 'PREPARING', statusMessage: o.kind === 'im' ? 'Your items are being packed' : 'Your food is being prepared', etaMinutes: 25 as number | null };
    if (m < STAGES[2]) return { status: 'OUT_FOR_DELIVERY', statusMessage: 'Delivery partner is on the way', etaMinutes: Math.max(1, Math.round(12 - m)) as number | null };
    return { status: 'DELIVERED', statusMessage: 'Delivered', etaMinutes: 0 as number | null };
  };

  const app = express();
  // Raw body kept for the signed platform calls (/bell/v1/*).
  app.use(express.json({ verify: (req, _res, buf) => { (req as unknown as { raw: string }).raw = buf.toString('utf8'); } }));
  app.use(express.urlencoded({ extended: false }));

  app.get('/.well-known/oauth-authorization-server', (_q, r) => r.json({
    issuer: base, authorization_endpoint: `${base}/auth/authorize`, token_endpoint: `${base}/auth/token`, registration_endpoint: `${base}/auth/register`,
    response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'], scopes_supported: ['mcp:tools', 'mcp:resources', 'mcp:prompts'],
  }));
  app.post('/auth/register', (q, r) => {
    const uris = q.body?.redirect_uris;
    if (!Array.isArray(uris) || !uris.length) return r.status(400).json({ error: 'invalid_redirect_uri' });
    const id = `standin-${randomUUID()}`;
    clients.set(id, { redirectUris: uris });
    writeFileSync(clientsFile, JSON.stringify([...clients]));
    r.status(201).json({ client_id: id, redirect_uris: uris, token_endpoint_auth_method: 'none' });
  });
  app.get('/auth/authorize', (q: Request, r: Response) => {
    const p = q.query as Record<string, string>;
    const c = clients.get(p.client_id);
    if (!c || !c.redirectUris.includes(p.redirect_uri)) return r.status(400).send('Unknown client or redirect URI');
    if (p.code_challenge_method !== 'S256' || !p.code_challenge) return r.status(400).send('PKCE S256 required');
    const hidden = ['client_id', 'redirect_uri', 'code_challenge', 'state'].map((k) => `<input type="hidden" name="${k}" value="${esc(p[k] ?? '')}">`).join('');
    r.type('html').send(`<!doctype html><title>Swiggy MCP stand-in</title><body style="font-family:system-ui;max-width:420px;margin:40px auto">
      <p style="background:#fff3cd;padding:8px">Development stand-in for Swiggy's sign-in. Not Swiggy. No real account is used.</p>
      <form method="post" action="/auth/approve">${hidden}<label>Test phone <input name="phone" value="9999900000" pattern="\\d{10}" required></label>
      <button name="decision" value="allow">Allow Swiggy Bell</button> <button name="decision" value="deny">Deny</button></form>`);
  });
  app.post('/auth/approve', (q, r) => {
    const b = q.body as Record<string, string>;
    const c = clients.get(b.client_id);
    if (!c || !c.redirectUris.includes(b.redirect_uri)) return r.status(400).send('Unknown client');
    const to = new URL(b.redirect_uri);
    if (b.state) to.searchParams.set('state', b.state);
    if (b.decision !== 'allow') { to.searchParams.set('error', 'access_denied'); return r.redirect(302, to.href); }
    const code = randomBytes(16).toString('base64url');
    codes.set(code, { clientId: b.client_id, user: `phone-${b.phone}`, challenge: b.code_challenge, redirectUri: b.redirect_uri, exp: Date.now() + 120_000 });
    to.searchParams.set('code', code);
    r.redirect(302, to.href);
  });
  const issue = (user: string, clientId: string) => {
    const at = randomBytes(24).toString('base64url');
    const rt = randomBytes(24).toString('base64url');
    access.set(at, { user, exp: Date.now() + accessTtlSec * 1000 });
    refresh.set(rt, { user, clientId });
    return { access_token: at, refresh_token: rt, token_type: 'Bearer', expires_in: accessTtlSec, scope: 'mcp:tools' };
  };
  app.post('/auth/token', (q, r) => {
    if (!q.is('application/json')) return r.status(400).json({ error: 'invalid_request', error_description: 'JSON body required' });
    const b = q.body as Record<string, string>;
    if (b.client_id && !clients.has(b.client_id)) return r.status(401).json({ error: 'invalid_client' });
    if (b.grant_type === 'authorization_code') {
      const c = codes.get(b.code);
      codes.delete(b.code);
      if (!c || c.exp < Date.now() || c.redirectUri !== b.redirect_uri || sha(b.code_verifier ?? '') !== c.challenge) return r.status(400).json({ error: 'invalid_grant' });
      return r.json(issue(c.user, c.clientId));
    }
    if (b.grant_type === 'refresh_token') {
      const t = refresh.get(b.refresh_token);
      refresh.delete(b.refresh_token); // rotates: the old one never works again
      if (!t) return r.status(400).json({ error: 'invalid_grant' });
      return r.json(issue(t.user, t.clientId));
    }
    r.status(400).json({ error: 'unsupported_grant_type' });
  });

  // ---- shared tool helpers ----
  const ok = (data: unknown, text: string) => ({ content: [{ type: 'text' as const, text }], structuredContent: { success: true, data } as Record<string, unknown> });
  const no = (message: string) => ({ isError: true, content: [{ type: 'text' as const, text: message }], structuredContent: { success: false, message } as Record<string, unknown> });
  const where = { addressId: z.string().optional(), latitude: z.number().optional(), longitude: z.number().optional() };
  const payment = { paymentMethods: [{ id: 'COD', name: 'Cash on delivery', available: true }, { id: 'UPI', name: 'UPI (pay on the next screen)', available: true }] };
  const hasAddress = (user: string, id?: string) => !!id && addressesOf(user).some((a) => a.id === id);

  const couponsFor = (rid: string) => [...COUPONS['*'], ...(COUPONS[rid] ?? [])];
  const discount = (c: Cart, itemTotal: number) => {
    const cp = c.coupon ? couponsFor(c.restaurantId).find((x) => x.code === c.coupon) : undefined;
    if (!cp || itemTotal < cp.minOrder) return 0;
    return cp.flat ?? Math.min(cp.upTo ?? Infinity, Math.round(itemTotal * (cp.percent ?? 0) / 100));
  };
  const cartData = (c: Cart | undefined) => {
    const itemTotal = c?.items.reduce((a, i) => a + i.dish.price * i.quantity, 0) ?? 0;
    const freeDelivery = c?.restaurantId === 'si-103';
    const delivery = c ? (freeDelivery ? 0 : 38) : 0;
    const taxes = c ? Math.round(itemTotal * 0.05) + 10 : 0;
    const off = c ? discount(c, itemTotal) : 0;
    return {
      cart_id: c ? 'standin-cart' : null, result: c ? 'OK' : 'EMPTY',
      restaurant: c ? { id: c.restaurantId, name: c.restaurantName, area: 'Test Nagar', deliverySubtitle: '30-35 mins' } : null,
      items: (c?.items ?? []).map((i) => ({ menu_item_id: i.dish.id, name: i.dish.name, quantity: i.quantity, is_veg: i.dish.isVeg, subtotal: i.dish.price * i.quantity, total: i.dish.price * i.quantity, final_price: i.dish.price * i.quantity, in_stock: i.dish.inStock })),
      item_count: c?.items.length ?? 0,
      pricing: { item_total: itemTotal, delivery_charge: delivery, ...(freeDelivery ? { delivery_charge_strikeoff: 38 } : {}), taxes_and_charges: taxes, coupon_discount: off, to_pay: itemTotal + delivery + taxes - off },
      offers: { coupon_applied: off ? c!.coupon : null, coupon_discount: off, free_delivery_applied: freeDelivery },
    };
  };
  const orderView = (o: Order) => ({ orderId: o.orderId, restaurantName: o.restaurantName, items: o.items.map((i) => ({ name: i.name, quantity: i.quantity, isVeg: i.isVeg })), toPay: o.toPay, paymentMethod: o.paymentMethod, placedAt: new Date(o.placedAt).toISOString(), ...stage(o) });
  /** Places an order from a cart. UPI waits for the test pay page; cash is confirmed at once. */
  const place = (user: string, kind: Order['kind'], rid: string, rname: string, items: Line[], toPay: number, method: string, addressId: string) => {
    const o: Order = { orderId: `so-${randomBytes(5).toString('hex')}`, kind, restaurantId: rid, restaurantName: rname, items, toPay, paymentMethod: method, paid: method === 'COD', status: method === 'UPI' ? 'PENDING_PAYMENT' : 'CONFIRMED', placedAt: Date.now(), addressId };
    ordersOf(user).unshift(o);
    return { orderId: o.orderId, status: o.status, toPay, ...(o.status === 'PENDING_PAYMENT' ? { paymentLink: `${base}/pay/${o.orderId}`, message: 'Complete the UPI payment, then confirm the order.' } : { message: 'Order placed.' }) };
  };
  const findOrder = (user: string, id: string) => ordersOf(user).find((o) => o.orderId === id);
  function paymentTools(s: McpServer, log: (tool: string, a: unknown) => void, user: string) {
    s.registerTool('get_payment_options', { inputSchema: { addressId: z.string().optional() } }, async (a) => { log('get_payment_options', a); return ok(payment, '2 payment options'); });
    s.registerTool('check_payment_status', { inputSchema: { orderId: z.string() } }, async (a) => {
      log('check_payment_status', a);
      const o = findOrder(user, a.orderId);
      return o ? ok({ orderId: o.orderId, paymentStatus: o.paid ? 'SUCCESS' : 'PENDING' }, o.paid ? 'Paid' : 'Waiting for payment') : no('Order not found.');
    });
    s.registerTool('confirm_order', { inputSchema: { orderId: z.string() } }, async (a) => {
      log('confirm_order', a);
      const o = findOrder(user, a.orderId);
      if (!o) return no('Order not found.');
      if (!o.paid) return no('Payment is not complete yet.');
      if (o.status === 'PENDING_PAYMENT') { o.status = 'CONFIRMED'; o.placedAt = Date.now(); }
      return ok({ orderId: o.orderId, status: o.status }, 'Order confirmed');
    });
  }
  function addressTools(s: McpServer, log: (tool: string, a: unknown) => void, user: string) {
    s.registerTool('get_addresses', { inputSchema: { page: z.number().optional(), pageSize: z.number().max(10).optional() } }, async (a) => {
      log('get_addresses', a);
      const list = addressesOf(user);
      return ok({ addresses: list, pagination: { page: 1, pageSize: 10, total: list.length, totalPages: 1, hasMore: false }, resolution: { defaultAddressId: 'addr-hostel', resolutionSource: 'default', needsUserClarification: false } }, `${list.length} saved addresses`);
    });
    s.registerTool('create_address', { inputSchema: { addressLine: z.string().min(5), addressTag: z.string().optional(), landmark: z.string().optional(), latitude: z.number(), longitude: z.number() } }, async (a) => {
      log('create_address', a);
      const list = addressesOf(user);
      const same = list.find((x) => x.addressLine === a.addressLine);
      if (same) return ok({ address: same, created: false }, 'Address already saved');
      if (list.length >= 10) return no('You have 10 saved addresses. Delete one in Swiggy first.');
      const addr: Address = { id: `addr-${randomBytes(4).toString('hex')}`, addressLine: a.addressLine, phoneNumber: '99xxxxxx00', addressCategory: 'Other', addressTag: a.addressTag ?? 'Other', latitude: a.latitude, longitude: a.longitude };
      list.push(addr);
      return ok({ address: addr, created: true }, 'Address saved');
    });
  }

  // ---- /food ----
  function foodServer(user: string) {
    const s = new McpServer({ name: 'swiggy-food-stand-in', version: '0.0.0' });
    const log = (tool: string, args: unknown) => calls.push({ user, server: 'food', tool, args });
    addressTools(s, log, user);
    paymentTools(s, log, user);
    s.registerTool('search_restaurants', { inputSchema: { query: z.string().min(1), ...where, offset: z.number().optional() } }, async (a) => {
      log('search_restaurants', a);
      if (!a.addressId && a.latitude == null) return no('An address or location is required.');
      const q = a.query.toLowerCase();
      const hits = RESTAURANTS.filter((r) => r.name.toLowerCase().includes(q) || r.cuisines.some((c) => c.toLowerCase().includes(q)) || r.dishes.some((x) => x.name.toLowerCase().includes(q)));
      const list = (hits.length ? hits : RESTAURANTS).map((r) => ({ id: r.id, name: r.name, cuisines: r.cuisines, avgRating: r.avgRating, totalRatings: r.totalRatings, costForTwo: r.costForTwo, areaName: r.areaName, distanceKm: r.distanceKm, deliveryTimeMinutes: r.deliveryTimeMinutes, deliveryTimeRange: `${r.deliveryTimeMinutes - 5}-${r.deliveryTimeMinutes} mins`, veg: r.veg, offer: r.offer, imageUrl: null, availabilityStatus: r.open ? 'OPEN' : 'CLOSED' }));
      return ok({ restaurants: list, dishes: [], nextOffset: null, query: a.query, totalRestaurants: list.length, hasMore: false }, `${list.length} restaurants`);
    });
    s.registerTool('search_menu', { inputSchema: { query: z.string().min(1), ...where, restaurantIdOfAddedItem: z.string().optional(), vegFilter: z.number().optional(), offset: z.number().optional() } }, async (a) => {
      log('search_menu', a);
      if (!a.addressId && a.latitude == null) return no('An address or location is required.');
      const words = a.query.toLowerCase().split(/\s+/).filter(Boolean);
      const dishes = RESTAURANTS.filter((r) => r.open && (!a.restaurantIdOfAddedItem || r.id === a.restaurantIdOfAddedItem))
        .flatMap((r) => r.dishes.filter((x) => words.every((w) => x.name.toLowerCase().includes(w)) && (a.vegFilter !== 1 || x.isVeg))
          .map((x) => ({ id: x.id, name: x.name, price: x.price, isVeg: x.isVeg, inStock: x.inStock, isBestseller: !!x.isBestseller, hasVariants: !!x.hasVariants, hasAddons: false, restaurant: { id: r.id, name: r.name, deliveryTimeMinutes: r.deliveryTimeMinutes, avgRating: r.avgRating } })))
        .slice(0, 10);
      return ok({ dishes, nextOffset: null, hasMore: false }, `${dishes.length} dishes`);
    });
    s.registerTool('get_restaurant_menu', { inputSchema: { restaurantId: z.string(), ...where, page: z.number().optional(), pageSize: z.number().max(8).optional() } }, async (a) => {
      log('get_restaurant_menu', a);
      const r = RESTAURANTS.find((x) => x.id === a.restaurantId);
      if (!r) return no('Restaurant not found.');
      const cats = [...new Set(r.dishes.map((x) => x.category))].map((title, i) => ({ title, categoryId: `c${i}`, totalItems: 0, hasMoreItems: false, items: r.dishes.filter((x) => x.category === title).map((x) => ({ id: x.id, name: x.name, description: null, price: x.price, inStock: x.inStock, isVeg: x.isVeg, isBestseller: !!x.isBestseller, imageUrl: null, hasVariants: !!x.hasVariants, hasAddons: false })) }));
      return ok({ restaurant: { id: r.id, name: r.name, city: 'Test City', areaName: r.areaName, cuisines: r.cuisines, avgRatingString: String(r.avgRating), costForTwoMessage: r.costForTwo, isOpen: r.open, slaString: `${r.deliveryTimeMinutes} mins` }, categories: cats, totalCategories: cats.length, page: 1, pageSize: 8, hasMore: false }, `${r.name} menu`);
    });
    s.registerTool('get_food_cart', { inputSchema: { addressId: z.string(), restaurantName: z.string().optional() } }, async (a) => {
      log('get_food_cart', a);
      return ok(cartData(carts.get(user)), carts.get(user) ? 'Your cart' : 'Your cart is empty');
    });
    s.registerTool('update_food_cart', { inputSchema: { restaurantId: z.string(), cartItems: z.array(z.object({ menu_item_id: z.string(), quantity: z.number().int().min(0) }).passthrough()), ...where, restaurantName: z.string().optional(), cutleryOptIn: z.boolean().optional() } }, async (a) => {
      log('update_food_cart', a);
      const r = RESTAURANTS.find((x) => x.id === a.restaurantId);
      if (!r || !r.open) return no('This restaurant is not taking orders right now.');
      const items: Cart['items'] = [];
      for (const ci of a.cartItems) {
        const dish = r.dishes.find((x) => x.id === ci.menu_item_id);
        if (!dish) return no(`Item ${ci.menu_item_id} is not on this menu.`);
        if (!dish.inStock) return no(`${dish.name} is out of stock.`);
        if (dish.hasVariants) return no(`${dish.name} needs a size; choose it in Swiggy.`);
        if (ci.quantity > 50) return no(`At most 50 of ${dish.name} in one order.`);
        if (ci.quantity > 0) items.push({ dish, quantity: ci.quantity });
      }
      carts.set(user, { restaurantId: r.id, restaurantName: r.name, items, coupon: null }); // one restaurant per cart: replaces
      return ok({ data: cartData(carts.get(user)), statusCode: 0, statusMessage: 'OK' }, 'Cart updated');
    });
    s.registerTool('flush_food_cart', { inputSchema: {} }, async () => { log('flush_food_cart', {}); carts.delete(user); return ok({ statusCode: 0, statusMessage: 'OK' }, 'Cart cleared'); });
    s.registerTool('fetch_food_coupons', { inputSchema: { restaurantId: z.string(), addressId: z.string().optional() } }, async (a) => {
      log('fetch_food_coupons', a);
      return ok({ coupons: couponsFor(a.restaurantId).map((c) => ({ couponCode: c.code, description: c.description, minOrderValue: c.minOrder })) }, 'Coupons');
    });
    s.registerTool('apply_food_coupon', { inputSchema: { couponCode: z.string(), addressId: z.string().optional() } }, async (a) => {
      log('apply_food_coupon', a);
      const c = carts.get(user);
      if (!c) return no('Your cart is empty.');
      const cp = couponsFor(c.restaurantId).find((x) => x.code === a.couponCode);
      if (!cp) return no('This coupon does not apply to this restaurant.');
      const total = c.items.reduce((s2, i) => s2 + i.dish.price * i.quantity, 0);
      if (total < cp.minOrder) return no(`Add ₹${cp.minOrder - total} more to use ${cp.code}.`);
      c.coupon = cp.code;
      return ok(cartData(c), 'Coupon applied');
    });
    s.registerTool('place_food_order', { inputSchema: { addressId: z.string(), paymentMethod: z.string() } }, async (a) => {
      log('place_food_order', a);
      const c = carts.get(user);
      if (!c?.items.length) return no('Your cart is empty.');
      if (!hasAddress(user, a.addressId)) return no('Choose one of your saved addresses.');
      if (!payment.paymentMethods.some((m) => m.id === a.paymentMethod)) return no('That payment method is not available.');
      const bill = cartData(c);
      carts.delete(user);
      return ok(place(user, 'food', c.restaurantId, c.restaurantName, c.items.map((i) => ({ name: i.dish.name, quantity: i.quantity, price: i.dish.price, isVeg: i.dish.isVeg })), bill.pricing.to_pay, a.paymentMethod, a.addressId), 'Order placed');
    });
    s.registerTool('get_food_orders', { inputSchema: { page: z.number().optional(), pageSize: z.number().max(20).optional() } }, async (a) => {
      log('get_food_orders', a);
      const list = ordersOf(user).filter((o) => o.kind === 'food').slice(0, a.pageSize ?? 10);
      return ok({ orders: list.map(orderView), hasMore: false }, `${list.length} orders`);
    });
    s.registerTool('get_food_order_details', { inputSchema: { orderId: z.string() } }, async (a) => {
      log('get_food_order_details', a);
      const o = findOrder(user, a.orderId);
      return o ? ok(orderView(o), 'Order') : no('Order not found.');
    });
    s.registerTool('track_food_order', { inputSchema: { orderId: z.string() } }, async (a) => {
      log('track_food_order', a);
      const o = findOrder(user, a.orderId);
      return o ? ok({ orderId: o.orderId, ...stage(o) }, stage(o).statusMessage) : no('Order not found.');
    });
    s.registerTool('get_food_delivery_status', { inputSchema: { orderId: z.string() } }, async (a) => {
      log('get_food_delivery_status', a);
      const o = findOrder(user, a.orderId);
      if (!o) return no('Order not found.');
      const st = stage(o);
      return ok({ orderId: o.orderId, deliveryPartnerAssigned: st.status === 'OUT_FOR_DELIVERY' || st.status === 'DELIVERED', ...st }, st.statusMessage);
    });
    return s;
  }

  // ---- /im (Instamart) ----
  function imServer(user: string) {
    const s = new McpServer({ name: 'swiggy-instamart-stand-in', version: '0.0.0' });
    const log = (tool: string, args: unknown) => calls.push({ user, server: 'im', tool, args });
    addressTools(s, log, user);
    paymentTools(s, log, user);
    const cartOf = () => { if (!imCarts.has(user)) imCarts.set(user, new Map()); return imCarts.get(user)!; };
    const cartView = () => {
      const lines = [...cartOf()].map(([id, q]) => ({ p: PRODUCTS.find((x) => x.spinId === id)!, q }));
      const itemTotal = lines.reduce((a, l) => a + l.p.price * l.q, 0);
      const delivery = itemTotal && itemTotal < 149 ? 30 : 0;
      const handling = itemTotal ? 5 : 0;
      return { items: lines.map((l) => ({ spinId: l.p.spinId, name: l.p.name, quantity: l.q, price: l.p.price * l.q })), bill: { itemTotal, deliveryFee: delivery, handlingFee: handling, toPay: itemTotal + delivery + handling }, freeDeliveryAbove: 149 };
    };
    s.registerTool('search_products', { inputSchema: { query: z.string().min(1), addressId: z.string() } }, async (a) => {
      log('search_products', a);
      const words = a.query.toLowerCase().split(/\s+/).filter(Boolean);
      const hits = PRODUCTS.filter((p) => words.some((w) => `${p.name} ${p.brand}`.toLowerCase().includes(w)));
      return ok({ products: hits.map((p) => ({ spinId: p.spinId, name: p.name, brand: p.brand, quantity: p.pack, price: p.price, mrp: p.mrp, inStock: p.inStock })) }, `${hits.length} products`);
    });
    s.registerTool('your_go_to_items', { inputSchema: { addressId: z.string() } }, async (a) => { log('your_go_to_items', a); return ok({ products: PRODUCTS.slice(0, 3).map((p) => ({ spinId: p.spinId, name: p.name, brand: p.brand, quantity: p.pack, price: p.price, mrp: p.mrp, inStock: p.inStock })) }, 'Your go-to items'); });
    s.registerTool('update_cart', { inputSchema: { addressId: z.string(), items: z.array(z.object({ spinId: z.string(), quantity: z.number().int().min(0) })) } }, async (a) => {
      log('update_cart', a);
      const c = cartOf();
      for (const it of a.items) {
        const p = PRODUCTS.find((x) => x.spinId === it.spinId);
        if (!p) return no(`Product ${it.spinId} not found.`);
        if (!p.inStock && it.quantity > 0) return no(`${p.name} is out of stock.`);
        if (it.quantity === 0) c.delete(p.spinId); else c.set(p.spinId, it.quantity);
      }
      return ok(cartView(), 'Cart updated');
    });
    s.registerTool('get_cart', { inputSchema: { addressId: z.string() } }, async (a) => { log('get_cart', a); return ok(cartView(), 'Your Instamart cart'); });
    s.registerTool('clear_cart', { inputSchema: {} }, async () => { log('clear_cart', {}); cartOf().clear(); return ok({ cleared: true }, 'Cart cleared'); });
    s.registerTool('checkout', { inputSchema: { addressId: z.string(), paymentMethod: z.string() } }, async (a) => {
      log('checkout', a);
      const v = cartView();
      if (!v.items.length) return no('Your Instamart cart is empty.');
      if (!hasAddress(user, a.addressId)) return no('Choose one of your saved addresses.');
      if (!payment.paymentMethods.some((m) => m.id === a.paymentMethod)) return no('That payment method is not available.');
      cartOf().clear();
      return ok(place(user, 'im', 'instamart', 'Instamart', v.items.map((i) => ({ name: i.name, quantity: i.quantity, price: i.price / i.quantity, isVeg: true })), v.bill.toPay, a.paymentMethod, a.addressId), 'Order placed');
    });
    s.registerTool('get_orders', { inputSchema: { page: z.number().optional() } }, async (a) => { log('get_orders', a); return ok({ orders: ordersOf(user).filter((o) => o.kind === 'im').map(orderView) }, 'Instamart orders'); });
    s.registerTool('track_order', { inputSchema: { orderId: z.string() } }, async (a) => {
      log('track_order', a);
      const o = findOrder(user, a.orderId);
      return o ? ok({ orderId: o.orderId, ...stage(o) }, stage(o).statusMessage) : no('Order not found.');
    });
    return s;
  }

  // ---- /dineout ----
  function dineoutServer(user: string) {
    const s = new McpServer({ name: 'swiggy-dineout-stand-in', version: '0.0.0' });
    const log = (tool: string, args: unknown) => calls.push({ user, server: 'dineout', tool, args });
    const loc = { latitude: z.number(), longitude: z.number() };
    s.registerTool('search_restaurants_dineout', { inputSchema: { query: z.string().min(1), ...loc } }, async (a) => {
      log('search_restaurants_dineout', a);
      const q = a.query.toLowerCase();
      const hits = TABLES.filter((t) => `${t.name} ${t.cuisines.join(' ')}`.toLowerCase().includes(q));
      return ok({ restaurants: (hits.length ? hits : TABLES).map((t) => ({ id: t.id, name: t.name, cuisines: t.cuisines, avgRating: t.rating, costForTwo: t.costForTwo, areaName: t.area, distanceKm: t.distanceKm })) }, 'Restaurants');
    });
    s.registerTool('get_available_slots', { inputSchema: { restaurantId: z.string(), date: z.string(), ...loc } }, async (a) => {
      log('get_available_slots', a);
      const t = TABLES.find((x) => x.id === a.restaurantId);
      if (!t) return no('Restaurant not found.');
      const slots = [...t.freeSlots.map((time) => ({ slotId: `${t.id}|${a.date}|${time}`, time, available: true, isFree: true, dealDescription: null as string | null })),
        ...t.paidSlots.map((time) => ({ slotId: `${t.id}|${a.date}|${time}`, time, available: true, isFree: false, dealDescription: 'Prepaid deal: ₹299 cover charge' as string | null }))]
        .sort((x, y) => x.time.localeCompare(y.time));
      return ok({ restaurantId: t.id, date: a.date, slots }, `${slots.length} slots`);
    });
    s.registerTool('book_table', { inputSchema: { restaurantId: z.string(), slotId: z.string(), guests: z.number().int().min(1).max(20), ...loc, paymentMethod: z.string().optional() } }, async (a) => {
      log('book_table', a);
      const t = TABLES.find((x) => x.id === a.restaurantId);
      const [rid, date, time] = a.slotId.split('|');
      if (!t || rid !== t.id) return no('That slot is not at this restaurant.');
      if (t.paidSlots.includes(time) && !a.paymentMethod) return no('This slot needs a prepaid deal. Book it in Swiggy.');
      if (!t.freeSlots.includes(time) && !t.paidSlots.includes(time)) return no('That slot is no longer available.');
      const b = { bookingId: `sb-${randomBytes(4).toString('hex')}`, restaurantId: t.id, restaurantName: t.name, date, time, guests: a.guests, status: 'CONFIRMED' };
      if (!bookings.has(user)) bookings.set(user, []);
      bookings.get(user)!.unshift(b);
      return ok(b, 'Table booked');
    });
    s.registerTool('get_booking_status', { inputSchema: { bookingId: z.string() } }, async (a) => {
      log('get_booking_status', a);
      const b = bookings.get(user)?.find((x) => x.bookingId === a.bookingId);
      return b ? ok(b, b.status) : no('Booking not found.');
    });
    return s;
  }

  const sessions = new Map<string, { t: StreamableHTTPServerTransport; user: string }>();
  const mount = (path: string, make: (user: string) => McpServer) => app.all(path, async (q: Request, r: Response) => {
    const tok = /^Bearer (.+)$/.exec(q.headers.authorization ?? '')?.[1];
    const a = tok ? access.get(tok) : undefined;
    if (!a || a.exp < Date.now()) return r.status(401).set('WWW-Authenticate', `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"`).json({ error: 'invalid_token' });
    const sid = q.headers['mcp-session-id'] as string | undefined;
    const have = sid ? sessions.get(sid) : undefined;
    if (have) {
      if (have.user !== a.user) return r.status(404).json({ error: 'unknown session' });
      return have.t.handleRequest(q, r, q.body);
    }
    if (q.method !== 'POST' || !isInitializeRequest(q.body)) return r.status(400).json({ error: 'initialize first' });
    const t: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => { sessions.set(id, { t, user: a.user }); },
    });
    t.onclose = () => { if (t.sessionId) sessions.delete(t.sessionId); };
    await make(a.user).connect(t);
    await t.handleRequest(q, r, q.body);
  });
  mount('/food', foodServer);
  mount('/im', imServer);
  mount('/dineout', dineoutServer);

  // The test "UPI" page a PENDING_PAYMENT order links to. No money moves.
  const anyOrder = (id: string) => [...orders.values()].flat().find((o) => o.orderId === id);
  app.get('/pay/:id', (q, r) => {
    const o = anyOrder(String(q.params.id));
    if (!o) return r.status(404).send('Unknown order');
    r.type('html').send(`<!doctype html><title>Stand-in UPI</title><body style="font-family:system-ui;max-width:420px;margin:40px auto">
      <p style="background:#fff3cd;padding:8px">Development stand-in for a UPI payment. Not Swiggy. No money moves.</p>
      <p>${esc(o.restaurantName)}: ₹${o.toPay}</p>${o.paid ? '<p>Paid. You can go back to Bell.</p>' : `<form method="post"><button>Pay ₹${o.toPay} (test)</button></form>`}`);
  });
  app.post('/pay/:id', (q, r) => {
    const o = anyOrder(String(q.params.id));
    if (!o) return r.status(404).send('Unknown order');
    o.paid = true;
    if (q.is('application/json')) return r.json({ paid: true });
    r.redirect(303, `/pay/${o.orderId}`);
  });

  // ---- Swiggy's platform API for Bell (the app-integration side, not MCP) ----
  // Bell's backend sends order-history updates, pushes and refunds here, signed with the shared
  // secret. The stand-in checks each signature exactly as Swiggy would, and records the call.
  const platformCalls: { path: string; body: unknown; at: string }[] = [];
  app.post('/bell/v1/:kind', (q: Request, r: Response) => {
    const raw = (q as unknown as { raw?: string }).raw ?? '';
    const v = verifySigned({ signature: q.headers[SIGNATURE_HEADER], timestamp: q.headers[TIMESTAMP_HEADER] }, 'POST', q.originalUrl, raw, platformSecret());
    if (!v.ok) return r.status(401).json({ error: 'bad_signature', reason: v.reason });
    if (!['orders', 'notifications', 'refunds', 'dispatch-jobs'].includes(String(q.params.kind))) return r.status(404).json({ error: 'unknown' });
    platformCalls.push({ path: q.path, body: q.body, at: new Date().toISOString() });
    if (platformCalls.length > 500) platformCalls.shift();
    if (q.params.kind === 'refunds') return r.json({ refundId: `standin_rfnd_${randomBytes(6).toString('hex')}` });
    if (q.params.kind === 'dispatch-jobs') {
      // Swiggy's dispatch takes each bike job and answers with its own reference.
      const jobs = ((q.body as { jobs?: { bellJobId: string; bagCount: number; pickup: { name: string }; drop: { name: string } }[] }).jobs ?? []);
      const out = jobs.map((j) => {
        const ref = `SWG-DSP-${randomBytes(4).toString('hex').toUpperCase()}`;
        dispatchJobs.set(j.bellJobId, { ref, bags: j.bagCount, from: j.pickup?.name, to: j.drop?.name, state: 'requested' });
        return { bellJobId: j.bellJobId, dispatchRef: ref };
      });
      return r.json({ jobs: out });
    }
    r.json({ accepted: true });
  });
  app.get('/__platform', (_q, r) => r.json(platformCalls));

  // ---- Swiggy's dispatch, played by hand: fire a delivery partner's job events back at Bell ----
  // POST /__dispatch/:bellJobId/assigned | picked_up | location | delivered | cancelled   (body: { riderName?, lat?, lng? })
  // Each one is signed exactly as Swiggy's backend would sign it. BELL_API_URL says where Bell is.
  const dispatchJobs = new Map<string, { ref: string; bags: number; from?: string; to?: string; state: string }>();
  const RIDERS = ['Murugan', 'Prakash', 'Imran', 'Selvam', 'Ravi', 'Dinesh'];
  app.get('/__dispatch', (_q, r) => r.json([...dispatchJobs.entries()].map(([bellJobId, j]) => ({ bellJobId, ...j }))));
  app.post('/__dispatch/:bellJobId/:event', async (q: Request, r: Response) => {
    const ev = String(q.params.event);
    if (!['assigned', 'picked_up', 'location', 'delivered', 'cancelled'].includes(ev)) return r.status(400).json({ error: 'event must be assigned, picked_up, location, delivered or cancelled' });
    const bellJobId = String(q.params.bellJobId);
    const job = dispatchJobs.get(bellJobId);
    const riderName = (q.body as { riderName?: string })?.riderName ?? RIDERS[bellJobId.charCodeAt(0) % RIDERS.length];
    const payload = {
      eventId: `standin-${randomUUID()}`, type: `job.${ev}`, bellJobId, dispatchRef: job?.ref,
      ...(ev === 'assigned' || ev === 'picked_up' ? { riderName } : {}),
      ...(ev === 'location' ? { lat: Number((q.body as { lat?: number })?.lat), lng: Number((q.body as { lng?: number })?.lng) } : {}),
      ...(ev === 'delivered' ? { photoUrl: `${base}/__proof/${bellJobId}.jpg` } : {}),
    };
    const bell = (process.env.BELL_API_URL ?? 'http://localhost:3000').replace(/\/$/, '');
    const url = new URL(`${bell}/integration/v1/dispatch-events`);
    const body = JSON.stringify(payload);
    try {
      const res = await fetch(url, { method: 'POST', body, headers: { 'Content-Type': 'application/json', ...signedHeaders('POST', url.pathname, body) } });
      const answer = await res.json().catch(() => null);
      if (job && res.ok) job.state = ev;
      r.status(res.ok ? 200 : 502).json({ sent: payload, bell: { status: res.status, body: answer } });
    } catch (e) {
      r.status(502).json({ error: 'Bell not reachable', url: url.toString(), detail: (e as Error).message });
    }
  });
  // A placeholder "photo proof of drop" (Swiggy's delivery app takes the real one).
  app.get('/__proof/:name', (_q, r) => {
    r.type('image/svg+xml').send('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="#f1f1f6"/><text x="160" y="96" font-family="sans-serif" font-size="16" text-anchor="middle" fill="#686b78">Photo proof of drop</text><text x="160" y="120" font-family="sans-serif" font-size="12" text-anchor="middle" fill="#93959f">(stand-in, no real photo)</text></svg>');
  });

  // Development hook: Swiggy's backend issuing a signed-in user's Swiggy token, which it hands to
  // Bell with the session exchange. Bell's development /integration/v1/dev/session uses this.
  app.post('/__issue', (q, r) => {
    const phone = String((q.body as { phone?: string })?.phone ?? '');
    if (!/^\d{10}$/.test(phone)) return r.status(400).json({ error: 'phone required' });
    r.json(issue(`phone-${phone}`, 'swiggy-app'));
  });

  // Test hook: every tool call made, so tests can check what Bell did (and did not) do.
  app.get('/__calls', (_q, r) => r.json(calls));
  // Test hook: Swiggy ends a user's sign-in (every access and refresh token stops working).
  app.post('/__revoke', (q, r) => {
    const user = `phone-${(q.body as { phone?: string })?.phone}`;
    for (const [k, v] of access) if (v.user === user) access.delete(k);
    for (const [k, v] of refresh) if (v.user === user) refresh.delete(k);
    r.json({ revoked: user });
  });

  const server: Server = await new Promise((ok2) => { const s = app.listen(port, '127.0.0.1', () => ok2(s)); });
  return {
    url: base, calls,
    close: async () => { await Promise.all([...sessions.values()].map((s) => s.t.close())); await new Promise((ok2) => server.close(() => ok2(undefined))); },
  };
}
