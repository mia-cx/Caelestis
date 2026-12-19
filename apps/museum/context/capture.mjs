/**
 * Captures Wplace Museum's pages for translation context. The player and its snapshots come from
 * the CDN, which capture does not need: the interface around them renders either way.
 * See scripts/context/capture.mjs.
 */
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { withViteApp } from '../../../scripts/context/vite-app.mjs'

/** Renders the museum's pages into `output`. */
export const captureMuseum = (context) =>
  withViteApp(
    { ...context, root: fileURLToPath(new URL('..', import.meta.url)), createServer },
    async ({ page }) => {
      await page('museum/home', '/')
      await page('museum/about', '/about')
      await page('museum/embed', '/embed')
    },
  )
