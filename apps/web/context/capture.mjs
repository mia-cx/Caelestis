/**
 * Captures the product site's pages for translation context. See scripts/context/capture.mjs.
 */
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { withViteApp } from '../../../scripts/context/vite-app.mjs'

const PAGES = {
  home: '/',
  archive: '/archive',
  tools: '/tools',
  'tools/level': '/tools/level',
  'tools/palettes': '/tools/palettes',
  'tools/finish-time': '/tools/finish-time',
}

/** Renders the site's pages into `output`. */
export const captureWeb = (context) =>
  withViteApp(
    { ...context, root: fileURLToPath(new URL('..', import.meta.url)), createServer },
    async ({ page }) => {
      for (const [name, path] of Object.entries(PAGES)) await page(`web/${name}`, path)
    },
  )
