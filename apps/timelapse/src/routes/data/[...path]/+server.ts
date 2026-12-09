import { env } from 'cloudflare:workers'
import type { RequestHandler } from './$types'

/** The player's timelapse files, straight from R2. */
export const GET: RequestHandler = async ({ params, request }) => {
  const object = await env.TIMELAPSE.get(params.path, { onlyIf: request.headers })
  if (!object) return new Response('Not found', { status: 404 })
  const headers = {
    etag: object.httpEtag,
    'cache-control': 'public, max-age=60',
    'content-type': object.httpMetadata?.contentType ?? 'application/octet-stream',
  }
  if (!object.body) return new Response(null, { status: 304, headers })
  return new Response(object.body, { headers })
}
