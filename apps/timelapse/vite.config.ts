import adapter from '@sveltejs/adapter-cloudflare'
import { sveltekit } from '@sveltejs/kit/vite'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [sveltekit({ adapter: adapter() })],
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
