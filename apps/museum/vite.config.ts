import { existsSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import adapter from '@sveltejs/adapter-cloudflare'
import { sveltekit } from '@sveltejs/kit/vite'
import { defineConfig } from 'vite'

/** Where `pnpm player` builds the player: one folder, named by its content's hash. */
const PLAYER = 'static/player'
const [build = ''] = existsSync(PLAYER) ? readdirSync(PLAYER) : []

export default defineConfig({
  plugins: [sveltekit({ adapter: adapter({ config: 'wrangler.build.toml' }) })],
  define: { __PLAYER__: JSON.stringify(`/player/${build}`) },
  // Tests run outside workerd, so they get a stub with no bindings.
  resolve: process.env.VITEST
    ? {
        alias: {
          'cloudflare:workers': fileURLToPath(
            new URL('./src/cloudflare-workers.stub.ts', import.meta.url),
          ),
        },
        // Component tests need Svelte's client entry point rather than its SSR default.
        conditions: ['browser'],
      }
    : undefined,
  // The measuring worker loads the player and the MP4 encoder as it needs them.
  worker: { format: 'es' },
  // Dev reads the CDN through this proxy, so any host the dev server is opened on works
  // without a CORS rule for it.
  server: {
    proxy: {
      '/cdn': {
        target: 'https://cdn.wplace.museum',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/cdn/, ''),
      },
    },
  },
})
