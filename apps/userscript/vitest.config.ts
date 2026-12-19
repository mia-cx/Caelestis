import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const module = (path: string): string => fileURLToPath(new URL(path, import.meta.url))

export default defineConfig({
  resolve: {
    // The build plugin's virtual modules. Tests read the package's own binary and run Ditherette
    // in-process on the CPU, as a page without workers or WebGPU would.
    alias: {
      'ditherette:wasm': module('./test/ditherette-wasm.ts'),
      'ditherette:worker': module('./test/ditherette-no-worker.ts'),
      // No worker bundles in tests: the capture planner runs inline.
      'worker:capture-planner': module('./test/ditherette-no-worker.ts'),
    },
  },
  test: {
    environment: 'happy-dom',
    server: {
      deps: {
        external: [
          // Node 22's experimental node:sqlite is absent from builtinModules.
          /\/backend\/dist\//,
          // The compiled catalog is plain ESM and can skip Vitest's transforms.
          /\/packages\/i18n\/dist\//,
        ],
      },
    },
    include: ['test/**/*.test.ts', 'src/**/*.test.ts'],
    setupFiles: ['./test/setup.ts'],
    restoreMocks: true,
    clearMocks: true,
    unstubGlobals: true,
  },
})
