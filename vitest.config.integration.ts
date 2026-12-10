import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    tsconfigPaths: true,
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['test/integration/**/*.integration-spec.ts'],
    fileParallelism: false,
    coverage: {
      provider: 'v8',
      include: [
        'src/persistence/prisma-report-definition-repository.ts',
        'src/persistence/prisma-report-run-repository.ts',
        'src/persistence/stored-report-run.schema.ts',
      ],
      thresholds: {
        statements: 75,
        branches: 65,
        functions: 75,
        lines: 75,
      },
    },
  },
});
