import { readTiles, watchStore } from '../../../lib/server/watches.ts'
import type { RequestHandler } from './$types'

/** Asks the recorder to check an area now. */
export const POST: RequestHandler = async ({ request }) => {
  await watchStore().check(await readTiles(request))
  return new Response(null, { status: 204 })
}
