import { vaults } from 'virtual:svartz/index'
import { policies } from '#lib/legal/policies.js'
import { ARCHIVE_PATH, SITE_URL } from '#lib/site.js'
import { TOOL_PATHS } from '#lib/tools.js'

export const prerender = true

/**
 * The homepage, archive, tools, each policy's current version, and
 * every page from content/. The vault's tag and folder listings have no page here
 * (routes/[...slug]), so they stay out.
 */
export const GET = () => {
  const notes = vaults.flatMap((vault) => vault.index.entries.map((entry) => entry.href))
  const paths = [
    '/',
    ARCHIVE_PATH,
    ...policies().map(({ slug }) => `/legal/${slug}/`),
    ...TOOL_PATHS,
    ...notes,
  ]
  const urls = paths.map((path) => `<url><loc>${SITE_URL}${path}</loc></url>`).join('\n')
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`,
    { headers: { 'content-type': 'application/xml; charset=utf-8' } },
  )
}
