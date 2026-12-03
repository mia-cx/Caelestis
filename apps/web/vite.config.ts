import adapter from '@sveltejs/adapter-static'
import { sveltekit } from '@sveltejs/kit/vite'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [
    tailwindcss(),
    sveltekit({
      // Every page prerenders. src/worker.ts serves the build and its redirects.
      adapter: adapter({ pages: 'build', assets: 'build', fallback: '404.html', strict: true }),
      prerender: {
        // The docs and dashboard are other Workers on this host, so the crawler cannot reach them.
        handleHttpError: ({ path, message }) => {
          if (!/^\/(docs|frontend)\//.test(path)) throw new Error(message)
        },
      },
    }),
  ],
})
