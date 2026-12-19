import 'dotenv/config';
import { Pool, types } from 'pg';
import { drizzle, NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as schema from './schema';

// Return DATE columns as 'YYYY-MM-DD' text, not a Date shifted by the server's timezone.
types.setTypeParser(1082, (v) => v);

export type Db = NodePgDatabase<typeof schema>;
/** A database handle or an open transaction; services accept either. */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0] | Db;

export function createPool(): Pool {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set. Copy .env.example to .env and fill it in.');
  return new Pool({
    connectionString: url,
    // PGlite (used for local testing) accepts only one connection at a time.
    max: Number(process.env.DB_POOL_MAX ?? (url.includes(':5433/') ? 1 : 10)),
  });
}

export function createDb(pool: Pool): Db {
  return drizzle(pool, { schema });
}
