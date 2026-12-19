/** Run one SQL statement and print the rows: npm run sql -- "select ..." */
import 'dotenv/config';
import { createPool } from '../src/db/client';
async function main() {
  const pool = createPool();
  const q = process.argv.slice(2).join(' ');
  const r = await pool.query(q);
  console.table(r.rows);
  await pool.end();
}
main();
