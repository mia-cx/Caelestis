import { json } from '@sveltejs/kit'
import { COUNTRIES } from '../../lib/server/countries.ts'
import type { RequestHandler } from './$types'

/**
 * The area the map opens on: the visitor's country, as Cloudflare places their IP address, or
 * `null` when it can't. Nothing finer than the country leaves the Worker.
 */
export const GET: RequestHandler = ({ request }) =>
  json(COUNTRIES[request.cf?.country ?? ''] ?? null, {
    headers: { 'cache-control': 'private, max-age=86400' },
  })
