import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    maxWorkers: 2,
    projects: [
      { test: { name: 'unit', include: ['tests/unit/**/*.test.ts'] } },
      { test: { name: 'banco', include: ['tests/banco/**/*.test.ts'], testTimeout: 15_000 } },
      {
        test: {
          name: 'integracao',
          include: ['tests/integracao/**/*.test.ts'],
          testTimeout: 20_000,
          hookTimeout: 30_000,
        },
      },
    ],
  },
})
