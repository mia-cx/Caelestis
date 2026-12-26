import { API_VERSION_PATH, type Manifest } from '@caelestis/shared'
import { readBackendJson } from '#lib/server/backend.js'
import { serverPreview } from '#lib/server/social.js'
import { templateCard } from '#lib/server/template-card.js'
import type { RequestHandler } from './$types'

/** Sends links to a template's share GIF, which chats and posts still hold, to its preview card. */
const redirect: RequestHandler = async (event) => {
  try {
    // Check publication on every request, including old links after deletion or unpublication.
    const manifest = await readBackendJson<Manifest>(event, `${API_VERSION_PATH}/manifest`)
    const template = manifest.templates.find(
      (entry) => entry.id === event.params.id && entry.published,
    )
    if (template === undefined) return new Response(null, { status: 404 })
    const card = templateCard(manifest, template)
    const fallback = new URL(serverPreview(event.url, manifest.server).image)
    // A path stays on the address the visitor used, whichever origin the server takes itself for.
    const location = card?.image ?? fallback.pathname + fallback.search
    return new Response(null, { status: 302, headers: { location, 'cache-control': 'no-store' } })
  } catch (error) {
    console.error('template preview redirect failed', error)
    return new Response(null, { status: 503, headers: { 'retry-after': '60' } })
  }
}

export const GET = redirect
export const HEAD = redirect
