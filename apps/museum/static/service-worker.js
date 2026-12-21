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
