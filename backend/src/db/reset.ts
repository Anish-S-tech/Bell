import { createPool } from './client';

/** Drops everything in the public and drizzle schemas. Development only. */
async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('Refusing to reset a production database.');
  const pool = createPool();
  await pool.query('DROP SCHEMA IF EXISTS drizzle CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await pool.end();
  console.log('Database reset.');
}
main().catch((e) => { console.error(e); process.exit(1); });
