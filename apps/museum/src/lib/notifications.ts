// Wplace event notifications in this browser: a push subscription the Worker stores
// (src/routes/api/push) and notifies (src/routes/api/notify), shown by static/service-worker.js.

const API = '/api/push'
const JSON_BODY = { 'content-type': 'application/json' }

/** Whether this browser can take push notifications. iOS offers them only from the Home Screen. */
export const canNotify = () => 'serviceWorker' in navigator && 'PushManager' in window

/** This browser's subscription to event notifications, or `null` when it has none. */
export async function currentSubscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.getRegistration()
  return (await registration?.pushManager.getSubscription()) ?? null
}

/** Stores `subscription` on the Worker. Storing it again changes nothing, so each visit does,
 * in case an earlier store never arrived. */
export async function store(subscription: PushSubscription): Promise<void> {
  const stored = await fetch(API, {
    method: 'PUT',
    headers: JSON_BODY,
    body: JSON.stringify(subscription),
  })
  if (!stored.ok) throw new Error(`The subscription wasn't stored (${stored.status}).`)
}

/** Asks to show notifications, then subscribes this browser. False when the visitor declines. */
export async function subscribe(): Promise<boolean> {
  // First, while the click that asked still counts as one: Safari requires it.
  if ((await Notification.requestPermission()) !== 'granted') return false
  await navigator.serviceWorker.register('/service-worker.js')
  const [registration, key] = await Promise.all([navigator.serviceWorker.ready, fetch(API)])
  if (!key.ok) throw new Error(`The notification key is unavailable (${key.status}).`)
  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: await key.arrayBuffer(),
  })
  try {
    await store(subscription)
  } catch (error) {
    // Unstored, it would show as on while no notification can reach it.
    await subscription.unsubscribe()
    throw error
  }
  return true
}

/** Stops notifications to this browser, forgetting its subscription on the Worker first. */
export async function unsubscribe(): Promise<void> {
  const subscription = await currentSubscription()
  if (!subscription) return
  const removed = await fetch(API, {
    method: 'DELETE',
    headers: JSON_BODY,
    body: JSON.stringify(subscription),
  })
  if (!removed.ok) throw new Error(`The subscription wasn't removed (${removed.status}).`)
  await subscription.unsubscribe()
}
