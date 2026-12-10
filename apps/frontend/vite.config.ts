import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'
import { API_VERSION_PATH } from '@caelestis/shared'
import adapter from '@sveltejs/adapter-cloudflare'
import nodeAdapter from '@sveltejs/adapter-node'
import { sveltekit } from '@sveltejs/kit/vite'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'
import {
  DEV_TUNNEL_HOST,
  FORMER_DASHBOARD_ORIGIN,
  LIVE_PATH,
  READ_PROXY,
} from './src/lib/deployment.ts'

const deploymentVersion = /^[0-9a-f]{40}$/i.test(process.env.CAELESTIS_BUILD_ID ?? '')
  ? (process.env.CAELESTIS_BUILD_ID ?? '').slice(0, 12)
  : 'development'

/**
 * The path the dashboard serves under. The official dashboard builds with `/frontend`
 * (`DASHBOARD_URL`), below the product site on caelest.is. Self-hosted builds leave it unset and
 * serve at `/`.
 */
const basePath = process.env.CAELESTIS_BASE_PATH ?? ''
const isBasePath = (value: string): value is '' | `/${string}` =>
  value === '' || (value.startsWith('/') && !value.endsWith('/'))
if (!isBasePath(basePath)) {
  throw new Error('CAELESTIS_BASE_PATH must start with / and not end with one, like /frontend')
}

function cloudflareAdapter() {
  const cloudflare = adapter({ config: process.env.CAELESTIS_FRONTEND_WRANGLER_CONFIG })
  return {
    ...cloudflare,
    async adapt(builder: Parameters<typeof cloudflare.adapt>[0]) {
      await cloudflare.adapt(builder)
      const worker = join(builder.getBuildDirectory('cloudflare'), 'worker')
      const entry = join(worker, 'index.js')
      // SvelteKit answers 404 outside its base path before any hook runs, so the former host's
      // handoff goes in front of it.
      renameSync(entry, join(worker, 'adapter-worker.js'))
      writeFileSync(
        entry,
        `import worker from './adapter-worker.js'
import { FORMER_DASHBOARD_ORIGIN } from '../../../src/lib/deployment.ts'
import { leaveFormerHost } from '../../../src/lib/server/dashboard-move.ts'

export default {
  ...worker,
  fetch(request, ...args) {
    const url = new URL(request.url)
    if (url.origin === FORMER_DASHBOARD_ORIGIN) return leaveFormerHost(request, url)
    return worker.fetch(request, ...args)
  },
}
`,
      )
      // The handoff imports TypeScript outside the adapter output, so Wrangler must bundle it.
      const configPath = join(worker, 'wrangler.json')
      const config = JSON.parse(readFileSync(configPath, 'utf8'))
      writeFileSync(configPath, JSON.stringify({ ...config, no_bundle: false }, null, 2))
    },
  }
}

export default defineConfig(({ command }) => {
  const node = process.env.CAELESTIS_TARGET === 'node'
  const varsFile = new URL('./.dev.vars', import.meta.url)
  const devVars =
    command === 'serve' && existsSync(varsFile) ? parseEnv(readFileSync(varsFile, 'utf8')) : {}

  return {
    // Vite must forward upgrades itself; its HTTP middleware cannot run the Worker socket proxy.
    server: {
      allowedHosts: [DEV_TUNNEL_HOST],
      // A cached dev module can import an older Svelte runtime and break hydration.
      headers: { 'Cache-Control': 'no-store' },
      proxy:
        devVars.CAELESTIS_SERVER && devVars.CAELESTIS_READ_TOKEN
          ? {
              [`${READ_PROXY}${API_VERSION_PATH}${LIVE_PATH}`]: {
                target: devVars.CAELESTIS_SERVER,
                changeOrigin: true,
                ws: true,
                rewrite: (path) => path.slice(READ_PROXY.length),
                headers: { authorization: `Bearer ${devVars.CAELESTIS_READ_TOKEN}` },
              },
            }
          : undefined,
    },
    define: {
      __CAELESTIS_FRONTEND_VERSION__: JSON.stringify(deploymentVersion),
      __CAELESTIS_BASE_PATH__: JSON.stringify(basePath),
    },
    resolve: {
      // Node builds and tests run outside workerd, so they get a stub with no bindings.
      alias:
        node || process.env.VITEST === 'true'
          ? {
              'cloudflare:workers': fileURLToPath(
                new URL('./node/cloudflare-workers.js', import.meta.url),
              ),
            }
          : undefined,
      // Component tests run in happy-dom and need Svelte's client entry point rather than its SSR
      // default. Production browser builds already select this condition themselves.
      conditions: process.env.VITEST === 'true' ? ['browser'] : undefined,
    },
    plugins: [
      tailwindcss(),
      sveltekit({
        compilerOptions: {
          runes: ({ filename }) =>
            filename.split(/[/\\]/).includes('node_modules') ? undefined : true,
        },

        adapter: node ? nodeAdapter({ out: 'build' }) : cloudflareAdapter(),
        // Absolute paths, so server code can build share URLs from `resolve()`.
        paths: { base: basePath, relative: false },
        // The former dashboard host posts saved browser state to /moved (see dashboard-move.ts).
        csrf: { trustedOrigins: [FORMER_DASHBOARD_ORIGIN] },
      }),
    ],
  }
})
