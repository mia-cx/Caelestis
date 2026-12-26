// Shows the Wplace event notifications the Worker pushes (src/routes/api/notify) and opens
// Wplace when one is clicked. src/lib/notifications.ts registers it.

self.addEventListener('push', (event) => {
  const { title, body } = event.data.json()
  event.waitUntil(
    self.registration.showNotification(title, { body, icon: '/apple-touch-icon.png' }),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil(self.clients.openWindow('https://wplace.live/'))
})

// A browser that renews a subscription hands over the new one here. The old one is forgotten
// once the new one is stored, since it may still take pushes for a while.
self.addEventListener('pushsubscriptionchange', (event) => {
  const { newSubscription, oldSubscription } = event
  if (!newSubscription) return
  const send = (method, subscription) =>
    fetch('/api/push', {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(subscription),
    })
  event.waitUntil(
    send('PUT', newSubscription).then((stored) => {
      if (stored.ok && oldSubscription && oldSubscription.endpoint !== newSubscription.endpoint) {
        return send('DELETE', oldSubscription)
      }
    }),
  )
})
