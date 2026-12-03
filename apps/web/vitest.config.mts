import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./vitest.setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    passWithNoTests: true,
    // Guia §7.5. O padrão do Vitest (núcleos - 1) sobe 11 workers jsdom na máquina de
    // desenvolvimento: a suíte não termina antes e cada teste fica várias vezes mais lento.
    // O teto de 3 não altera máquinas com até 4 núcleos.
    maxWorkers: Math.max(1, Math.min(3, availableParallelism() - 1)),
    // Folga para carga de fora do Vitest (o `pnpm test` da raiz roda o Jest da API junto):
    // o primeiro render de cada arquivo, a frio, é o que estoura.
    testTimeout: 15_000,
  },
});
