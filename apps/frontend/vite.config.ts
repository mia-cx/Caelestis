import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'
import { API_VERSION_PATH } from '@caelestis/shared'
import adapter from '@sveltejs/adapter-cloudflare'
import nodeAdapter from '@sveltejs/adapter-node'
import { sveltekit } from '@sveltejs/kit/vite'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig, transformWithOxc } from 'vite'
import {
  DEV_TUNNEL_HOST,
  FORMER_DASHBOARD_ORIGIN,
  LIVE_PATH,
  READ_PROXY,
} from './src/lib/deployment.ts'

/** The version the dashboard reports for request metrics. */
const frontendVersion: string = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf8'),
).version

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

/** The former host's handoff and what it imports, relative to `src/lib`, keeping their layout. */
const FORMER_HOST_MODULES = ['deployment', 'server/dashboard-move'] as const

function cloudflareAdapter() {
  const cloudflare = adapter({ config: process.env.CAELESTIS_FRONTEND_WRANGLER_CONFIG })
  return {
    ...cloudflare,
    async adapt(builder: Parameters<typeof cloudflare.adapt>[0]) {
      await cloudflare.adapt(builder)
      const worker = join(builder.getBuildDirectory('cloudflare'), 'worker')
      const entry = join(worker, 'index.js')
      // SvelteKit answers 404 outside its base path before any hook runs, so the former host's
      // handoff goes in front of it. Its modules go into the Worker output as JavaScript, beside the
      // entry, because Cloudflare's preview loads modules only from there.
      renameSync(entry, join(worker, 'adapter-worker.js'))
      for (const file of FORMER_HOST_MODULES) {
        const source = fileURLToPath(new URL(`./src/lib/${file}.ts`, import.meta.url))
        const { code } = await transformWithOxc(readFileSync(source, 'utf8'), source)
        const out = join(worker, 'former-host', `${file}.js`)
        mkdirSync(dirname(out), { recursive: true })
        writeFileSync(out, code)
      }
      writeFileSync(
        entry,
        `import worker from './adapter-worker.js'
import { FORMER_DASHBOARD_ORIGIN } from './former-host/deployment.js'
import { leaveFormerHost } from './former-host/server/dashboard-move.js'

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
      // Wrangler bundles the handoff's modules into the deployed Worker.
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
      __CAELESTIS_FRONTEND_VERSION__: JSON.stringify(frontendVersion),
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
        // Absolute paths, so server code can redirect to what `resolve()` returns.
        paths: { base: basePath, relative: false },
        // The former dashboard host posts saved browser state to /moved (see dashboard-move.ts).
        csrf: { trustedOrigins: [FORMER_DASHBOARD_ORIGIN] },
      }),
    ],
  }
})
