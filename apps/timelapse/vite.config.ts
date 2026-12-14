import { existsSync, readdirSync } from 'node:fs'
import adapter from '@sveltejs/adapter-cloudflare'
import { sveltekit } from '@sveltejs/kit/vite'
import { defineConfig } from 'vite'

/** Where `pnpm player` builds the player: one folder, named by its content's hash. */
const PLAYER = 'static/player'
const [build = ''] = existsSync(PLAYER) ? readdirSync(PLAYER) : []

export default defineConfig({
  plugins: [sveltekit({ adapter: adapter() })],
  define: { __PLAYER__: JSON.stringify(`/player/${build}`) },
  // Dev reads the CDN through this proxy, so any host the dev server is opened on works
  // without a CORS rule for it.
  server: {
    proxy: {
      '/cdn': {
        target: 'https://cdn.caelest.is',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/cdn/, ''),
      },
    },
  },
})
