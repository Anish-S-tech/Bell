/**
 * Runs the local Swiggy MCP stand-in (development and tests only; see src/swiggy/stand-in.ts).
 * Reads .env for the shared platform secret, so it signs dispatch events exactly as Bell expects.
 *   BELL_API_URL=http://localhost:3000 npm run swiggy:stand-in
 *   curl -X POST localhost:3901/__dispatch/<bellJobId>/picked_up     (assigned | picked_up | delivered | cancelled)
 */
import 'dotenv/config';
import { startSwiggyStandIn } from '../src/swiggy/stand-in';

startSwiggyStandIn().then((s) => {
  console.log(`Swiggy MCP stand-in on ${s.url} (fake data, never real Swiggy). Start the API with SWIGGY_MCP_URL=${s.url}`);
  const stop = () => s.close().then(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}).catch((e) => { console.error(e); process.exit(1); });
