import adapter from '@sveltejs/adapter-cloudflare'
import { sveltekit } from '@sveltejs/kit/vite'
import { defineConfig } from 'vite'

export default defineConfig({
  // Dev serves the local bucket that `pnpm upload` fills.
  plugins: [sveltekit({ adapter: adapter({ platformProxy: { remoteBindings: false } }) })],
})
