import { SITE_URL } from '#lib/site.js'

export const prerender = true

/**
 * The one sitemap to submit: the site's own pages, then the docs, which build their own sitemap
 * under /docs/.
 */
export const GET = () => {
  const sitemaps = ['/sitemap-pages.xml', '/docs/sitemap.xml']
    .map((path) => `<sitemap><loc>${SITE_URL}${path}</loc></sitemap>`)
    .join('\n')
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${sitemaps}\n</sitemapindex>\n`,
    { headers: { 'content-type': 'application/xml; charset=utf-8' } },
  )
}
