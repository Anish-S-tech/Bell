/**
 * Bell next to Swiggy, dish by dish (doc.txt 1 and 2):
 *
 *  - compareRun: each dish on a run with the same dish's live Swiggy price. Kitchens that ops
 *    linked to their Swiggy restaurant are read from that restaurant's menu (get_restaurant_menu);
 *    other restaurant kitchens are looked up by dish name (search_menu). Matching is by name,
 *    with no AI (match.ts). Shown at that moment only; menus are never copied into Bell.
 *
 *  - savings: the student's Bell cart against the same dishes in their own Swiggy cart. Bell
 *    fills the Swiggy cart, reads Swiggy's real bill (item total, delivery, taxes), then empties
 *    it again (flush_food_cart). It only does this when their Swiggy cart is empty, so it never
 *    loses anything they put there. It never orders.
 */
import { Inject, Injectable } from '@nestjs/common';
import { inArray } from 'drizzle-orm';
import type { Db } from '../db/client';
import { kitchens } from '../db/schema';
import { DB } from '../common/tokens';
import { CatalogService } from '../services/catalog.service';
import { OrdersService } from '../services/orders.service';
import { SwiggyService } from './swiggy.service';
import { bestDish } from './match';
import type { SwiggyMenuItem } from './views';

const CACHE_MS = 2 * 60_000;
/** search_menu calls per comparison, at most (Swiggy rate limits; the screen needs only a few). */
const MAX_SEARCHES = 6;

export interface DishOnSwiggy { restaurantId: string; restaurantName: string; itemId: string; name: string; pricePaise: number | null; inStock: boolean; customisable: boolean }

@Injectable()
export class SwiggyCompareService {
  private cache = new Map<string, { at: number; value: Awaited<ReturnType<SwiggyCompareService['build']>> }>();

  constructor(@Inject(DB) private db: Db, private swiggy: SwiggyService, private catalog: CatalogService, private orders: OrdersService) {}

