import { env } from 'cloudflare:workers'
import type { RequestHandler } from './$types'

/**
 * The player's timelapse files, straight from R2. The player reads packs by byte range, so a
 * `Range` request gets its slice. Packs never change and say so in their own cache control.
 */
export const GET: RequestHandler = async ({ params, request }) => {
  const object = await env.TIMELAPSE.get(params.path, {
    onlyIf: request.headers,
    range: request.headers,
  })
  if (!object) return new Response('Not found', { status: 404 })
  const headers: Record<string, string> = {
    etag: object.httpEtag,
    'accept-ranges': 'bytes',
    'cache-control': object.httpMetadata?.cacheControl ?? 'public, max-age=60',
    'content-type': object.httpMetadata?.contentType ?? 'application/octet-stream',
  }
  if (!object.body) return new Response(null, { status: 304, headers })
  const range = object.range
  if (!range || !request.headers.has('range')) return new Response(object.body, { headers })
  const start = 'suffix' in range ? object.size - range.suffix : (range.offset ?? 0)
  const length = 'suffix' in range ? range.suffix : (range.length ?? object.size - start)
  headers['content-range'] = `bytes ${start}-${start + length - 1}/${object.size}`
  return new Response(object.body, { status: 206, headers })
}
