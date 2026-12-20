import { describe, expect, it } from 'vitest';
import * as v from '../../src/swiggy/views';

// Shapes copied from mcp.swiggy.com/builders/docs/reference.
describe('prices and progress', () => {
  it('reads rupees as numbers or text', () => {
    expect([249, 249.5, '249', '₹1,249.50', 'Rs. 45', 'FREE', '-₹50', '', null, 'soon'].map(v.toPaise)).toEqual([24900, 24950, 24900, 124950, 4500, 0, -5000, null, null, null]);
  });
  it("finds the stage in Swiggy's free text", () => {
    const of = (s: string) => v.stageOf(s);
    expect(of('Order Delivered')).toBe('DELIVERED');
    expect(of('Your order will be delivered by 9 PM')).toBeNull();
    expect(of('OUT_FOR_DELIVERY')).toBe('OUT_FOR_DELIVERY');
    expect(of('Delivery partner is on the way')).toBe('OUT_FOR_DELIVERY');
    expect(of('Food is being prepared')).toBe('PREPARING');
    expect(of('Order cancelled, refund started')).toBe('CANCELLED');
    expect(v.stageOf('Processing', 'order_confirmed')).toBe('CONFIRMED');
  });
});

describe('food', () => {
  it('reads stock as 1 or 0, and dishes from search by menu_item_id', () => {
    const items = [
      { menu_item_id: '11', name: 'Dosa', price: 89, isVeg: true, inStock: 1, restaurant_id: 'r1', restaurant_name: 'Corner' },
      { menu_item_id: '12', name: 'Coffee', price: 35, inStock: 0, variantsV2: [{}], restaurant_id: 'r1', restaurant_name: 'Corner' },
      { name: 'No id' },
    ];
    const d = v.searchedDishes({ items });
    expect(d).toHaveLength(2);
    expect(d[0]).toMatchObject({ id: '11', pricePaise: 8900, inStock: true, customisable: false, restaurant: { id: 'r1', name: 'Corner' } });
    expect(d[1]).toMatchObject({ inStock: false, customisable: true });
  });
  it('flattens nested categories and notices when dishes are left out', () => {
    const m = v.menuView({ restaurant: { id: 9, name: 'X' }, categories: [{ title: 'Rice', subcategories: [{ title: 'Bowls', items: [{ id: 1, name: 'A', price: 10 }], hasMoreItems: true }] }], hasMore: false }, '9');
    expect(m.categories[0].title).toBe('Rice · Bowls');
    expect(m.truncated).toBe(true);
  });
  it('reads the cart one level down, and a suggested coupon is not an applied one', () => {
    const cart = (coupon_discount: number) => v.foodCart({ addressId: 'a', data: { cart_id: 'c', restaurant: { id: '7', name: 'X' }, items: [{ menu_item_id: '1', name: 'A', quantity: 2, is_veg: '1', final_price: 200 }], pricing: { item_total: 200, delivery_charge: 30, taxes_and_charges: 20.5, to_pay: 250.5 - coupon_discount }, offers: { coupon_applied: 'TRY50', coupon_discount } } });
    expect(cart(0)).toMatchObject({ empty: false, couponApplied: null, items: [{ veg: true, totalPaise: 20000 }], pricing: { toPayPaise: 25050, couponDiscountPaise: 0 } });
    expect(cart(50)).toMatchObject({ couponApplied: 'TRY50', pricing: { toPayPaise: 20050, couponDiscountPaise: 5000 } });
    expect(v.foodCart({}).empty).toBe(true);
  });
  it('reads an order from its reorder list, or else from its text', () => {
    expect(v.orderedItems('2 x Masala Dosa, Filter Coffee x 1, Gulab Jamun (2 Pcs)')).toEqual([{ name: 'Masala Dosa', quantity: 2 }, { name: 'Filter Coffee', quantity: 1 }, { name: 'Gulab Jamun (2 Pcs)', quantity: 1 }]);
    const o = v.foodOrder({ orderId: 5, restaurantName: 'X', orderTotal: '₹391', orderStatus: 'Processing', orderDeliveryStatus: 'Food is being prepared', orderedItems: 'A x 1', orderedTime: 't', isActiveOrder: true, actions: [{ reorderMeta: { orderItems: [{ name: 'B', quantity: '3' }] } }] });
    expect(o).toMatchObject({ orderId: '5', toPayPaise: 39100, status: 'PREPARING', active: true, items: [{ name: 'B', quantity: 3 }] });
  });
  it('tracks with the live arrival time, and stops at the end', () => {
    const t = { title: 'On the way', orderStatus: 'X', etaText: '20 mins', pollingDuration: '5' };
    expect(v.trackView('1', t, { deliveryBy: 1_000_000, serverNow: 400_000, pollIntervalSec: 30 })).toMatchObject({ status: 'OUT_FOR_DELIVERY', etaMinutes: 10, pollSeconds: 30, active: true });
    expect(v.trackView('1', t, null)).toMatchObject({ etaMinutes: 20, pollSeconds: 10 });
    expect(v.trackView('1', t, { delivered: true })).toMatchObject({ status: 'DELIVERED', active: false, etaMinutes: null });
  });
});

