import { defineConfig } from 'vitest/config';

// test/flow needs the database to itself; it has its own config: npm run test:flow.
export default defineConfig({
  test: { include: ['test/**/*.test.ts'], exclude: ['test/flow/**', 'node_modules/**'], fileParallelism: false, testTimeout: 30_000 },
});
