import { expect, test } from 'vitest'
import { GET } from './+server'

test('robots.txt points crawlers at the site, docs and dashboard sitemaps', async () => {
  const sitemaps = (await GET().text())
    .split('\n')
    .filter((line) => line.startsWith('Sitemap: '))
    .map((line) => new URL(line.slice('Sitemap: '.length)))
  expect(sitemaps.map((url) => url.pathname)).toEqual([
    '/sitemap.xml',
    '/docs/sitemap.xml',
    '/frontend/sitemap.xml',
  ])
})
