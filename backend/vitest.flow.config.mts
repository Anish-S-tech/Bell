import { defineConfig } from 'vitest/config';

// End-to-end flows on a simulated clock, straight against the database (no API server).
// Needs a seeded test database with nothing else connected: npm run test:flow.
export default defineConfig({
  test: { include: ['test/flow/**/*.test.ts'], fileParallelism: false, testTimeout: 120_000 },
});
