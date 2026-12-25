import { error } from '@sveltejs/kit'
import { MAX_CHECKS } from '../../../lib/admin/watches.ts'
import { readTiles, watchStore } from '../../../lib/server/watches.ts'
import type { RequestHandler } from './$types'

/** Asks the recorder to check an area now. */
export const POST: RequestHandler = async ({ request }) => {
  if (!(await watchStore().check(await readTiles(request))))
    error(409, `${MAX_CHECKS} checks are waiting. Try again once one is done.`)
  return new Response(null, { status: 204 })
}
