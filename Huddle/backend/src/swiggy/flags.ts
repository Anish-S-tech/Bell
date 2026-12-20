/**
 * Which Swiggy server Bell talks to, and which money-moving Swiggy features are switched on.
 *
 *  - stand-in: SWIGGY_MCP_URL on localhost (npm run swiggy:stand-in). Pretend data, no money.
 *  - staging:  Swiggy's staging host (test data; Swiggy says it never places real orders).
 *  - production: mcp.swiggy.com. Real orders and real money.
 *
 * Placing orders (a student's backup order, Instamart checkout, Dineout bookings) is on by
 * default only off production. On production it stays off until SWIGGY_ORDERING=on is set,
 * which should happen only after Swiggy approves production access. (Bell's own batches never
 * go through Swiggy's MCP: they are dispatch jobs on the platform API.)
 */
import { swiggyBase } from './swiggy-auth';

export type SwiggyEnvironment = 'off' | 'stand-in' | 'staging' | 'production';

export function swiggyEnvironment(): SwiggyEnvironment {
  const b = swiggyBase();
  if (!b) return 'off';
  if (['localhost', '127.0.0.1', '[::1]'].includes(b.hostname)) return 'stand-in';
  if (/(^|[.-])(staging|stage|sandbox|uat)([.-]|$)/i.test(b.hostname) || process.env.SWIGGY_ENV === 'staging') return 'staging';
  return 'production';
}

const flag = (name: string, defaultOn: boolean) => {
  const v = process.env[name]?.trim().toLowerCase();
  if (v === 'on' || v === 'true' || v === '1') return true;
  if (v === 'off' || v === 'false' || v === '0') return false;
  return defaultOn;
};

/** Students may place orders, check out Instamart and book tables in their own Swiggy account. */
export const swiggyOrdering = () => swiggyEnvironment() !== 'off' && flag('SWIGGY_ORDERING', swiggyEnvironment() !== 'production');

/** Swiggy Builders Club: a Food order placed through MCP may cost at most this much. */
export const FOOD_CART_CAP_PAISE = 100_000;