describe('paying', () => {
  const options = { platforms: { mobile: { methods: [{ id: 'gpay://upi/', displayName: 'Google Pay' }] }, desktop: { methods: [{ id: 'PayWithQR', displayName: 'Scan QR' }] } }, cod: { available: true, id: 'Cash', displayName: 'Cash' }, swiggyMoney: { available: false, id: 'SwiggyPay' }, allMethods: [{ id: 'gpay://upi/', kind: 'intent' }, { id: 'PayWithQR', kind: 'qr' }, { id: 'NewWallet' }] };
  it('offers what Swiggy offers, once each, and nothing it cannot pay with', () => {
    expect(v.payMethods(options).map((m) => [m.id, m.kind])).toEqual([['gpay://upi/', 'upi_app'], ['PayWithQR', 'upi_qr'], ['Cash', 'cash']]);
    expect(v.payMethods({ cod: options.cod, allMethods: [] })).toHaveLength(1);
  });
  it("says the method the way Swiggy's order tools want it", () => {
    expect(v.payMethods(options).map(v.payArgs)).toEqual([{ paymentMethod: 'UPI', intentApp: 'gpay://upi/' }, { paymentMethod: 'UPI', generateUPIQR: true }, { paymentMethod: 'Cash' }]);
  });
  const pending = { status: 'PENDING_PAYMENT', orderId: 'o', paasId: 'p', bridgeUrl: 'https://pay.example/x', pollingIntervalInMs: 3000, maxTimeToPollForInMs: 60_000, addressId: 'a', cartId: 'c', lat: 1, lng: 2 };
  it('keeps what each server needs to finish a UPI payment', () => {
    const food = v.placement('food', pending, 100, 0)!; const im = v.placement('im', pending, 100, 0)!;
    expect(food).toMatchObject({ state: 'awaiting_payment', paymentUrl: 'https://pay.example/x', toPayPaise: 100 });
    expect(v.checkArgs(food.pending!)).toEqual({ orderId: 'o', paasId: 'p', addressId: 'a', cartId: 'c', lat: 1, lng: 2 });
    expect(v.confirmArgs(food.pending!)).toEqual({ orderId: 'o', addressId: 'a', cartId: 'c', lat: 1, lng: 2 });
    expect(v.confirmArgs(im.pending!)).toEqual({ orderId: 'o', paasId: 'p' });
    expect(food.pending!.until).toBe(60_000);
  });
  it('never invents coordinates, or a payment link that is not a web page', () => {
    expect(v.checkArgs(v.placement('food', { ...pending, lat: undefined, lng: undefined }, 1)!.pending!)).not.toHaveProperty('lat');
    expect(v.placement('food', { ...pending, bridgeUrl: 'javascript:alert(1)' }, 1)).toBeNull();
  });
  it('says when part of a split Instamart order failed, and when nothing is known', () => {
    expect(v.placement('im', { orders: [{ orderId: '1', status: 'OK' }, { error: 'closed' }], allSucceeded: false, cartTotal: 92 }, null)).toMatchObject({ orderId: '1', state: 'placed', toPayPaise: 9200, message: expect.stringContaining('1 did not go through') });
    expect(v.placement('im', { orders: [{ error: 'closed' }] }, 1)).toBeNull();
    expect(v.placement('food', { orderId: null, status: 'CONFIRMED' }, 1)).toBeNull();
  });
  it('maps every documented payment status', () => {
    const of = (status: string, extra = {}) => v.paymentState({ status, ...extra });
    expect([of('success'), of('paid', { confirmed: true }), of('failed'), of('cancelled'), of('cart_changed'), of('refund-initiated'), of('pending')]).toEqual(['paid', 'placed', 'payment_failed', 'cancelled', 'cart_changed', 'refunding', 'awaiting_payment']);
  });
});

