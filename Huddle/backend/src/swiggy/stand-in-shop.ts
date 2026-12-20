/**
 * The pretend shops, carts, orders and tools behind the local Swiggy stand-in (stand-in.ts).
 *
 * Tool names, arguments and answers follow Swiggy's reference (mcp.swiggy.com/builders/docs/reference)
 * closely, including its less convenient parts, so that code which works here has a fair chance of
 * working there: unknown arguments are refused, Food nests its cart in `data`, a suggested coupon
 * is named without being applied, Instamart takes the whole cart each time, and Dineout answers in
 * text only. The data is invented. Development and tests only.
 */
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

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
  { id: 'si-205', name: 'Sri Annamalai Tiffins (stand-in)', cuisines: ['South Indian', 'Tiffins'], avgRating: 4.5, totalRatings: '3K+', costForTwo: '₹150 for two', areaName: 'Velachery', distanceKm: 2.1, deliveryTimeMinutes: 27, veg: true, offer: null, open: true, dishes: [
    d('si-205-1', 'Idli (4)', 65, true, 'Tiffin', { isBestseller: true }), d('si-205-2', 'Parotta With Salna', 85, true, 'Tiffin'), d('si-205-3', 'Mini Meals', 119, true, 'Meals'),
    d('si-205-4', 'Curd Rice', 70, true, 'Meals'), d('si-205-5', 'Medu Vada (2)', 55, true, 'Tiffin'),
  ] },
  { id: 'si-206', name: 'Velachery Street Kitchen (stand-in)', cuisines: ['Noodles', 'Rolls'], avgRating: 4.2, totalRatings: '1K+', costForTwo: '₹220 for two', areaName: 'Velachery', distanceKm: 2.4, deliveryTimeMinutes: 30, veg: false, offer: null, open: true, dishes: [
    d('si-206-1', 'Veg Noodles', 99, true, 'Noodles'), d('si-206-2', 'Egg Noodles', 109, false, 'Noodles'), d('si-206-3', 'Chicken Noodles', 139, false, 'Noodles', { isBestseller: true }),
    d('si-206-4', 'Chicken Kathi Roll', 125, false, 'Rolls'), d('si-206-5', 'Paneer Kathi Roll', 109, true, 'Rolls'), d('si-206-6', 'Samosa Chaat', 65, true, 'Chaat'),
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

interface Line { id: string; name: string; quantity: number; price: number }
interface Order {
  orderId: string; paasId: string; kind: 'food' | 'im'; restaurantId: string; restaurantName: string; items: Line[]; toPay: number; method: string;
  paid: boolean; status: 'PENDING_PAYMENT' | 'CONFIRMED' | 'CANCELLED'; placedAt: number; addressId: string;
}
interface Cart { restaurantId: string; restaurantName: string; items: { dish: Dish; quantity: number }[]; coupon: string | null }
interface Address { id: string; addressLine: string; phoneNumber: string; addressCategory: string; addressTag: string }
export interface Call { user: string; server: string; tool: string; args: any }

/** Minutes after placing when a stand-in order moves on: preparing, out for delivery, delivered. */
const STAGES = [1, 3, 6];
const CAP = 1000;
const HERE = { lat: 12.9902, lng: 80.218 };
const rs = (n: number) => `₹${n.toFixed(2)}`;

export class StandInShop {
  readonly calls: Call[] = [];
  private carts = new Map<string, Cart>();
  private imCarts = new Map<string, Map<string, number>>();
  private addressBook = new Map<string, Address[]>();
  private orderBook = new Map<string, Order[]>();

  constructor(private base: string, private holdMs: number) {}

  // ---- state ----
  private addressesOf(user: string) {
    if (!this.addressBook.has(user)) this.addressBook.set(user, [
      { id: 'addr-hostel', addressLine: 'Cauvery Hostel, Kaveri Institute (test address)', phoneNumber: '99xxxxxx00', addressCategory: 'OTHER', addressTag: 'Hostel' },
      { id: 'addr-home', addressLine: '12 Sample Street (test address)', phoneNumber: '99xxxxxx00', addressCategory: 'HOME', addressTag: 'Home' },
    ]);
    return this.addressBook.get(user)!;
  }
  /** Every stand-in account starts with four delivered orders, for "my usual". */
  private ordersOf(user: string) {
    if (!this.orderBook.has(user)) {
      const past = (rid: string, dishId: string, q: number, daysAgo: number): Order => {
        const r = RESTAURANTS.find((x) => x.id === rid)!; const dish = r.dishes.find((x) => x.id === dishId)!;
        return { orderId: `so-past-${randomBytes(3).toString('hex')}`, paasId: '', kind: 'food', restaurantId: r.id, restaurantName: r.name, items: [{ id: dish.id, name: dish.name, quantity: q, price: dish.price }], toPay: dish.price * q + 48, method: 'UPI', paid: true, status: 'CONFIRMED', placedAt: Date.now() - daysAgo * 86_400_000, addressId: 'addr-hostel' };
      };
      this.orderBook.set(user, [past('si-203', 'si-203-1', 1, 2), past('si-201', 'si-201-4', 1, 5), past('si-203', 'si-203-1', 2, 9), past('si-204', 'si-204-2', 1, 12)]);
    }
    return this.orderBook.get(user)!;
  }
  /** For the test payment page. */
  orderById(id: string) { return [...this.orderBook.values()].flat().find((o) => o.orderId === id); }

  private stage(o: Order): { status: string; text: string; detail: string; eta: number | null; progress: number } {
    if (o.status === 'CANCELLED') return { status: 'CANCELLED', text: 'Order cancelled', detail: '', eta: null, progress: 0 };
    if (o.status === 'PENDING_PAYMENT') return { status: 'PENDING_PAYMENT', text: 'Waiting for payment', detail: '', eta: null, progress: 0 };
    const m = (Date.now() - o.placedAt) / 60_000; const im = o.kind === 'im';
    if (m < STAGES[0]) return { status: 'ORDER_CONFIRMED', text: 'Order confirmed', detail: im ? 'Instamart has your order' : `${o.restaurantName} has your order`, eta: 30, progress: 10 };
    if (m < STAGES[1]) return { status: 'PREPARING', text: im ? 'Your items are being packed' : 'Your food is being prepared', detail: '', eta: 25, progress: 40 };
    if (m < STAGES[2]) return { status: 'OUT_FOR_DELIVERY', text: 'Delivery partner is on the way', detail: '', eta: Math.max(1, Math.round(12 - m)), progress: 70 };
    return { status: 'DELIVERED', text: 'Delivered', detail: '', eta: 0, progress: 100 };
  }
  private active(o: Order) { return o.status === 'CONFIRMED' && this.stage(o).status !== 'DELIVERED'; }

  // ---- answers ----
  private ok(data: Record<string, unknown>, text: string) { return { content: [{ type: 'text' as const, text }], structuredContent: data }; }
  /** Dineout: no structuredContent, the JSON envelope as text. */
  private okText(data: unknown, message: string) { return { content: [{ type: 'text' as const, text: JSON.stringify({ success: true, data, message }) }] }; }
  private no(message: string) {
    const envelope = { success: false, error: { message } };
    return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify(envelope) }], structuredContent: envelope as Record<string, unknown> };
  }

  private server(user: string, name: string) {
    const s = new McpServer({ name: `swiggy-${name}-stand-in`, version: '0.0.0' });
    const tool = <S extends z.ZodRawShape>(t: string, shape: S, run: (a: z.infer<z.ZodObject<S>>) => unknown) => {
      s.registerTool(t, { inputSchema: z.strictObject(shape) as any }, async (a: any) => { this.calls.push({ user, server: name, tool: t, args: a }); return await run(a) as any; });
    };
    return { s, tool };
  }

  /** Addresses and payments, which Food and Instamart share. */
  private shared(user: string, kind: 'food' | 'im', tool: ReturnType<StandInShop['server']>['tool']) {
    tool('get_addresses', { page: z.number().int().min(1).optional(), pageSize: z.number().int().min(1).max(10).optional(), explicitAddressId: z.string().optional(), selectedAddressId: z.string().optional(), latitude: z.number().optional(), longitude: z.number().optional() }, (a) => {
      const all = this.addressesOf(user); const size = a.pageSize ?? 10; const page = a.page ?? 1;
      return this.ok({
        addresses: all.slice((page - 1) * size, page * size), pagination: { page, pageSize: size, total: all.length, totalPages: Math.ceil(all.length / size), hasMore: page * size < all.length },
        resolution: { defaultAddressId: 'addr-hostel', resolutionSource: 'ranked_saved_address', needsUserClarification: true, candidateAddressIds: all.map((x) => x.id) },
      }, `${all.length} saved addresses`);
    });
    tool('create_address', {
      fullAddress: z.string().min(5), addressLine: z.string().min(3), addressLine2: z.string(), locality: z.string().optional(), city: z.string().min(2), postalCode: z.string().regex(/^\d{6}$/), latitude: z.number().optional(), longitude: z.number().optional(),
      addressCategory: z.enum(['HOME', 'WORK', 'OFFICE', 'FRIENDS_AND_FAMILY', 'OTHER']), addressTag: z.string().optional(), userName: z.string().min(1), userPhone: z.string().regex(/^\d{10}$/), receiverName: z.string().optional(), receiverPhone: z.string().optional(),
    }, (a) => {
      const id = `addr-${randomBytes(4).toString('hex')}`;
      this.addressesOf(user).push({ id, addressLine: a.fullAddress, phoneNumber: '99xxxxxx00', addressCategory: a.addressCategory, addressTag: a.addressTag ?? '' });
      return this.ok({ addressId: id }, 'Address saved');
    });
    tool('get_payment_options', { addressId: z.string().optional() }, (a) => {
      const apps = [{ id: 'standin-upi://pay', groupName: 'upi', displayName: 'Test UPI app', kind: 'intent', enabled: true }];
      const qr = [{ id: 'PayWithQR', groupName: 'upi', displayName: 'Scan a UPI QR code', kind: 'qr', enabled: true }];
      const cod = { available: true, id: 'Cash', displayName: 'Cash on delivery' };
      return this.ok({
        platforms: { mobile: { groupName: 'upi', methods: apps }, desktop: { groupName: 'upi', methods: qr } }, cod, swiggyMoney: { available: false, id: 'SwiggyPay', displayName: 'Swiggy Money' }, agenticPaymentEligible: false,
        allMethods: [...apps, ...qr, { id: cod.id, displayName: cod.displayName, enabled: true }], ...(a.addressId ? { addressId: a.addressId } : {}), placeOrderToolName: kind === 'food' ? 'place_food_order' : 'checkout',
      }, 'Payment options');
    });
    const echo = { transactionId: z.string().optional(), addressId: z.string().optional(), cartId: z.string().optional(), lat: z.number().optional(), lng: z.number().optional() };
    tool('check_payment_status', { paasId: z.string().min(4), orderId: z.string().optional(), ...echo }, async (a) => {
      const o = this.ordersOf(user).find((x) => x.paasId === a.paasId);
      if (!o) return this.no('Payment not found.');
      const until = Date.now() + this.holdMs; // a long poll, as at Swiggy
      while (!o.paid && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
      // Food cannot match the payment to its order without the address.
      const paid = o.paid && (o.kind === 'im' || !!a.addressId);
      return this.ok({ paasId: a.paasId, orderId: o.orderId, status: paid ? 'success' : 'pending', terminal: paid, isTerminalSuccess: paid, isTerminalFailure: false, confirmed: o.status === 'CONFIRMED' }, paid ? 'Paid' : 'Waiting for payment');
    });
    tool('confirm_order', { orderId: z.string(), paasId: z.string().optional(), ...echo }, (a) => {
      const o = this.ordersOf(user).find((x) => x.orderId === a.orderId);
      if (!o) return this.no('Order not found.');
      if (kind === 'food' && (!a.addressId || a.lat == null || a.lng == null)) return this.no('addressId, lat and lng are required for Food.');
      if (kind === 'im' && a.paasId !== o.paasId) return this.no('paasId is required for Instamart.');
      if (!o.paid) { o.status = 'CANCELLED'; return this.ok({ orderId: o.orderId, result: 'failed' }, 'Payment was not completed'); }
      if (o.status === 'PENDING_PAYMENT') { o.status = 'CONFIRMED'; o.placedAt = Date.now(); }
      return this.ok({ orderId: o.orderId, orderStatus: 'PLACED', result: 'success' }, 'Order confirmed');
    });
  }

  /** Books an order. UPI waits for the test payment page; cash is confirmed at once. */
  private place(user: string, o: Pick<Order, 'kind' | 'restaurantId' | 'restaurantName' | 'items' | 'toPay' | 'addressId'>, a: { paymentMethod?: string; intentApp?: string; generateUPIQR?: boolean }) {
    const upi = a.paymentMethod === 'UPI';
    if (upi && !a.intentApp && !a.generateUPIQR) return this.no('Choose a UPI app or a QR code.');
    if (!upi && !['Cash', 'COD'].includes(a.paymentMethod ?? 'Cash')) return this.no('That payment method is not available.');
    const order: Order = { ...o, orderId: `so-${randomBytes(5).toString('hex')}`, paasId: upi ? `paas-${randomBytes(6).toString('hex')}` : '', method: upi ? 'UPI' : 'Cash', paid: !upi, status: upi ? 'PENDING_PAYMENT' : 'CONFIRMED', placedAt: Date.now() };
    this.ordersOf(user).unshift(order);
    const food = o.kind === 'food';
    if (upi) {
      return this.ok({
        orderId: order.orderId, paasId: order.paasId, transactionId: `txn-${order.paasId}`, upiIntentUrl: 'upi://pay?pa=stand-in', bridgeUrl: `${this.base}/pay/${order.orderId}`, isQrFlow: !!a.generateUPIQR, pollingIntervalInMs: 2000, maxTimeToPollForInMs: 300_000,
        paymentMethod: 'UPI', status: 'PENDING_PAYMENT', addressId: o.addressId, ...(food ? { normalizedStatus: 'pending', totalAmount: o.toPay, restaurantName: o.restaurantName, cartId: 'standin-cart', ...HERE } : { cartTotal: o.toPay }),
      }, 'Complete the UPI payment');
    }
    return this.ok(food
      ? { orderId: order.orderId, status: 'CONFIRMED', normalizedStatus: 'success', items: o.items.map((i) => ({ item_id: i.id, name: i.name, quantity: i.quantity, total: i.price * i.quantity })), restaurantName: o.restaurantName, restaurantAddress: null, totalAmount: o.toPay, estimatedDelivery: '30-35 mins', deliveryAddress: null }
      : { orderId: order.orderId, status: 'CONFIRMED', paymentMethod: 'Cash', cartTotal: o.toPay, addressId: o.addressId }, 'Order placed');
  }

  private delivery(user: string, orderId: string) {
    const o = this.ordersOf(user).find((x) => x.orderId === orderId);
    if (!o) return this.no('Order not found.');
    const st = this.stage(o); const now = Date.now();
    return this.ok({ orderId, deliveryBy: st.eta ? now + st.eta * 60_000 : null, serverNow: now, ...(st.eta ? { etaText: `${st.eta} mins` } : {}), cancelled: st.status === 'CANCELLED', delivered: st.status === 'DELIVERED', statusText: st.text, pollIntervalSec: 10 }, st.text);
  }

  // ---- /food ----
  food(user: string): McpServer {
    const { s, tool } = this.server(user, 'food');
    this.shared(user, 'food', tool);
    const where = { addressId: z.string().optional(), latitude: z.number().optional(), longitude: z.number().optional() };
    const nowhere = (a: { addressId?: string; latitude?: number }) => !a.addressId && a.latitude == null;
    const couponsFor = (rid: string) => [...COUPONS['*'], ...(COUPONS[rid] ?? [])];
    const off = (cp: (typeof COUPONS)[string][number] | undefined, total: number) => (!cp || total < cp.minOrder ? 0 : cp.flat ?? Math.min(cp.upTo ?? Infinity, Math.round(total * (cp.percent ?? 0) / 100)));
    const cartData = () => {
      const c = this.carts.get(user);
      if (!c?.items.length) return { result: 'EMPTY', restaurant: null, items: [], item_count: 0 };
      const itemTotal = c.items.reduce((a, i) => a + i.dish.price * i.quantity, 0);
      const freeDelivery = c.restaurantId === 'si-103';
      const delivery = freeDelivery ? 0 : 38; const taxes = Math.round(itemTotal * 0.05) + 10;
      const discount = off(couponsFor(c.restaurantId).find((x) => x.code === c.coupon), itemTotal);
      const suggested = couponsFor(c.restaurantId).find((x) => off(x, itemTotal));
      return {
        cart_id: 'standin-cart', result: 'OK', restaurant: { id: c.restaurantId, name: c.restaurantName, area: 'Test Nagar', deliverySubtitle: '30-35 mins' },
        items: c.items.map((i) => ({ menu_item_id: i.dish.id, name: i.dish.name, quantity: i.quantity, is_veg: i.dish.isVeg ? '1' : '0', subtotal: i.dish.price * i.quantity, total: i.dish.price * i.quantity, final_price: i.dish.price * i.quantity, in_stock: i.dish.inStock })),
        item_count: c.items.length,
        pricing: { item_total: itemTotal, delivery_charge: delivery, ...(freeDelivery ? { delivery_charge_strikeoff: 38 } : {}), taxes_and_charges: taxes, to_pay: itemTotal + delivery + taxes - discount },
        offers: { coupon_applied: discount ? c.coupon : suggested?.code ?? null, coupon_discount: discount, free_delivery_applied: freeDelivery },
      };
    };
    const dish = (x: Dish) => ({ name: x.name, price: x.price, isVeg: x.isVeg, inStock: x.inStock ? 1 : 0, isBestseller: !!x.isBestseller, hasVariants: !!x.hasVariants, hasAddons: false });

    tool('search_restaurants', { query: z.string().min(1), ...where, offset: z.number().optional(), filters: z.array(z.string()).optional(), sortKey: z.string().optional() }, (a) => {
      if (nowhere(a)) return this.no('An address or location is required.');
      const q = a.query.toLowerCase();
      const hits = RESTAURANTS.filter((r) => r.name.toLowerCase().includes(q) || r.cuisines.some((c) => c.toLowerCase().includes(q)) || r.dishes.some((x) => x.name.toLowerCase().includes(q)));
      const restaurants = (hits.length ? hits : RESTAURANTS).map((r) => ({ id: r.id, name: r.name, cuisines: r.cuisines, avgRating: r.avgRating, totalRatings: r.totalRatings, costForTwo: r.costForTwo, areaName: r.areaName, distanceKm: r.distanceKm, deliveryTimeMinutes: r.deliveryTimeMinutes, deliveryTimeRange: `${r.deliveryTimeMinutes - 5}-${r.deliveryTimeMinutes} mins`, veg: r.veg, ...(r.offer ? { offer: r.offer } : {}), availabilityStatus: r.open ? 'OPEN' : 'CLOSED' }));
      return this.ok({ restaurants, dishes: [], query: a.query, totalRestaurants: restaurants.length, hasMore: false }, `${restaurants.length} restaurants`);
    });
    tool('search_menu', { query: z.string().min(1), ...where, restaurantIdOfAddedItem: z.string().optional(), vegFilter: z.union([z.literal(0), z.literal(1)]).optional(), offset: z.number().optional() }, (a) => {
      if (nowhere(a)) return this.no('An address or location is required.');
      const words = a.query.toLowerCase().split(/\s+/).filter(Boolean);
      const items = RESTAURANTS.filter((r) => r.open && (!a.restaurantIdOfAddedItem || r.id === a.restaurantIdOfAddedItem))
        .flatMap((r) => r.dishes.filter((x) => words.every((w) => x.name.toLowerCase().includes(w)) && (a.vegFilter !== 1 || x.isVeg)).map((x) => ({ menu_item_id: x.id, ...dish(x), restaurant_id: r.id, restaurant_name: r.name, rating: '4.2' })))
        .slice(0, 10);
      return this.ok({ items, query: a.query, totalItems: items.length, hasMore: false }, `${items.length} dishes`);
    });
    tool('get_restaurant_menu', { restaurantId: z.string(), ...where, page: z.number().int().min(1).optional(), pageSize: z.number().int().min(1).max(8).optional() }, (a) => {
      const r = RESTAURANTS.find((x) => x.id === a.restaurantId);
      if (!r) return this.no('Restaurant not found.');
      const size = a.pageSize ?? 5; const page = a.page ?? 1;
      const titles = [...new Set(r.dishes.map((x) => x.category))];
      const categories = titles.slice((page - 1) * size, page * size).map((title) => {
        const all = r.dishes.filter((x) => x.category === title);
        return { title, categoryId: title, totalItems: all.length, hasMoreItems: all.length > 10, items: all.slice(0, 10).map((x) => ({ id: x.id, ...dish(x) })) };
      });
      return this.ok({ restaurant: { id: r.id, name: r.name, city: 'Test City', areaName: r.areaName, cuisines: r.cuisines, avgRating: r.avgRating, avgRatingString: String(r.avgRating), costForTwoMessage: r.costForTwo, isOpen: r.open, slaString: `${r.deliveryTimeMinutes} mins` }, categories, totalCategories: titles.length, page, pageSize: size, hasMore: page * size < titles.length }, `${r.name} menu`);
    });
    tool('get_food_cart', { addressId: z.string(), restaurantName: z.string().optional() }, (a) => this.ok({ data: cartData(), addressId: a.addressId, availablePaymentMethods: ['Cash', 'UPI'] }, 'Your cart'));
    tool('update_food_cart', { restaurantId: z.string(), cartItems: z.array(z.strictObject({ menu_item_id: z.string(), quantity: z.number().int().min(0), variants: z.array(z.any()).optional(), variantsV2: z.array(z.any()).optional(), addons: z.array(z.any()).optional() })), ...where, restaurantName: z.string().optional(), cutleryOptIn: z.boolean().optional() }, (a) => {
      const r = RESTAURANTS.find((x) => x.id === a.restaurantId);
      if (!r || !r.open) return this.no('This restaurant is not taking orders right now.');
      const items: Cart['items'] = [];
      for (const ci of a.cartItems) {
        const x = r.dishes.find((i) => i.id === ci.menu_item_id);
        if (!x) return this.no(`Item ${ci.menu_item_id} is not on this menu.`);
        if (!x.inStock) return this.no(`${x.name} is out of stock.`);
        if (x.hasVariants) return this.no(`${x.name} needs a size; choose it in Swiggy.`);
        if (ci.quantity > 0) items.push({ dish: x, quantity: ci.quantity });
      }
      this.carts.set(user, { restaurantId: r.id, restaurantName: r.name, items, coupon: null }); // one restaurant per cart: replaces
      return this.ok({ data: cartData(), statusCode: 0, statusMessage: 'OK' }, 'Cart updated');
    });
    tool('flush_food_cart', {}, () => { this.carts.delete(user); return this.ok({ statusCode: 0, statusMessage: 'OK' }, 'Cart cleared'); });
    tool('fetch_food_coupons', { restaurantId: z.string(), addressId: z.string(), couponCode: z.string().optional() }, (a) => {
      const list = couponsFor(a.restaurantId).map((c) => ({ id: c.code, applicable: true, title: c.description, subtitle: '', description: c.description }));
      return this.ok({ coupon_sections: [{ title: 'Offers for you', type: 'COUPON', coupons: list }], summary: { total_coupons: list.length, applicable_coupons: list.length, sections_count: 1 } }, 'Coupons');
    });
    tool('apply_food_coupon', { couponCode: z.string(), addressId: z.string(), cartId: z.string().optional() }, (a) => {
      const c = this.carts.get(user);
      if (!c?.items.length) return this.no('Your cart is empty.');
      if (!couponsFor(c.restaurantId).some((x) => x.code === a.couponCode)) return this.no('This coupon does not apply to this restaurant.');
      c.coupon = a.couponCode; // below its minimum it is accepted and takes nothing off
      return this.ok({ statusCode: 0, statusMessage: 'OK', data: cartData() }, 'Coupon checked');
    });
    tool('place_food_order', { addressId: z.string(), paymentMethod: z.string().optional(), intentApp: z.string().optional(), generateUPIQR: z.boolean().optional(), noteToRestaurant: z.string().optional() }, (a) => {
      const c = this.carts.get(user);
      if (!c?.items.length) return this.no('Your cart is empty.');
      if (!this.addressesOf(user).some((x) => x.id === a.addressId)) return this.no('Choose one of your saved addresses.');
      const toPay = cartData().pricing!.to_pay;
      if (toPay > CAP) return this.no(`Orders here cannot cost more than ₹${CAP}.`);
      const r = this.place(user, { kind: 'food', restaurantId: c.restaurantId, restaurantName: c.restaurantName, items: c.items.map((i) => ({ id: i.dish.id, name: i.dish.name, quantity: i.quantity, price: i.dish.price })), toPay, addressId: a.addressId }, a);
      if (!('isError' in r)) this.carts.delete(user);
      return r;
    });
    tool('get_food_orders', { addressId: z.string(), activeOnly: z.boolean().optional(), orderCount: z.number().int().min(1).max(15).optional() }, (a) => {
      const orders = this.ordersOf(user).filter((o) => o.kind === 'food' && o.status !== 'PENDING_PAYMENT' && (!a.activeOnly || this.active(o))).slice(0, a.orderCount ?? 5).map((o) => {
        const st = this.stage(o); const live = this.active(o);
        return {
          orderId: o.orderId, restaurantId: o.restaurantId, restaurantName: o.restaurantName, orderTotal: String(o.toPay), orderStatus: live ? 'Processing' : st.text, orderDeliveryStatus: st.text, orderType: 'FOOD',
          orderedItems: o.items.map((i) => `${i.name} x ${i.quantity}`).join(', '), orderedTime: new Date(o.placedAt).toISOString(), isActiveOrder: live,
          actions: live ? [] : [{ type: 'REORDER', priority: 1, title: 'Reorder', isEnabled: true, reorderMeta: { orderItems: o.items.map((i) => ({ menu_item_id: i.id, name: i.name, quantity: String(i.quantity) })) } }],
        };
      });
      return this.ok({ orders }, `${orders.length} orders`);
    });
    tool('track_food_order', { orderId: z.string().optional() }, (a) => {
      const list = this.ordersOf(user).filter((o) => o.kind === 'food' && (a.orderId ? o.orderId === a.orderId : this.active(o)));
      if (a.orderId && !list.length) return this.no('Order not found.');
      return this.ok({ orders: list.map((o) => { const st = this.stage(o); return { orderId: o.orderId, title: st.text, subtitle: st.detail, ...(st.eta ? { etaText: `${st.eta} mins` } : {}), orderStatus: st.status, progressPercentage: String(st.progress), pollingDuration: '10' }; }) }, 'Tracking');
    });
    tool('get_food_delivery_status', { orderId: z.string() }, (a) => this.delivery(user, a.orderId));
    return s;
  }

  // ---- /im (Instamart) ----
  instamart(user: string): McpServer {
    const { s, tool } = this.server(user, 'im');
    this.shared(user, 'im', tool);
    const sku = (p: Product) => `${p.spinId}-sku`;
    const line = (p: Product, q: number) => ({ spinId: p.spinId, skuId: sku(p), productId: `${p.spinId}-p`, itemName: p.name, itemVariant: p.pack, quantity: q, isInStockAndAvailable: p.inStock, mrp: p.mrp * q, discountedFinalPrice: p.price * q });
    const bill = () => {
      const lines = [...(this.imCarts.get(user) ?? [])].map(([id, q]) => ({ p: PRODUCTS.find((x) => x.spinId === id)!, q }));
      const itemTotal = lines.reduce((a, l) => a + l.p.price * l.q, 0); const delivery = itemTotal && itemTotal < 149 ? 30 : 0; const handling = itemTotal ? 5 : 0;
      return { lines, itemTotal, delivery, handling, toPay: itemTotal + delivery + handling };
    };
    const cart = () => {
      const b = bill();
      if (!b.lines.length) return { cartTotalAmount: rs(0), items: [], billBreakdown: { lineItems: [], toPay: { label: 'To Pay', value: rs(0) } }, cartAbsent: true, cartAbsentReason: 'Your cart is empty' };
      return {
        cartId: 'standin-im-cart', cartTotalAmount: rs(b.toPay), items: b.lines.map((l) => line(l.p, l.q)),
        billBreakdown: { lineItems: [{ label: 'Item Total', value: rs(b.itemTotal) }, { label: 'Delivery Fee', value: b.delivery ? rs(b.delivery) : 'FREE' }, { label: 'Handling Fee', value: rs(b.handling) }], toPay: { label: 'To Pay', value: rs(b.toPay) } },
      };
    };
    const product = (p: Product) => ({
      displayName: p.name, brand: p.brand, inStock: p.inStock, isAvail: p.inStock, productId: `${p.spinId}-p`, parentProductId: `${p.spinId}-p`,
      variations: [{ spinId: p.spinId, skuId: sku(p), quantityDescription: p.pack, displayName: p.name, brandName: p.brand, price: { mrp: p.mrp, offerPrice: p.price }, isInStockAndAvailable: p.inStock, maxQuantity: 10 }],
    });

    tool('search_products', { query: z.string().min(1), addressId: z.string().optional(), latitude: z.number().optional(), longitude: z.number().optional(), offset: z.number().optional(), filters: z.array(z.string()).optional() }, (a) => {
      if (!a.addressId && a.latitude == null) return this.no('An address or location is required.');
      const words = a.query.toLowerCase().split(/\s+/).filter(Boolean);
      const hits = PRODUCTS.filter((p) => words.some((w) => `${p.name} ${p.brand}`.toLowerCase().includes(w)));
      return this.ok({ nextOffset: '', products: hits.map(product) }, `${hits.length} products`);
    });
    tool('your_go_to_items', { addressId: z.string(), offset: z.number().optional() }, () => this.ok({ nextOffset: '', products: PRODUCTS.slice(0, 3).map(product) }, 'Your go-to items'));
    tool('update_cart', { selectedAddressId: z.string().optional(), latitude: z.number().optional(), longitude: z.number().optional(), items: z.array(z.strictObject({ spinId: z.string(), skuId: z.string(), quantity: z.number().int().min(1) })).min(1) }, (a) => {
      const next = new Map<string, number>(); const removed: unknown[] = []; const reduced: unknown[] = [];
      for (const it of a.items) {
        const p = PRODUCTS.find((x) => x.spinId === it.spinId && sku(x) === it.skuId);
        if (!p) return this.no(`Product ${it.spinId} not found.`);
        if (!p.inStock) { removed.push(line(p, it.quantity)); continue; }
        if (it.quantity > 10) reduced.push({ spinId: p.spinId, itemName: p.name, requestedQuantity: it.quantity, cappedQuantity: 10 });
        next.set(p.spinId, Math.min(10, it.quantity));
      }
      this.imCarts.set(user, next); // the list is the whole cart
      return this.ok({ ...cart(), ...(removed.length ? { removedOutOfStockItems: removed } : {}), ...(reduced.length ? { reducedQuantityItems: reduced } : {}) }, 'Cart updated');
    });
    tool('get_cart', {}, () => this.ok(cart(), 'Your Instamart cart'));
    tool('clear_cart', {}, () => { this.imCarts.delete(user); return this.ok({ verified: true }, 'Cart cleared'); });
    tool('checkout', { addressId: z.string(), paymentMethod: z.string().optional(), intentApp: z.string().optional(), generateUPIQR: z.boolean().optional(), confirmDuplicate: z.boolean().optional() }, (a) => {
      const b = bill();
      if (!b.lines.length) return this.no('Your Instamart cart is empty.');
      if (!this.addressesOf(user).some((x) => x.id === a.addressId)) return this.no('Choose one of your saved addresses.');
      const items = b.lines.map((l) => ({ id: l.p.spinId, name: l.p.name, quantity: l.q, price: l.p.price }));
      const same = this.ordersOf(user).some((o) => o.kind === 'im' && o.status === 'CONFIRMED' && Date.now() - o.placedAt < 120_000 && JSON.stringify(o.items) === JSON.stringify(items));
      if (same && !a.confirmDuplicate) return this.no('This looks like a duplicate of an order placed a moment ago. If the user wants it anyway, checkout again with confirmDuplicate.');
      const r = this.place(user, { kind: 'im', restaurantId: 'instamart', restaurantName: 'Instamart', items, toPay: b.toPay, addressId: a.addressId }, a);
      if (!('isError' in r)) this.imCarts.delete(user);
      return r;
    });
    tool('get_orders', { count: z.number().int().min(1).max(20).optional(), orderType: z.string().optional(), activeOnly: z.boolean().optional(), cursor: z.string().optional() }, (a) => {
      const orders = this.ordersOf(user).filter((o) => o.kind === 'im' && o.status !== 'PENDING_PAYMENT' && (!a.activeOnly || this.active(o))).slice(0, a.count ?? 10).map((o) => {
        const st = this.stage(o); const at = new Date(o.placedAt).toISOString();
        return {
          orderId: o.orderId, status: st.status, createdAt: at, updatedAt: at, ...(st.eta ? { estimatedDeliveryTime: `${st.eta} mins` } : {}), itemCount: o.items.length, totalAmount: o.toPay, deliveryAddress: { id: o.addressId, addressLine: 'Test address', phoneNumber: '99xxxxxx00' },
          paymentMethod: o.method, orderType: 'DASH', isActive: this.active(o), currentStatus: st.status, statusMessage: st.text, historyStatus: st.status, items: o.items.map((i) => ({ name: i.name, quantity: i.quantity, itemId: i.id })),
        };
      });
      return this.ok({ orders, hasMore: false }, 'Instamart orders');
    });
    tool('get_delivery_status', { orderId: z.string(), addressId: z.string() }, (a) => this.delivery(user, a.orderId));
    return s;
  }

  // ---- /dineout ----
  dineout(user: string): McpServer {
    const { s, tool } = this.server(user, 'dineout');
    const loc = { latitude: z.number(), longitude: z.number() };
    const IST = 330 * 60_000;
    const twelve = (t: string) => { const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
    const day = (date: string, n: number) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
    const slotsOn = (t: Table, date: string) => [...t.freeSlots.map((time) => ({ time, free: true })), ...t.paidSlots.map((time) => ({ time, free: false }))].sort((x, y) => x.time.localeCompare(y.time)).map(({ time, free }) => {
      const slotId = Number(time.replace(':', '')); const ticketId = free ? '1' : '2';
      return {
        isFree: free, slotId, displayTime: twelve(time), reservationTime: (Date.parse(`${date}T${time}:00Z`) - IST) / 1000, slotGroupName: Number(time.slice(0, 2)) < 17 ? 'Lunch' : 'Dinner', availableInventory: 8, dateStr: date,
        deals: [{ itemId: `${t.id}-${ticketId}`, ticketId, slotId, title: free ? 'Free reservation' : 'Prepaid deal: ₹299 cover charge', bookingPrice: free ? 0 : 299, isFree: free, availableInventory: 8, soldOut: false }],
      };
    });
    tool('search_restaurants_dineout', { query: z.string().min(1), entityType: z.string().optional(), ...loc, limit: z.number().max(30).optional(), filters: z.array(z.string()).optional(), sortKey: z.string().optional(), offset: z.number().optional() }, (a) => {
      const q = a.query.toLowerCase();
      const hits = TABLES.filter((t) => `${t.name} ${t.cuisines.join(' ')}`.toLowerCase().includes(q));
      const restaurants = (hits.length ? hits : TABLES).map((t) => ({ id: t.id, name: t.name, cuisine: t.cuisines, locality: t.area, area: t.area, rating: { value: String(t.rating), count: 200 }, costForTwo: t.costForTwo, distance: `${t.distanceKm} km` }));
      return this.okText({ restaurants, latitude: a.latitude, longitude: a.longitude, total: restaurants.length, offset: 0 }, 'Restaurants');
    });
    tool('get_available_slots', { restaurantId: z.string(), date: z.string(), ...loc }, (a) => {
      const t = TABLES.find((x) => x.id === a.restaurantId);
      if (!t) return this.no('Restaurant not found.');
      return this.okText({ restaurantId: t.id, restaurantName: t.name, date: a.date, latitude: a.latitude, longitude: a.longitude, slots: Array.from({ length: 7 }, (_, n) => slotsOn(t, day(a.date, n))).flat() }, 'Slots');
    });
    tool('book_table', { restaurantId: z.string(), slotId: z.number(), itemId: z.string(), reservationTime: z.number(), guestCount: z.number().int().min(1).max(20), ...loc, paymentMethod: z.enum(['Cash', 'UPI']).optional(), cartKey: z.string().optional(), intentApp: z.string().optional(), generateUPIQR: z.boolean().optional() }, (a) => {
      const t = TABLES.find((x) => x.id === a.restaurantId);
      const date = new Date(a.reservationTime * 1000 + IST).toISOString().slice(0, 10);
      const slot = t && slotsOn(t, date).find((x) => x.slotId === a.slotId && x.reservationTime === a.reservationTime && x.deals[0].itemId === a.itemId);
      if (!t || !slot) return this.no('That slot is no longer available.');
      if (!slot.isFree) return this.no('This deal has to be paid for first.');
      return this.okText({ orderId: `sb-${randomBytes(4).toString('hex')}`, isDineout: true, restaurantName: t.name, restaurantLocation: t.area, reservationDate: date, reservationTime: slot.displayTime, guestCount: a.guestCount, status: 'CONFIRMED' }, 'Table booked');
    });
    return s;
  }
}
