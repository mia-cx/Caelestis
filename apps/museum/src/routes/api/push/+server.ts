import { parseSubscription, publicKey, remove, store } from '../../../lib/server/push.ts'
import type { RequestHandler } from './$types'

/**
 * A browser's subscription to Wplace event notifications (src/lib/notifications.ts).
 * GET answers the VAPID public key to subscribe with, as raw bytes. PUT stores a
 * `PushSubscription`, sent as JSON, and DELETE forgets it.
 */
export const GET: RequestHandler = () =>
  new Response(publicKey(), { headers: { 'content-type': 'application/octet-stream' } })

export const PUT: RequestHandler = async ({ request }) => {
  const subscription = await parseSubscription(await request.json().catch(() => undefined))
  if (!subscription) return new Response('Not a push subscription.', { status: 400 })
  await store(subscription)
  return new Response(null, { status: 204 })
}

export const DELETE: RequestHandler = async ({ request }) => {
  const subscription = await parseSubscription(await request.json().catch(() => undefined))
  if (!subscription) return new Response('Not a push subscription.', { status: 400 })
  await remove(subscription.endpoint)
  return new Response(null, { status: 204 })
}
