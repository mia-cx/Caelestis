import { DASHBOARD_PATH, DOCS_PATH, SITE_URL } from '#lib/site.js'

export const prerender = true

// Crawlers may read everything. The docs and the dashboard keep their own sitemaps.
export const GET = () =>
  new Response(
    `User-agent: *\nAllow: /\n\n${['/', DOCS_PATH, DASHBOARD_PATH].map((path) => `Sitemap: ${SITE_URL}${path}sitemap.xml\n`).join('')}`,
    { headers: { 'content-type': 'text/plain; charset=utf-8' } },
  )
