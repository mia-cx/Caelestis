import { error, json } from '@sveltejs/kit'
import { isRecorder } from '../../lib/server/access.ts'
import { readReport, watchStore } from '../../lib/server/watches.ts'
import type { RequestHandler } from './$types'

/** The recorder reports what it does and gets what to watch and check. Outside /admin, as
 * Cloudflare Access would ask it to sign in. */
export const POST: RequestHandler = async ({ request }) => {
  if (!(await isRecorder(request))) error(404)
  return json(await watchStore().report(await readReport(request)))
}
