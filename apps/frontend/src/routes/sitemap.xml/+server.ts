import { API_VERSION_PATH, buildTree, folderTemplates, type Manifest } from '@caelestis/shared'
import { readBackendJson } from '#lib/server/backend.js'
import { resolve } from '$app/paths'
import type { RequestHandler } from './$types'

const lastmod = (updatedAt: readonly number[]) =>
  updatedAt.length === 0
    ? ''
    : `<lastmod>${new Date(Math.max(...updatedAt)).toISOString()}</lastmod>`

/**
 * The pages a signed-out reader can open: the home, every published artwork, and every folder
 * holding one. A deployment that asks not to be indexed (`ROBOTS=noindex`) serves no sitemap.
 */
export const GET: RequestHandler = async (event) => {
  if (event.locals.backendEnvironment.ROBOTS?.includes('noindex')) {
    return new Response(null, { status: 404 })
  }
  let manifest: Manifest
  try {
    manifest = await readBackendJson<Manifest>(event, `${API_VERSION_PATH}/manifest`)
  } catch (error) {
    console.error('sitemap manifest read failed', error)
    return new Response(null, { status: 503, headers: { 'retry-after': '60' } })
  }
  // The frontend's read token may see drafts; the sitemap lists only what the public sees.
  const published = manifest.templates.filter((template) => template.published)
  const folders = [
    ...buildTree({ ...manifest, templates: published }, new Map()).folderById.values(),
  ]
  const entry = (path: string, updatedAt: readonly number[]) =>
    `<url><loc>${new URL(path, event.url.origin).href}</loc>${lastmod(updatedAt)}</url>`
  const entries = [
    entry(
      resolve('/'),
      published.map((template) => template.updatedAt),
    ),
    ...published.map((template) =>
      entry(resolve('/artwork/[id]', { id: encodeURIComponent(template.id) }), [
        template.updatedAt,
      ]),
    ),
    ...folders.flatMap((folder) => {
      const templates = folderTemplates(folder)
      if (templates.length === 0) return []
      return entry(
        resolve('/folder/[id]', { id: encodeURIComponent(folder.node.id) }),
        templates.map((template) => template.updatedAt),
      )
    }),
  ]
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries.join('\n')}\n</urlset>\n`,
    {
      headers: {
        'content-type': 'application/xml; charset=utf-8',
        'cache-control': 'public, max-age=3600',
      },
    },
  )
}
