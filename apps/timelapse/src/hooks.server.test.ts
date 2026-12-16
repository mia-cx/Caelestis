import { env } from 'cloudflare:workers'
import type { RequestEvent } from '@sveltejs/kit'
import { afterEach, describe, expect, it } from 'vitest'
import { handle } from './hooks.server.ts'

/** The Worker's answer to a card, as the hook passes it on. */
async function serveCard() {
  const event = {
    url: new URL('https://archive.test/card.webp?t=2026-12-10T14:30Z'),
    route: { id: '/card.webp' },
  }
  const card = new Response(null, { status: 302, headers: { location: '/card-fallback.webp' } })
  return handle({ event: event as RequestEvent, resolve: async () => card })
}

afterEach(() => delete env.ROBOTS)

describe('the Worker', () => {
  it('keeps staging out of search, cards included', async () => {
    env.ROBOTS = 'noindex'
    const response = await serveCard()
    expect(response.headers.get('X-Robots-Tag')).toBe('noindex')
    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toBe('/card-fallback.webp')
  })

  it('leaves production indexable', async () => {
    const response = await serveCard()
    expect(response.headers.get('X-Robots-Tag')).toBeNull()
  })
})