  async compareRun(userId: string, runId: string, addressId: string) {
    const key = `${userId}|${runId}|${addressId}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
    await this.swiggy.assertAddress(userId, addressId);
    const value = await this.build(userId, runId, addressId);
    this.cache.set(key, { at: Date.now(), value });
    for (const [k, v] of this.cache) if (Date.now() - v.at > CACHE_MS) this.cache.delete(k);
    return value;
  }

  private async build(userId: string, runId: string, addressId: string) {
    const run = await this.catalog.runDetail(runId);
    const dishes = run.menu.filter((m) => m.kitchenType === 'restaurant');
    const kitchenIds = [...new Set(dishes.map((d) => d.kitchenId))];
    const linked = new Map((kitchenIds.length ? await this.db.select({ id: kitchens.id, swiggyId: kitchens.swiggyRestaurantId }).from(kitchens).where(inArray(kitchens.id, kitchenIds)) : [])
      .filter((k) => k.swiggyId).map((k) => [k.id, k.swiggyId!]));

    const menus = new Map<string, { name: string; isOpen: boolean; dishes: SwiggyMenuItem[]; complete: boolean }>();
    for (const swiggyId of new Set(linked.values())) {
      const m = await this.swiggy.allDishes(userId, swiggyId, { addressId });
      menus.set(swiggyId, { name: m.restaurant.name, isOpen: m.restaurant.isOpen, dishes: m.dishes, complete: m.complete });
    }

    let searches = 0;
    const out: { menuItemId: string; name: string; kitchenName: string; bellPricePaise: number; swiggy: DishOnSwiggy | null; source: 'same_kitchen' | 'search' | null }[] = [];
    for (const dish of dishes) {
      const swiggyId = linked.get(dish.kitchenId);
      let match: DishOnSwiggy | null = null;
      let source: 'same_kitchen' | 'search' | null = null;
      if (swiggyId) {
        const m = menus.get(swiggyId)!;
        let best: SwiggyMenuItem | null = m.isOpen ? bestDish(dish.name, m.dishes) : null;
        // Swiggy lists only part of a long menu: ask that restaurant for the dish by name.
        if (!best && m.isOpen && !m.complete && searches < MAX_SEARCHES) {
          searches++;
          const found = await this.swiggy.searchDishes(userId, addressId, dish.name, { restaurantId: swiggyId }).catch(() => []);
          best = bestDish(dish.name, found.filter((f) => f.restaurant.id === swiggyId));
        }
        if (best) { match = { restaurantId: swiggyId, restaurantName: m.name, itemId: best.id, name: best.name, pricePaise: best.pricePaise, inStock: best.inStock, customisable: best.customisable }; source = 'same_kitchen'; }
      } else if (searches < MAX_SEARCHES) {
        searches++;
        const found = await this.swiggy.searchDishes(userId, addressId, dish.name).catch(() => []);
        const best = bestDish(dish.name, found.filter((f) => f.inStock));
        if (best) { match = { restaurantId: best.restaurant.id, restaurantName: best.restaurant.name, itemId: best.id, name: best.name, pricePaise: best.pricePaise, inStock: best.inStock, customisable: best.customisable }; source = 'search'; }
      }
      out.push({ menuItemId: dish.id, name: dish.name, kitchenName: dish.kitchenName, bellPricePaise: dish.pricePaise, swiggy: match, source });
    }
    return { runId, dishes: out, checkedAt: new Date().toISOString() };
  }

  /**
   * The student's Bell order against the same dishes on Swiggy, with Swiggy's real fees.
   * Only dishes found at one Swiggy restaurant can share a Swiggy cart; the rest are listed.
   */
  async savings(userId: string, b: { runId: string; addressId: string; handoverPointId?: string; items: { menuItemId: string; quantity: number }[] }) {
    const cmp = await this.compareRun(userId, b.runId, b.addressId);
    const wanted = b.items.map((i) => ({ ...i, dish: cmp.dishes.find((d) => d.menuItemId === i.menuItemId) }));
    // One Swiggy cart holds one restaurant: take the restaurant that has most of the order.
    const byRestaurant = new Map<string, number>();
    for (const w of wanted) if (w.dish?.swiggy && w.dish.swiggy.inStock && !w.dish.swiggy.customisable) byRestaurant.set(w.dish.swiggy.restaurantId, (byRestaurant.get(w.dish.swiggy.restaurantId) ?? 0) + w.quantity);
    const restaurantId = [...byRestaurant].sort((x, y) => y[1] - x[1])[0]?.[0];
    const matched = wanted.filter((w) => w.dish?.swiggy && w.dish.swiggy.restaurantId === restaurantId && w.dish.swiggy.inStock && !w.dish.swiggy.customisable);
    const unmatched = wanted.filter((w) => !matched.includes(w)).map((w) => w.dish?.name ?? 'An item');
    if (!restaurantId || !matched.length) return { comparable: false as const, reason: 'These dishes are not on Swiggy near you, so there is nothing to compare.', unmatched };

    // Bell's price for exactly the matched dishes, with Bell's own fee rules.
    const bell = await this.orders.quote(userId, { runId: b.runId, handoverPointId: b.handoverPointId, items: matched.map((m) => ({ menuItemId: m.menuItemId, quantity: m.quantity })) });

    const restaurantName = matched[0].dish!.swiggy!.restaurantName;
    const swiggyBill = await this.swiggy.inTurn(userId, 'food', async () => {
      this.swiggy.limit(userId, 4);
      const existing = await this.swiggy.cartOrNull(userId, b.addressId);
      if (existing && !existing.empty) return null;
      try {
        return await this.swiggy.setCart(userId, { addressId: b.addressId, restaurantId, restaurantName, items: matched.map((m) => ({ menuItemId: m.dish!.swiggy!.itemId, quantity: m.quantity })) });
      } finally {
        // Leave the student's Swiggy cart as Bell found it: empty.
        await this.swiggy.emptyCart(userId).catch(() => undefined);
      }
    });
    if (!swiggyBill) return { comparable: false as const, reason: 'Your Swiggy cart has items in it, and Bell will not touch them. Empty it in Swiggy to compare.', unmatched };
    const toPay = swiggyBill.pricing.toPayPaise;
    return {
      comparable: true as const,
      restaurantName: swiggyBill.restaurant?.name ?? restaurantName,
      bell: { foodPaise: bell.foodPaise, feePaise: bell.feePaise, totalPaise: bell.foodPaise + bell.feePaise },
      swiggy: swiggyBill.pricing,
      savePaise: toPay != null ? toPay - (bell.foodPaise + bell.feePaise) : null,
      lines: matched.map((m) => ({ name: m.dish!.name, quantity: m.quantity, bellPaise: m.dish!.bellPricePaise * m.quantity, swiggyPaise: m.dish!.swiggy!.pricePaise != null ? m.dish!.swiggy!.pricePaise * m.quantity : null })),
      unmatched,
    };
  }
}
