import { policies } from '#lib/legal/policies.js'
import { SITE_URL } from '#lib/site.js'

export const prerender = true

/** The site's pages: the homepage, the overlay comparison, and each policy's current version. */
export const GET = () => {
  const paths = ['/', '/wplace-overlays/', ...policies().map(({ slug }) => `/legal/${slug}/`)]
  const urls = paths.map((path) => `<url><loc>${SITE_URL}${path}</loc></url>`).join('\n')
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`,
    { headers: { 'content-type': 'application/xml; charset=utf-8' } },
  )
}
