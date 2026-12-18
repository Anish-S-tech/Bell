/** Runs the local Swiggy MCP stand-in (development and tests only; see src/swiggy/stand-in.ts). */
import { startSwiggyStandIn } from '../src/swiggy/stand-in';

startSwiggyStandIn().then((s) => {
  console.log(`Swiggy MCP stand-in on ${s.url} (fake data, never real Swiggy). Start the API with SWIGGY_MCP_URL=${s.url}`);
  const stop = () => s.close().then(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}).catch((e) => { console.error(e); process.exit(1); });
