import { json } from '@sveltejs/kit'
import { OEMBED_CACHE_AGE, oembed } from '../../lib/embed.ts'
import type { RequestHandler } from './$types'

/**
 * oEmbed (https://oembed.com) for this app's links, so a CMS turns a pasted link into a
 * playing embed: `?url=<link>&maxwidth=…&maxheight=…`. JSON only (501 otherwise); links
 * elsewhere, and sizes too small for the map, are not found (404).
 */
export const GET: RequestHandler = ({ url }) => {
  if ((url.searchParams.get('format') ?? 'json') !== 'json') {
    return new Response('Only JSON is offered.', { status: 501 })
  }
  const answer = oembed(url)
  if (!answer) return new Response('No embed of this link fits.', { status: 404 })
  return json(answer, {
    headers: {
      'access-control-allow-origin': '*',
      'cache-control': `public, max-age=${OEMBED_CACHE_AGE}`,
    },
  })
}
