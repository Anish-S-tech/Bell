/**
 * Instamart top-ups (doc.txt 8): after the night's last run, a student can get noodles, milk or
 * snacks from Instamart in their own Swiggy account, delivered separately by Swiggy. Search and
 * cart go through Swiggy's Instamart MCP (/im); paying is checkout.service.ts.
 */
import { Injectable } from '@nestjs/common';
import { bad, notFound } from '../common/errors';
import { SwiggyService } from './swiggy.service';
import { instamartCart, instamartOrder, instamartProducts, trackView, type InstamartCart } from './views';

@Injectable()
export class InstamartService {
  constructor(private swiggy: SwiggyService) {}

  async search(userId: string, addressId: string, query: string) {
    this.swiggy.limit(userId);
    return { products: instamartProducts(await this.swiggy.call(userId, 'im', 'search_products', { query, addressId })).slice(0, 20) };
  }
  async goTo(userId: string, addressId: string) {
    this.swiggy.limit(userId);
    return { products: instamartProducts(await this.swiggy.call(userId, 'im', 'your_go_to_items', { addressId })).slice(0, 10) };
  }
  async cart(userId: string): Promise<InstamartCart> {
    this.swiggy.limit(userId);
    return instamartCart(await this.swiggy.call(userId, 'im', 'get_cart', {}));
  }
  /**
   * Changes the quantity of the given packs and leaves the rest of the cart alone (0 removes one).
   * Swiggy's update_cart takes the whole list, so Bell reads the cart, changes it and sends it back.
   */
  async update(userId: string, addressId: string, changes: { spinId: string; skuId?: string; quantity: number }[]): Promise<InstamartCart> {
    return this.swiggy.inTurn(userId, 'im', async () => {
      const have = await this.cart(userId);
      const want = new Map(have.items.map((i) => [i.spinId, { spinId: i.spinId, skuId: i.skuId, quantity: i.quantity }]));
      for (const c of changes) {
        const skuId = c.skuId ?? want.get(c.spinId)?.skuId;
        if (c.quantity === 0) want.delete(c.spinId);
        else if (!skuId) throw bad('swiggy_item', 'Pick the item from the Instamart list again.');
        else want.set(c.spinId, { spinId: c.spinId, skuId, quantity: c.quantity });
      }
      this.swiggy.limit(userId);
      if (want.size) return instamartCart(await this.swiggy.call(userId, 'im', 'update_cart', { selectedAddressId: addressId, items: [...want.values()] }));
      // Swiggy does not take an empty list; emptying the cart has its own tool.
      if (have.items.length) await this.swiggy.call(userId, 'im', 'clear_cart', {});
      return instamartCart({});
    });
  }

  private async read(userId: string, args: { activeOnly: boolean; count: number }) {
    this.swiggy.limit(userId);
    return (((await this.swiggy.call(userId, 'im', 'get_orders', args)).orders ?? []) as any[]).map(instamartOrder);
  }
  async orders(userId: string) {
    return { orders: (await this.read(userId, { activeOnly: true, count: 10 })).filter((o) => o.active).map(({ addressId: _a, ...o }) => o) };
  }
  /** The order, with Swiggy's live arrival time. (track_order wants coordinates, which Swiggy never gives Bell.) */
  async track(userId: string, orderId: string) {
    const o = (await this.read(userId, { activeOnly: false, count: 20 })).find((x) => x.orderId === orderId);
    if (!o) throw notFound('Instamart order');
    let s: unknown = null;
    if (o.active && o.addressId) {
      this.swiggy.limit(userId);
      s = await this.swiggy.call(userId, 'im', 'get_delivery_status', { orderId, addressId: o.addressId }).catch(() => null);
    }
    const t = trackView(orderId, { title: o.statusMessage, orderStatus: o.status, etaText: o.etaMinutes ? `${o.etaMinutes} min` : null }, s);
    return o.active ? t : { ...t, active: false, etaMinutes: null };
  }
}
