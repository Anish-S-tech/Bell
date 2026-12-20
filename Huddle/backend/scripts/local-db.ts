/**
 * In-memory Postgres (PGlite) on port 5433, for trying the backend without installing
 * Postgres. Data is lost when this process stops. Point DATABASE_URL at
 * postgres://postgres:postgres@localhost:5433/postgres to use it.
 */
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';

async function main() {
  const db = await PGlite.create();
  // Several clients at once (the API, the seed, the tests); PGlite still runs one query at a time.
  const server = new PGLiteSocketServer({ db, port: 5433, host: '127.0.0.1', maxConnections: 32 });
  await server.start();
  console.log('PGlite listening on 127.0.0.1:5433 (in memory). Ctrl+C to stop.');
  const stop = async () => { await server.stop(); await db.close(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
main().catch((e) => { console.error(e); process.exit(1); });
