import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { MenuItem, OrderInput } from '../lib/types';

/** What the cart remembers about a dish, so it can render without refetching the run. */
export type CartDish = Pick<MenuItem, 'id' | 'name' | 'pricePaise' | 'category' | 'temperature' | 'kitchenId' | 'kitchenName' | 'kitchenType'>;

export interface Cart {
  runId: string | null;
  runName: string | null;
  items: Record<string, number>;
  dishes: Record<string, CartDish>;
  pointId: string | null;
  shareCode: string | null;
  useCredits: boolean;
  /** Canteen runs with pickup slots: the slot the student picked (null: the earliest with space). */
  slotAt: string | null;
}
const EMPTY: Cart = { runId: null, runName: null, items: {}, dishes: {}, pointId: null, shareCode: null, useCredits: true, slotAt: null };
const KEY = 'bell.cart';

/** Why a dish can't simply be added: it's from another run, or another main kitchen. */
export type Conflict = null | { kind: 'run' | 'kitchen'; current: string };

interface CartApi {
  cart: Cart;
  count: number;
  foodPaise: number;
  qty: (id: string) => number;
  conflictFor: (runId: string, dish: CartDish) => Conflict;
  add: (run: { id: string; name: string }, dish: CartDish, opts?: { replace?: boolean; shareCode?: string | null }) => void;
  remove: (id: string) => void;
  setPoint: (id: string | null) => void;
  setShareCode: (code: string | null) => void;
  setUseCredits: (v: boolean) => void;
  setSlot: (at: string | null) => void;
  clear: () => void;
  orderInput: () => OrderInput | null;
}
const Ctx = createContext<CartApi | null>(null);

function load(): Cart {
  try { return { ...EMPTY, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }; } catch { return EMPTY; }
}

export function CartProvider({ children }: { children: ReactNode }) {
  const [cart, setCart] = useState<Cart>(load);
  useEffect(() => { try { localStorage.setItem(KEY, JSON.stringify(cart)); } catch { /* ignore */ } }, [cart]);

  const count = Object.values(cart.items).reduce((a, b) => a + b, 0);
  const foodPaise = Object.entries(cart.items).reduce((s, [id, n]) => s + (cart.dishes[id]?.pricePaise ?? 0) * n, 0);

  const conflictFor = useCallback((runId: string, dish: CartDish): Conflict => {
    if (!count) return null;
    if (cart.runId && cart.runId !== runId) return { kind: 'run', current: cart.runName ?? 'another run' };
    if (dish.kitchenType === 'instamart') return null;
    const main = Object.keys(cart.items).map((id) => cart.dishes[id]).find((d) => d && d.kitchenType !== 'instamart');
    if (main && main.kitchenId !== dish.kitchenId) return { kind: 'kitchen', current: main.kitchenName };
    return null;
  }, [cart, count]);

  const add: CartApi['add'] = useCallback((run, dish, opts) => setCart((c) => {
    const base = opts?.replace || (c.runId && c.runId !== run.id)
      ? { ...EMPTY, useCredits: c.useCredits, pointId: c.runId === run.id ? c.pointId : null }
      : c;
    const n = Math.min(10, (base.items[dish.id] ?? 0) + 1);
    return {
      ...base, runId: run.id, runName: run.name,
      shareCode: opts?.shareCode !== undefined ? opts.shareCode : base.shareCode,
      items: { ...base.items, [dish.id]: n }, dishes: { ...base.dishes, [dish.id]: dish },
    };
  }), []);

  const remove = useCallback((id: string) => setCart((c) => {
    const n = (c.items[id] ?? 0) - 1;
    const items = { ...c.items };
    if (n > 0) items[id] = n; else delete items[id];
    return Object.keys(items).length ? { ...c, items } : { ...EMPTY, useCredits: c.useCredits };
  }), []);

  const value = useMemo<CartApi>(() => ({
    cart, count, foodPaise, conflictFor, add, remove,
    qty: (id) => cart.items[id] ?? 0,
    setPoint: (pointId) => setCart((c) => ({ ...c, pointId })),
    setShareCode: (shareCode) => setCart((c) => ({ ...c, shareCode })),
    setUseCredits: (useCredits) => setCart((c) => ({ ...c, useCredits })),
    setSlot: (slotAt) => setCart((c) => ({ ...c, slotAt })),
    clear: () => setCart((c) => ({ ...EMPTY, useCredits: c.useCredits })),
    orderInput: () => cart.runId && count ? {
      runId: cart.runId,
      ...(cart.shareCode ? { shareLinkCode: cart.shareCode } : cart.pointId ? { handoverPointId: cart.pointId } : {}),
      items: Object.entries(cart.items).map(([menuItemId, quantity]) => ({ menuItemId, quantity })),
      useCredits: cart.useCredits,
      ...(cart.slotAt ? { slotAt: cart.slotAt } : {}),
    } : null,
  }), [cart, count, foodPaise, conflictFor, add, remove]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** The cart's main (non-Instamart) kitchen, if any. */
export function mainKitchenOf(cart: Cart): string | undefined {
  return Object.keys(cart.items).map((id) => cart.dishes[id]).find((d) => d && d.kitchenType !== 'instamart')?.kitchenId;
}

/**
 * Picks a pickup point that can take this order. Canteen shelves and restaurant counters
 * (points with a kitchenId) hand over only their own kitchen's food, so when the order's
 * kitchen has its own counter, that counter is used.
 */
export function pickPoint<P extends { id: string; kitchenId: string | null }>(
  points: P[], mainKitchenId: string | undefined, ...preferred: (string | null | undefined)[]
): string | undefined {
  const fits = (p: P) => !p.kitchenId || !mainKitchenId || p.kitchenId === mainKitchenId;
  const usable = points.filter(fits);
  const own = mainKitchenId ? usable.find((p) => p.kitchenId === mainKitchenId) : undefined;
  for (const id of preferred) {
    const p = usable.find((x) => x.id === id);
    if (p && (!own || p.kitchenId)) return p.id; // a kitchen's own counter beats a generic point
  }
  return own?.id ?? usable[0]?.id ?? points[0]?.id;
}

export function useCart() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useCart outside CartProvider');
  return v;
}
