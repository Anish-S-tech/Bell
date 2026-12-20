/**
 * Paying for and placing an order that sits in the person's own Swiggy cart (Food) or Instamart
 * cart. Only when ordering is switched on (flags.ts), and only after they confirmed Swiggy's
 * exact total.
 *
 *  - Payment methods are the ones Swiggy offers for that cart. Cash and Swiggy Money place the
 *    order at once. UPI opens Swiggy's own payment page; Bell then asks Swiggy whether it was
 *    paid (check_payment_status) and finishes the order (confirm_order). Bell never sees or
 *    asks for payment details.
 *  - Swiggy does not de-duplicate orders, so an order is sent once. If no clear answer comes
 *    back, Bell looks for it among the active orders, and otherwise says it does not know.
 *  - What Swiggy needs to finish a UPI payment travels with the app as `paymentRef`, encrypted
 *    and tied to the person, so a restart in the middle of a payment loses nothing.
 *
 * Bell keeps one audit line per order: who, Swiggy's order id, the amount and how it was paid.
 */
import { Inject, Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client';
import { auditLogs } from '../db/schema';
import { DB } from '../common/tokens';
import { bad, conflict } from '../common/errors';
import { SwiggyAuth } from './swiggy-auth';
import { SwiggyNoAnswer, SwiggyRefused } from './swiggy-mcp';
import { SwiggyService } from './swiggy.service';
import { InstamartService } from './instamart.service';
import { FOOD_CART_CAP_PAISE } from './flags';
import { checkArgs, confirmArgs, payArgs, paymentState, payMethods, placement, type PayMethod, type PaymentState, type PendingPayment, type SwiggyStore } from './views';

const ORDER_TOOL = { food: 'place_food_order', im: 'checkout' } as const;
const ACTION = { food: 'swiggy_order_placed', im: 'swiggy_instamart_order_placed' } as const;

interface OrderRequest { addressId: string; paymentMethod: string; expectedToPayPaise: number; confirmDuplicate?: boolean }
export interface Placed { orderId: string; state: 'placed' | 'awaiting_payment'; paymentUrl: string | null; toPayPaise: number | null; message: string | null; paymentRef: string | null; pollMs: number | null }

@Injectable()
export class SwiggyCheckoutService {
  private placing = new Set<string>();
  private checking = new Map<string, Promise<{ orderId: string; state: PaymentState }>>();

  constructor(@Inject(DB) private db: Db, private auth: SwiggyAuth, private swiggy: SwiggyService, private im: InstamartService) {}

  async paymentOptions(userId: string, store: SwiggyStore, addressId: string): Promise<{ methods: PayMethod[] }> {
    this.swiggy.limit(userId);
    return { methods: payMethods(await this.swiggy.call(userId, store, 'get_payment_options', store === 'food' ? { addressId } : {})) };
  }

  /** The cart and bill as they are now. */
  private async bill(userId: string, store: SwiggyStore, addressId: string) {
    if (store === 'im') {
      const cart = await this.im.cart(userId);
      return { cart, empty: !cart.items.length, toPayPaise: cart.bill.toPayPaise };
    }
    const cart = await this.swiggy.cart(userId, addressId);
    return { cart, empty: cart.empty, toPayPaise: cart.pricing.toPayPaise };
  }
  private async activeIds(userId: string, store: SwiggyStore): Promise<string[] | null> {
    try { return (store === 'food' ? await this.swiggy.activeOrders(userId) : await this.im.orders(userId)).orders.map((o) => o.orderId); } catch { return null; }
  }

  /** Places what is in the cart, after the person confirmed the amount. */
  async place(userId: string, store: SwiggyStore, b: OrderRequest): Promise<Placed> {
    this.swiggy.assertOrdering();
    await this.swiggy.assertAddress(userId, b.addressId);
    const k = `${userId}|${store}`;
    if (this.placing.has(k)) throw conflict('swiggy_placing', 'Your order is already on its way to Swiggy.');
    this.placing.add(k);
    try { return await this.swiggy.inTurn(userId, store, () => this.send(userId, store, b)); } finally { this.placing.delete(k); }
  }

  private async send(userId: string, store: SwiggyStore, b: OrderRequest): Promise<Placed> {
    const { cart, empty, toPayPaise } = await this.bill(userId, store, b.addressId);
    if (empty) throw conflict('swiggy_cart_empty', store === 'im' ? 'Your Instamart cart is empty.' : 'Your Swiggy cart is empty.');
    // The person agreed to one amount. If Swiggy's price moved since, ask again.
    if (toPayPaise !== b.expectedToPayPaise) throw conflict('swiggy_price_changed', 'Swiggy\'s total changed. Check the new amount.', { cart });
    if (store === 'food' && toPayPaise > FOOD_CART_CAP_PAISE) throw conflict('swiggy_cart_too_big', `Swiggy lets apps like Bell order up to ₹${FOOD_CART_CAP_PAISE / 100}. Pay for this one in the Swiggy app.`);
    const { methods } = await this.paymentOptions(userId, store, b.addressId);
    const method = methods.find((m) => m.id === b.paymentMethod);
    if (!method) throw bad('swiggy_payment_method', 'That payment method is not offered for this order.');

    const before = await this.activeIds(userId, store);
    this.swiggy.limit(userId);
    let answer: any;
    try {
      answer = await this.swiggy.call(userId, store, ORDER_TOOL[store], { addressId: b.addressId, ...payArgs(method), ...(store === 'im' && b.confirmDuplicate ? { confirmDuplicate: true } : {}) });
    } catch (e) {
      // Instamart alone spots a likely double order, and says when asking again is allowed.
      if (e instanceof SwiggyRefused && store === 'im' && /confirmDuplicate/i.test(e.message)) {
        throw conflict('swiggy_duplicate', 'You placed the same Instamart order a moment ago. Order it again?');
      }
      if (!(e instanceof SwiggyNoAnswer)) throw e;
      answer = await this.lookFor(userId, store, method, before);
    }
    const p = placement(store, answer ?? {}, toPayPaise);
    if (!p) {
      await this.audit(userId, 'swiggy_order_unconfirmed', { store, toPayPaise, paymentMethod: method.kind });
      throw conflict('swiggy_outcome_unknown', 'Swiggy did not say whether the order went through. Check your orders in the Swiggy app before trying again.');
    }
    if (p.state === 'placed') await this.audit(userId, ACTION[store], { swiggyOrderId: p.orderId, ...(p.orderIds.length > 1 ? { swiggyOrderIds: p.orderIds } : {}), toPayPaise: p.toPayPaise, paymentMethod: method.kind });
    return {
      orderId: p.orderId, state: p.state, paymentUrl: p.paymentUrl, toPayPaise: p.toPayPaise, message: p.message,
      paymentRef: p.pending ? this.auth.seal(JSON.stringify({ u: userId, ...p.pending })) : null, pollMs: p.pending?.pollMs ?? null,
    };
  }

  /** The answer was lost: one new active order is this one. (A UPI order waiting for payment cannot be found this way.) */
  private async lookFor(userId: string, store: SwiggyStore, method: PayMethod, before: string[] | null) {
    if (!before || method.kind === 'upi_app' || method.kind === 'upi_qr') return null;
    await new Promise((r) => setTimeout(r, 1_500));
    const fresh = (await this.activeIds(userId, store))?.filter((id) => !before.includes(id));
    return fresh?.length === 1 ? { orderId: fresh[0] } : null;
  }

  /** Asks Swiggy about a UPI payment and finishes the order once it is paid. One question at a time per order. */
  async paymentStatus(userId: string, orderId: string, paymentRef: string): Promise<{ orderId: string; state: PaymentState }> {
    const wrong = () => bad('payment_ref', 'This payment cannot be checked here. See your orders in the Swiggy app.');
    let p: PendingPayment & { u: string };
    try { p = JSON.parse(this.auth.open(paymentRef)); } catch { throw wrong(); }
    if (p.u !== userId || p.orderId !== orderId) throw wrong();
    const k = `${userId}|${orderId}`;
    const running = this.checking.get(k);
    if (running) return running;
    const asked = this.check(userId, p).then((state) => ({ orderId, state })).finally(() => this.checking.delete(k));
    this.checking.set(k, asked);
    return asked;
  }

  private async check(userId: string, p: PendingPayment): Promise<PaymentState> {
    this.swiggy.limit(userId);
    const late = Date.now() > p.until;
    let state = paymentState(await this.swiggy.call(userId, p.store, 'check_payment_status', checkArgs(p)));
    // Paid but not finished yet, or out of time: confirm_order settles it either way.
    if (state === 'paid' || (state === 'awaiting_payment' && late)) {
      const paid = state === 'paid';
      const r = String((await this.swiggy.call(userId, p.store, 'confirm_order', confirmArgs(p))).result ?? '').toLowerCase();
      state = r === 'success' ? 'placed' : r === 'failed' ? (paid ? 'unknown' : 'payment_failed') : late ? 'unknown' : 'awaiting_payment';
    }
    if (state === 'placed') await this.auditOnce(userId, ACTION[p.store], { swiggyOrderId: p.orderId, toPayPaise: p.toPayPaise, paymentMethod: 'upi' });
    return state as PaymentState;
  }

  private async audit(userId: string, action: string, after: Record<string, unknown>) {
    await this.db.insert(auditLogs).values({ actorUserId: userId, action, entityType: 'user', entityId: userId, after });
  }
  private async auditOnce(userId: string, action: string, after: { swiggyOrderId: string } & Record<string, unknown>) {
    const [have] = await this.db.select({ id: auditLogs.id }).from(auditLogs)
      .where(and(eq(auditLogs.action, action), eq(auditLogs.actorUserId, userId), sql`${auditLogs.after}->>'swiggyOrderId' = ${after.swiggyOrderId}`)).limit(1);
    if (!have) await this.audit(userId, action, after);
  }
}
