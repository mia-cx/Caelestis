import { createReadStream, statSync } from 'node:fs'
import { join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'
import { withSvartzHost } from '@svartz/vite/host'
import adapter from '@sveltejs/adapter-static'
import { sveltekit } from '@sveltejs/kit/vite'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig, type Plugin, searchForWorkspaceRoot } from 'vite'
import { resolveArchiveUrl } from './src/lib/archive.js'
import { SKY_CACHE_DIR } from './src/lib/server/sky-cache-dir.js'

/**
 * Serve sky tiles the dev server has already drawn straight from its disk cache, before the
 * request reaches SvelteKit, whose per-request work costs more than reading the file. A tile not
 * drawn yet falls through to the route, which draws and caches it.
 */
const skyTileCache = (): Plugin => ({
  name: 'sky-tile-cache',
  configureServer(server) {
    const root = join(process.cwd(), SKY_CACHE_DIR)
    server.middlewares.use('/sky', (req, res, next) => {
      const path = normalize(join(root, decodeURIComponent((req.url ?? '').split('?')[0] ?? '')))
      if (!path.startsWith(root) || !path.endsWith('.png')) return next()
      try {
        const { size } = statSync(path)
        res.writeHead(200, {
          'content-type': 'image/png',
          'content-length': size,
          'cache-control': 'public, max-age=31536000, immutable',
        })
        createReadStream(path).pipe(res)
      } catch {
        next()
      }
    })
  },
})

/** The origin pages link and share from. Staging builds set `https://staging.caelest.is`. */
const siteUrl = process.env.CAELESTIS_SITE_URL ?? 'https://caelest.is'
/** The archive player origin. Production uses archive.caelest.is; staging builds target staging.archive.caelest.is. */
const archiveUrl = resolveArchiveUrl({
  siteUrl,
  archiveUrl: process.env.CAELESTIS_ARCHIVE_URL,
  cloudflareEnv: process.env.CLOUDFLARE_ENV,
})

// Notes in content/ take every URL the site's own routes leave free (svartz.config.ts).
export default withSvartzHost(
  defineConfig({
    define: {
      __CAELESTIS_SITE_URL__: JSON.stringify(siteUrl),
      __CAELESTIS_ARCHIVE_URL__: JSON.stringify(archiveUrl),
    },
    server: {
      // FalseType loads from @caelestis/ui, outside this app's folder.
      fs: {
        allow: [
          searchForWorkspaceRoot(process.cwd()),
          fileURLToPath(new URL('../../packages/ui', import.meta.url)),
        ],
      },
    },
    plugins: [
      skyTileCache(),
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
  }),
)
