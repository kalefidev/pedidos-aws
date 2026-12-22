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
          include: ['tests/integracao/api.test.ts'],
          testTimeout: 20_000,
          hookTimeout: 30_000,
        },
      },
      {
        // Espera uma mensagem ruim esgotar as tentativas e chegar à DLQ: cerca de 4 minutos.
        test: {
          name: 'eventos',
          include: ['tests/integracao/eventos.test.ts'],
          testTimeout: 400_000,
          hookTimeout: 30_000,
        },
      },
    ],
  },
})