describe('Instamart and Dineout', () => {
  it('lists each pack size with the ids the cart needs', () => {
    const p = v.instamartProducts({ products: [{ displayName: 'Milk', brand: 'B', isAvail: true, variations: [{ spinId: 's1', skuId: 'k1', quantityDescription: '500 ml', price: { mrp: 30, offerPrice: 28 }, isInStockAndAvailable: true }, { spinId: 's2', skuId: 'k2', quantityDescription: '1 l', price: { mrp: 58 }, isInStockAndAvailable: false }] }] });
    expect(p.map((x) => [x.skuId, x.name, x.pack, x.pricePaise, x.inStock])).toEqual([['k1', 'Milk', '500 ml', 2800, true], ['k2', 'Milk', '1 l', 5800, false]]);
  });
  it("shows Instamart's bill in its own words, and what it changed", () => {
    const c = v.instamartCart({ cartTotalAmount: '₹92', items: [{ spinId: 's', skuId: 'k', itemName: 'Milk', quantity: 1, discountedFinalPrice: 28 }], billBreakdown: { lineItems: [{ label: 'Surge fee', value: '₹12' }], toPay: { label: 'To Pay', value: '₹92.00' } }, reducedQuantityItems: [{ itemName: 'Milk', requestedQuantity: 9, cappedQuantity: 1 }] });
    expect(c.bill).toEqual({ lines: [{ label: 'Surge fee', value: '₹12', paise: 1200 }], toPayPaise: 9200 });
    expect(c.notices).toEqual(['Milk: only 1 of 9 available.']);
  });
  it('offers one day of tables, not in the past, with the ids of a free deal only', () => {
    const at = (iso: string) => Date.parse(iso) / 1000;
    const slot = (slotId: number, iso: string, deals: object[]) => ({ slotId, displayTime: String(slotId), reservationTime: at(iso), availableInventory: 4, deals });
    const free = { itemId: 'r-1', ticketId: '1', slotId: 5, title: 'Free', isFree: true, bookingPrice: 0 }; const paid = { itemId: 'r-2', ticketId: '2', slotId: 5, title: '50% off', isFree: false, bookingPrice: 99 };
    const slots = [slot(1, '2027-01-05T12:00:00+05:30', [free]), slot(2, '2027-01-05T20:00:00+05:30', [paid, free]), slot(3, '2027-01-05T21:00:00+05:30', [paid]), slot(4, '2027-01-05T22:00:00+05:30', [{ ...free, soldOut: true }]), slot(5, '2027-01-06T20:00:00+05:30', [free])];
    const r = v.dineoutSlots({ slots }, '2027-01-05', Date.parse('2027-01-05T13:00:00+05:30'));
    expect(r.map((s) => [s.time, s.free, s.deal])).toEqual([['2', true, null], ['3', false, '50% off']]);
    expect(r[0].booking).toEqual({ slotId: 5, itemId: 'r-1', reservationTime: slots[1].reservationTime });
    expect(r[1].booking).toBeNull();
  });
});
