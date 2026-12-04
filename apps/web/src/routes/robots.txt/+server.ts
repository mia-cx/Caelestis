import { SITE_URL } from '#lib/site.js'

export const prerender = true

// Crawlers may read everything. The docs keep their own sitemap.
export const GET = () =>
  new Response(
    `User-agent: *\nAllow: /\n\nSitemap: ${SITE_URL}/sitemap.xml\nSitemap: ${SITE_URL}/docs/sitemap.xml\n`,
    { headers: { 'content-type': 'text/plain; charset=utf-8' } },
  )
