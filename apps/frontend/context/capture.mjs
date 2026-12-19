/**
 * Captures the dashboard's pages for translation context, reading a seeded in-memory backend.
 * See scripts/context/capture.mjs.
 */
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { ADMIN_TOKEN, startBackend } from '../../../scripts/context/backend.mjs'
import { withViteApp } from '../../../scripts/context/vite-app.mjs'

const WORKER_ENV = '\0context-cloudflare-workers'

/** Gives the dev server the Worker bindings `hooks.server.ts` reads, pointed at `backend`. */
const workerEnvironment = (backend) => ({
  name: 'context-worker-environment',
  enforce: 'pre',
  resolveId: (id) => (id === 'cloudflare:workers' ? WORKER_ENV : undefined),
  load: (id) =>
    id === WORKER_ENV
      ? `export const env = ${JSON.stringify({
          CAELESTIS_SERVER: backend,
          CAELESTIS_READ_TOKEN: ADMIN_TOKEN,
        })}`
      : undefined,
})

/** Renders the dashboard's pages into `output`. */
export const captureFrontend = async (context) => {
  const backend = await startBackend()
  try {
    const manifest = await fetch(`${backend.url}/manifest`, {
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    }).then((response) => response.json())
    const [template] = manifest.templates
    const [folder] = manifest.nodes
    await withViteApp(
      {
        ...context,
        root: fileURLToPath(new URL('..', import.meta.url)),
        createServer,
        plugins: [workerEnvironment(backend.url)],
      },
      async ({ page }) => {
        await page('frontend/home', '/')
        await page('frontend/artwork', `/artwork/${template.id}`)
        await page('frontend/folder', `/folder/${folder.id}`)
        await page('frontend/accounts', '/admin/accounts')
        await page('frontend/not-found', '/artwork/missing')
      },
    )
  } finally {
    await backend.close()
  }
}
