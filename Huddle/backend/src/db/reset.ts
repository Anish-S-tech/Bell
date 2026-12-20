import { createPool } from './client';
import { isDevelopment } from '../common/env';

/** Drops everything in the public and drizzle schemas. Development only. */
async function main() {
  if (!isDevelopment()) throw new Error('Refusing to reset: set NODE_ENV=development to reset a local database.');
  const pool = createPool();
  await pool.query('DROP SCHEMA IF EXISTS drizzle CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await pool.end();
  console.log('Database reset.');
}
main().catch((e) => { console.error(e); process.exit(1); });
