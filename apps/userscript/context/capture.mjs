/**
 * Captures the userscript's surfaces for translation context. Bundles `surfaces.ts` with the marked
 * messages and serves it on a stand-in `https://wplace.live/`, so storage and origin checks behave as
 * on Wplace; every other request fails, as offline. See scripts/context/capture.mjs.
 */
import { readFileSync } from 'node:fs'
import { build } from 'esbuild'
import { ADMIN_TOKEN, startBackend } from '../../../scripts/context/backend.mjs'
import { openTab, SCREEN } from '../../../scripts/context/browser.mjs'
import { contextEsbuildPlugin } from '../../../scripts/context/messages.mjs'
import { ditherettePlugin } from '../ditherette-plugin.mjs'
import { workerPlugin } from '../worker-plugin.mjs'

const ORIGIN = 'https://wplace.live'
const SCRIPT = `${ORIGIN}/caelestis-context.js`
/** Where the page finds the seeded backend: a public-looking origin the tab answers itself. */
const BACKEND = 'https://caelestis.context.test'
const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>wplace</title>
<style>html,body{margin:0;height:100%;background:#f3f4f6;font-family:system-ui,sans-serif}</style>
</head><body><div id="map" style="position:fixed;inset:0;background:#d7e3ee"></div>
<script src="${SCRIPT}"></script></body></html>`
/** How long every surface together may take, in milliseconds. */
const SURFACES_TIMEOUT = 20 * 60_000
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

const bundle = async (messages) => {
  const { outputFiles } = await build({
    entryPoints: [new URL('./surfaces.ts', import.meta.url).pathname],
    write: false,
    bundle: true,
    format: 'iife',
    target: 'es2022',
    platform: 'browser',
    loader: { '.woff2': 'dataurl', '.png': 'dataurl' },
    plugins: [
      contextEsbuildPlugin(messages),
      ditherettePlugin({ minify: false, wasm: 'inline' }),
      workerPlugin({ minify: false }),
    ],
    define: {
      __CAELESTIS_USERSCRIPT_VERSION__: JSON.stringify(pkg.version),
      __CAELESTIS_EXPECTED_BACKEND_VERSION__: JSON.stringify(pkg.version),
      __CAELESTIS_BUILD__: JSON.stringify({ revision: null, dirty: null, development: true }),
      __CAELESTIS_RELEASE__: JSON.stringify({ installerUrl: ORIGIN, latestReleaseApiUrl: ORIGIN }),
    },
    logLevel: 'warning',
  })
  return outputFiles[0].text
}

/** Answers a paused request from the seeded backend. */
const fromBackend = async (backend, request) => {
  const body = request.postDataEntries
    ? Buffer.concat(request.postDataEntries.map(({ bytes }) => Buffer.from(bytes ?? '', 'base64')))
    : undefined
  const response = await backend.fetch(
    new Request(request.url, { method: request.method, headers: request.headers, body }),
  )
  return {
    responseCode: response.status,
    responseHeaders: [...response.headers].map(([name, value]) => ({ name, value })),
    body: Buffer.from(await response.arrayBuffer()).toString('base64'),
  }
}

/** Renders every userscript surface `surfaces.ts` reaches into `output`. */
export const captureUserscript = async ({ endpoint, output, messages }) => {
  const script = await bundle(messages)
  const backend = await startBackend()
  // Tall enough that the panel's longer pages show whole.
  const tab = await openTab(endpoint, output, { ...SCREEN, height: 1400 })
  try {
    const page = (type, text) => ({
      responseCode: 200,
      responseHeaders: [{ name: 'content-type', value: type }],
      body: Buffer.from(text).toString('base64'),
    })
    tab.on('Fetch.requestPaused', async ({ requestId, request }) => {
      const url = request.url.split('#')[0]
      try {
        const served = url.startsWith(`${BACKEND}/`)
          ? await fromBackend(backend, request)
          : url === `${ORIGIN}/`
            ? page('text/html', PAGE)
            : url === SCRIPT
              ? page('text/javascript', script)
              : null
        await (served === null
          ? tab.call('Fetch.failRequest', { requestId, errorReason: 'InternetDisconnected' })
          : tab.call('Fetch.fulfillRequest', { requestId, ...served }))
      } catch (error) {
        console.error(`  ${url}: ${error}`)
        await tab.call('Fetch.failRequest', { requestId, errorReason: 'Failed' }).catch(() => {})
      }
    })
    await tab.call('Fetch.enable', { patterns: [{ urlPattern: '*' }] })
    await tab.navigate(`${ORIGIN}/`)
    await tab.evaluate(
      `runContextSurfaces(${JSON.stringify({ server: BACKEND, token: ADMIN_TOKEN })})`,
      SURFACES_TIMEOUT,
    )
  } catch (error) {
    if (tab.errors.length > 0) console.error(tab.errors.join('\n'))
    throw error
  } finally {
    await tab.close()
    await backend.close()
  }
}
