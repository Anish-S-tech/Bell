/**
 * In-memory Postgres (PGlite) for test runs, on PGLITE_PORT (default 5544) so it never
 * clashes with `npm run db:local` on 5433. Data is lost when the process stops.
 * Note: PGlite serves one connection at a time, so it cannot reproduce race conditions.
 */
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';

async function main() {
  const port = Number(process.env.PGLITE_PORT ?? 5544);
  const db = await PGlite.create();
  const server = new PGLiteSocketServer({ db, port, host: '127.0.0.1' });
  await server.start();
  console.log(`PGlite test database on 127.0.0.1:${port}`);
  const stop = async () => { await server.stop(); await db.close(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
main().catch((e) => { console.error(e); process.exit(1); });
