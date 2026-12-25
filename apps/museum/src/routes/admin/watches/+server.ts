import { error, json } from '@sveltejs/kit'
import { MAX_WATCHES } from '../../../lib/admin/watches.ts'
import { readWatch, watchStore } from '../../../lib/server/watches.ts'
import type { RequestHandler } from './$types'

// Everything under /admin is behind `isAdmin` (hooks.server.ts).

const id = (url: URL) => url.searchParams.get('id') ?? ''
const done = () => new Response(null, { status: 204 })

/** What is watched and checked, and what the recorder says about it. */
export const GET: RequestHandler = async () => json(await watchStore().board())

export const POST: RequestHandler = async ({ request }) => {
  if (!(await watchStore().create(await readWatch(request))))
    error(409, `${MAX_WATCHES} watches are planned or running. End one first.`)
  return done()
}

export const PUT: RequestHandler = async ({ request, url }) => {
  if (!(await watchStore().edit(id(url), await readWatch(request))))
    error(404, 'This watch has already ended.')
  return done()
}

/** Ends a watch. One that has already ended is as asked. */
export const DELETE: RequestHandler = async ({ url }) => {
  await watchStore().end(id(url))
  return done()
}
