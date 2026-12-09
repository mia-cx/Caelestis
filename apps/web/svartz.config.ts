import { defineConfig } from '@svartz/config'
import { pixelGlyphs } from './src/lib/glyphs.ts'

/**
 * The site's own pages (home, policies, sky tiles, robots, sitemap) are SvelteKit routes; every
 * other URL is a note in `content/`, rendered in the site's layout by `src/routes/[...slug]`.
 * `content/README.md` tells page writers how to add one.
 */
export default defineConfig({
  version: '1.0.0',
  vaults: [
    {
      id: 'marketing',
      path: 'content',
      mountPath: '/',
      target: { type: 'host' },
      exclude: ['README.md'],
      site: {
        title: 'Caelestis',
        description: 'Image templates and painting tools for Wplace.',
        url: 'https://caelest.is',
      },
      // The site's sitemap-pages.xml route lists notes beside its own pages. Notes need no feed, and
      // share the site's card (src/lib/social.png) rather than generated ones.
      discovery: {
        feed: { enabled: false },
        sitemap: { enabled: false },
        socialImages: { enabled: false },
      },
      plugins: [pixelGlyphs()],
    },
  ],
})
