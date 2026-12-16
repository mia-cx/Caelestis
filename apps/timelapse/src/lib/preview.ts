/** The viewport of a shared map preview, in pixels (wpa_card::SIZE). */
export const CARD_SIZE = { width: 1920, height: 1080 } as const

/**
 * Warms the preview card of a link to the app, so a chat app or social site that unfurls it
 * soon after finds the card drawn rather than waiting for a first render (src/routes/card.webp).
 * Call it when someone copies a link, with the link's query (without `?`).
 *
 * Cards are cached in the Cloudflare data centre that drew them, and a crawler may reach
 * another, so this saves the wait only where the crawler's requests land in the same one.
 */
export function warmPreview(query: string): void {
  // HEAD draws and caches the card without sending it; keepalive lets it finish if the page
  // closes.
  fetch(`/card.webp?${query}`, { method: 'HEAD', keepalive: true }).catch(() => {})
}
