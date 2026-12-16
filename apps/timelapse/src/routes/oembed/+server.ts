import { error, json } from '@sveltejs/kit'
import { OEMBED_CACHE_AGE, oembed } from '../../lib/embed.ts'
import type { RequestHandler } from './$types'

/**
 * oEmbed (https://oembed.com) for this app's links, so a CMS turns a pasted link into a
 * playing embed: `?url=<link>&maxwidth=…&maxheight=…`. JSON only; links elsewhere are not
 * found.
 */
export const GET: RequestHandler = ({ url }) => {
  if ((url.searchParams.get('format') ?? 'json') !== 'json') error(501, 'Only JSON is offered.')
  const answer = oembed(url)
  if (!answer) error(404, 'Not a link to this timelapse.')
  return json(answer, {
    headers: {
      'access-control-allow-origin': '*',
      'cache-control': `public, max-age=${OEMBED_CACHE_AGE}`,
    },
  })
}
