import { env } from 'cloudflare:workers'
import { readFileSync } from 'node:fs'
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
  it('keeps the introduction and share preview on staging with a public canonical URL', async () => {
    const event = { url: new URL('https://staging.wplace.museum/'), route: { id: '/' } }
    const response = await handle({
      event: event as RequestEvent,
      resolve: async (_, options) => {
        const html = readFileSync(new URL('./app.html', import.meta.url), 'utf8')
        return new Response(await options?.transformPageChunk?.({ html, done: true }))
      },
    })
    const page = await response.text()
    expect(page).toContain('<link rel="canonical" href="https://wplace.museum/"')
    expect(page).toMatch(/<h1>Wplace Museum/)
    expect(page).toContain('href="/about"')
    expect(page).toContain('property="og:image" content="https://staging.wplace.museum/social.png"')
    const embed = page.match(/<script id="discord:component-embed"[^>]*>(.*?)<\/script>/)?.[1]
    expect(embed).toContain('https://staging.wplace.museum/social.png')
    expect(embed).toContain('"url":"https://staging.wplace.museum/"')
  })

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
