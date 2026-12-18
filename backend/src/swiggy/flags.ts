/**
 * Which Swiggy server Bell talks to, and which money-moving Swiggy features are switched on.
 *
 *  - stand-in: SWIGGY_MCP_URL on localhost (npm run swiggy:stand-in). Pretend data, no money.
 *  - staging:  Swiggy's staging host (test data; Swiggy says it never places real orders).
 *  - production: mcp.swiggy.com. Real orders and real money.
 *
 * Placing orders (a student's backup order, Instamart checkout, Dineout bookings) and Bell's
 * own batch order are on by default only off production. On production they stay off until
 * SWIGGY_ORDERING=on / SWIGGY_BATCH_ORDERS=on is set, which should happen only after Swiggy
 * approves production access (and, for batch orders, gives written permission).
 */
import { swiggyBase } from './swiggy-auth';

export type SwiggyEnvironment = 'off' | 'stand-in' | 'staging' | 'production';

/** Swiggy's live MCP host: real orders and real money. Nothing (not even SWIGGY_ENV) makes it count as staging. */
export const SWIGGY_PRODUCTION_HOST = 'mcp.swiggy.com';

export function swiggyEnvironment(): SwiggyEnvironment {
  const b = swiggyBase();
  if (!b) return 'off';
  if (['localhost', '127.0.0.1', '[::1]'].includes(b.hostname)) return 'stand-in';
  if (b.hostname.toLowerCase() === SWIGGY_PRODUCTION_HOST) return 'production';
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
/** Ops may order a whole run batch through Bell's own Swiggy account. Needs Swiggy's written OK. */
export const swiggyBatchOrders = () => swiggyEnvironment() !== 'off' && flag('SWIGGY_BATCH_ORDERS', swiggyEnvironment() !== 'production');
