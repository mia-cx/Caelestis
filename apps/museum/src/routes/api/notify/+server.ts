import { env } from 'cloudflare:workers'
import { json } from '@sveltejs/kit'
import { notifyAll, sha256 } from '../../../lib/server/push.ts'
import type { RequestHandler } from './$types'

/**
 * Notifies every subscribed browser of a Wplace event. The Wplace watcher
 * (scripts/wplace-watch.mjs) posts `{ title, body }` with `Authorization: Bearer <NOTIFY_TOKEN>`.
 * Answers once every push service has, with how many pushes were sent, failed, or found
 * their subscription gone (and deleted it).
 */
export const POST: RequestHandler = async ({ request }) => {
  const token = request.headers.get('authorization') ?? ''
  // Hashes compare in constant time whatever the guess shares with the token.
  if (!env.NOTIFY_TOKEN || (await sha256(token)) !== (await sha256(`Bearer ${env.NOTIFY_TOKEN}`))) {
    return new Response('Wrong or missing token.', { status: 401 })
  }
  const { title, body } = (await request.json().catch(() => ({}))) as Record<string, unknown>
  if (typeof title !== 'string' || !title || typeof body !== 'string') {
    return new Response('Send { "title": string, "body": string }.', { status: 400 })
  }
  return json(await notifyAll({ title, body }))
}
