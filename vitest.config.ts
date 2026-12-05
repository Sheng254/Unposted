import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
      'server-only': path.resolve(__dirname, 'src/test/server-only-stub.ts'),
    },
  },
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    // Each *.db.test.ts boots an in-memory Postgres (PGlite) and runs the migrations: allow for that,
    // and cap parallel workers so memory-constrained machines don't time out.
    hookTimeout: 60_000,
    testTimeout: 30_000,
    maxWorkers: 4,
  },
});
