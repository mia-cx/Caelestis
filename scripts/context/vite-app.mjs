/**
 * Runs a SvelteKit app's Vite dev server with the marked messages, and a tab to visit it with.
 * Each app passes its own `createServer`, so Vite resolves from the app and loads its config.
 */
import { fileURLToPath } from 'node:url'
import { openTab } from './browser.mjs'
import { contextVitePlugin } from './messages.mjs'

const REPOSITORY = fileURLToPath(new URL('../..', import.meta.url))

/**
 * Starts the app at `root` and calls `visit` with `page(name, path)`, which loads `path` and snaps
 * the whole page as `name`, and the tab for anything more. Stops both when `visit` settles.
 */
export const withViteApp = async (
  { root, createServer, plugins = [], endpoint, output, messages },
  visit,
) => {
  // SvelteKit finds its runtime relative to the working directory.
  const cwd = process.cwd()
  process.chdir(root)
  let server
  let tab
  try {
    server = await createServer({
      root,
      configFile: `${root}/vite.config.ts`,
      logLevel: 'error',
      // The marked messages, and the fonts `@caelestis/ui` ships, live outside the app.
      server: { host: '127.0.0.1', port: 0, fs: { allow: [REPOSITORY] } },
      plugins: [contextVitePlugin(messages), ...plugins],
    })
    await server.listen()
    const origin = server.resolvedUrls.local[0].replace(/\/$/, '')
    tab = await openTab(endpoint, output)
    const page = async (name, path) => {
      await tab.navigate(`${origin}${path}`)
      await tab.ready()
      await tab.snapPage(name)
    }
    await visit({ page, tab, origin })
  } catch (error) {
    if (tab?.errors.length) console.error(tab.errors.join('\n'))
    throw error
  } finally {
    await tab?.close()
    await server?.close()
    process.chdir(cwd)
  }
}
