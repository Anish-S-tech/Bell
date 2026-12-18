/**
 * The database for tests that read or write rows directly (MCP, Swiggy client, full flow).
 *
 * These tests insert and delete rows, so they never fall back to DATABASE_URL from .env, which
 * usually points at someone's development database. Set TEST_DATABASE_URL to the database of
 * the API under test, for example the PGlite test database:
 *   TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5544/postgres npm run test:mcp
 */
import { Pool } from 'pg';

export function testDatabaseUrl(): string {
  const url = process.env.TEST_DATABASE_URL?.trim();
  if (!url) {
    throw new Error(
      'Set TEST_DATABASE_URL to the test database of the API under test (e.g. postgres://postgres:postgres@localhost:5544/postgres). '
      + 'These tests write rows, so they do not use DATABASE_URL from .env.',
    );
  }
  return url;
}

/** A pool on the test database. PGlite serves one connection unless started with more. */
export function createTestPool(max = Number(process.env.DB_POOL_MAX ?? 1)): Pool {
  return new Pool({ connectionString: testDatabaseUrl(), max });
}
