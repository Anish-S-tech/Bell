/**
 * Instamart top-ups (Swiggy use 8, backend/README.md): after the night's last run, a student can get noodles, milk or
 * snacks from Instamart in their own Swiggy account, delivered separately by Swiggy. Search,
 * cart and checkout go through Swiggy's Instamart MCP (/im). Checkout only after the student
 * confirms Swiggy's exact total, and only when ordering is switched on (flags.ts).
 */
import { Inject, Injectable } from '@nestjs/common';
import type { Db } from '../db/client';
import { auditLogs } from '../db/schema';
import { DB } from '../common/tokens';
import { bad, conflict } from '../common/errors';
import { SwiggyService, toPaise } from './swiggy.service';

export interface InstamartCart { items: { spinId: string; name: string; quantity: number; totalPaise: number | null }[]; bill: { itemTotalPaise: number | null; deliveryPaise: number | null; handlingPaise: number | null; toPayPaise: number | null }; freeDeliveryAbovePaise: number | null }

@Injectable()
export class InstamartService {
  constructor(@Inject(DB) private db: Db, private swiggy: SwiggyService) {}

  private product(p: any) {
    return {
      spinId: String(p.spinId ?? p.id), name: String(p.name ?? ''), brand: p.brand ?? null, pack: p.quantity ?? p.pack ?? null,
      pricePaise: toPaise(p.price ?? p.offerPrice), mrpPaise: toPaise(p.mrp), inStock: p.inStock !== false,
    };
  }
  private cartView(d: any): InstamartCart {
    const b = d.bill ?? d.pricing ?? {};
    return {
      items: ((d.items ?? []) as any[]).map((i) => ({ spinId: String(i.spinId ?? i.id), name: String(i.name ?? ''), quantity: Number(i.quantity ?? 1), totalPaise: toPaise(i.price ?? i.total) })),
      bill: { itemTotalPaise: toPaise(b.itemTotal ?? b.item_total), deliveryPaise: toPaise(b.deliveryFee ?? b.delivery_charge), handlingPaise: toPaise(b.handlingFee ?? b.handling_charge), toPayPaise: toPaise(b.toPay ?? b.to_pay) },
      freeDeliveryAbovePaise: toPaise(d.freeDeliveryAbove),
    };
  }

  async search(userId: string, addressId: string, query: string) {
    this.swiggy.limit(userId);
    const d = await this.swiggy.call<any>(userId, 'im', 'search_products', { query, addressId });
    return { products: ((d.products ?? []) as any[]).slice(0, 20).map((p) => this.product(p)) };
  }
  async goTo(userId: string, addressId: string) {
    this.swiggy.limit(userId);
    const d = await this.swiggy.call<any>(userId, 'im', 'your_go_to_items', { addressId });
    return { products: ((d.products ?? []) as any[]).slice(0, 10).map((p) => this.product(p)) };
  }
  async cart(userId: string, addressId: string) {
    this.swiggy.limit(userId);
    return this.cartView(await this.swiggy.call<any>(userId, 'im', 'get_cart', { addressId }));
  }
  async update(userId: string, addressId: string, items: { spinId: string; quantity: number }[]) {
    this.swiggy.limit(userId, 2);
    await this.swiggy.call(userId, 'im', 'update_cart', { addressId, items });
    return this.cartView(await this.swiggy.call<any>(userId, 'im', 'get_cart', { addressId }));
  }
  async checkout(userId: string, b: { addressId: string; paymentMethod: string; expectedToPayPaise: number }) {
    this.swiggy.assertOrdering();
    await this.swiggy.assertAddress(userId, b.addressId);
    const cart = await this.cart(userId, b.addressId);
    if (!cart.items.length) throw conflict('swiggy_cart_empty', 'Your Instamart cart is empty.');
    if (cart.bill.toPayPaise !== b.expectedToPayPaise) throw conflict('swiggy_price_changed', 'Instamart\'s total changed. Check the new amount.', { cart });
    const { methods } = await this.swiggy.paymentOptions(userId, 'im', b.addressId);
    if (!methods.some((m) => m.id === b.paymentMethod)) throw bad('swiggy_payment_method', 'That payment method is not offered for this order.');
    this.swiggy.limit(userId);
    const d = await this.swiggy.call<any>(userId, 'im', 'checkout', { addressId: b.addressId, paymentMethod: b.paymentMethod });
    const placed = this.swiggy.placedView(d, cart.bill.toPayPaise);
    await this.db.insert(auditLogs).values({ actorUserId: userId, action: 'swiggy_instamart_order_placed', entityType: 'user', entityId: userId, after: { swiggyOrderId: placed.orderId, toPayPaise: placed.toPayPaise, paymentMethod: b.paymentMethod } });
    return placed;
  }
  async orders(userId: string) {
    this.swiggy.limit(userId);
    const d = await this.swiggy.call<any>(userId, 'im', 'get_orders', { page: 1 });
    return { orders: ((d.orders ?? []) as any[]).map((o) => this.swiggy.orderCard(o)).filter((o) => o.active) };
  }
  async track(userId: string, orderId: string) {
    this.swiggy.limit(userId);
    const t = await this.swiggy.call<any>(userId, 'im', 'track_order', { orderId });
    return this.swiggy.orderCard({ orderId, ...t });
  }
}
