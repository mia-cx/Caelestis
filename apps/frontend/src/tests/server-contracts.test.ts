import * as m from '@caelestis/i18n/messages'
import { getLocale } from '@caelestis/i18n/runtime'
import {
  type Manifest,
  millis,
  seconds,
  type Template,
  type TemplateStatus,
  WORLD_PIXELS,
} from '@caelestis/shared'
import { COMPONENT_EMBED_MAX_BYTES } from '@caelestis/social/discord'
import type { RequestEvent } from '@sveltejs/kit'
import { render } from 'svelte/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cssPerPixel, toCanvas } from '../../../museum/src/lib/geo.ts'
import { parsePermalink } from '../../../museum/src/lib/permalink.ts'
import { handle } from '../hooks.server'
import { BASE_PATH } from '../lib/base-path'
import SocialMetadata from '../lib/components/SocialMetadata.svelte'
import { fetchBackend } from '../lib/server/backend'
import { leaveFormerHost } from '../lib/server/dashboard-move'
import { socialMetadata } from '../lib/server/social'
import { load } from '../routes/+layout.server'
import HomePage from '../routes/+page.svelte'
import { POST as postProxy, GET as proxy } from '../routes/api/[...path]/+server'
import ArtworkPage from '../routes/artwork/[id]/+page.svelte'
import { GET as imageGet, HEAD as imageHead } from '../routes/social/template/[id].gif/+server'
import { GET as legacyPageGet, HEAD as legacyPageHead } from '../routes/template/[id]/+server'
import { adminToken, createTestBackend } from './backend'
import { manifest, server, template } from './fixtures'

const workers = vi.hoisted(() => ({ env: {} as App.HostEnv }))
vi.mock('cloudflare:workers', () => workers)
const pageState = vi.hoisted(() => ({ params: {} as Record<string, string> }))
vi.mock('$app/state', () => ({ page: pageState }))
// A catalog with Japanese translated and German still empty.
vi.mock('@caelestis/i18n/translated/dashboard', () => ({ translatedLocales: ['en', 'ja'] }))
vi.mock('#lib/state/app.svelte.js', async (original) => {
  const { appState } = await import('./fixtures')
  return {
    ...(await original<typeof import('#lib/state/app.svelte.js')>()),
    useApp: () => appState(),
  }
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const requestEvent = (url: string, fetcher: typeof fetch, init: RequestInit = {}) =>
  ({
    url: new URL(url),
    request: new Request(url, init),
    fetch: fetcher,
    locals: {
      backendEnvironment: {
        CAELESTIS_SERVER: 'https://backend.test',
        CAELESTIS_READ_TOKEN: adminToken,
      },
    },
    params: {},
    platform: undefined,
    route: { id: null },
    cookies: {
      get: () => undefined,
      getAll: () => [],
      set: () => {
        throw new Error('unexpected cookie mutation')
      },
      delete: () => {
        throw new Error('unexpected cookie mutation')
      },
      serialize: () => {
        throw new Error('unexpected cookie serialization')
      },
      parse: () => {
        throw new Error('unexpected cookie parsing')
      },
    },
    getClientAddress: () => '127.0.0.1',
    setHeaders: () => {
      throw new Error('unexpected response header mutation')
    },
    isDataRequest: false,
    isSubRequest: false,
    isRemoteRequest: false,
    get tracing(): never {
      throw new Error('unexpected tracing access')
    },
  }) satisfies RequestEvent

describe('server-side read boundaries', () => {
  it('uses the server credential, strips cookies, and honors portable environment configuration', async () => {
    const { app } = await createTestBackend()
    const requests: Request[] = []
    const fetcher: typeof fetch = async (input, init) => {
      const request = new Request(input, init)
      requests.push(request)
      return app.fetch(request)
    }
    const event = requestEvent('https://frontend.test/', fetcher)
    const response = await fetchBackend(event, '/v1/manifest', {
      headers: { cookie: 'session=private', authorization: 'Bearer browser-token' },
    })
    expect(response.status).toBe(200)
    expect(requests[0].headers.get('cookie')).toBeNull()
    expect(requests[0].headers.get('authorization')).toBe(`Bearer ${adminToken}`)
    expect(requests[0].headers.get('accept')).toContain('frontend')
  })

  it('reads the backend from its Worker binding on Cloudflare', async () => {
    const backendRequests: Request[] = []
    workers.env = {
      CAELESTIS_READ_TOKEN: adminToken,
      CAELESTIS_BACKEND: {
        fetch: async (request) => {
          backendRequests.push(request)
          return Response.json(manifest())
        },
      },
    }
    // Cloudflare's adapter passes no platform, so the hook alone fills locals.
    const event = Object.assign(requestEvent('https://frontend.test/api/v1/manifest', fetch), {
      params: { path: 'v1/manifest' },
      route: { id: '/api/[...path]' as const },
      locals: {} as App.Locals,
    })
    const response = await handle({ event, resolve: async () => proxy(event) })
    expect(await response.json()).toEqual(manifest())
    expect(backendRequests.map((request) => request.headers.get('authorization'))).toEqual([
      `Bearer ${adminToken}`,
    ])
  })

  it('forwards /docs paths to the docs site without reaching any route', async () => {
    const resolve = vi.fn()
    const forwarded = async (url: string) => {
      const event = requestEvent(url, vi.fn<typeof fetch>())
      const response = await handle({ event, resolve })
      return [response.status, response.headers.get('location')]
    }

    expect(await forwarded('https://raid.example/docs')).toEqual([308, 'https://caelest.is/docs/'])
    expect(await forwarded('https://raid.example/docs/start-here/?q=token')).toEqual([
      308,
      'https://caelest.is/docs/start-here/?q=token',
    ])
    expect(resolve).not.toHaveBeenCalled()
  })

  it('renders each page in the translated language its own request asks for', async () => {
    const page = async (acceptLanguage: string) => {
      const event = requestEvent('https://frontend.test/', vi.fn<typeof fetch>(), {
        headers: { 'accept-language': acceptLanguage },
      })
      const response = await handle({
        event,
        resolve: async (_event, options) => {
          // Yield first, so both requests are mid-render at once.
          await new Promise((settle) => setTimeout(settle, 10))
          const html = await options?.transformPageChunk?.({
            html: `<html lang="%caelestis.lang%">${getLocale()}`,
            done: true,
          })
          return new Response(html, { headers: { 'content-type': 'text/html' } })
        },
      })
      return [await response.text(), response.headers.get('vary')]
    }

    expect(await Promise.all([page('de-DE,de;q=0.9'), page('ja,en;q=0.5')])).toEqual([
      ['<html lang="en">en', 'Accept-Language'],
      ['<html lang="ja">ja', 'Accept-Language'],
    ])
  })

  describe('former dashboard host', () => {
    /** localStorage stand-in: own enumerable keys are the entries, like the real Storage. */
    class MemoryStorage {
      [key: string]: unknown
      constructor(entries: Record<string, string>) {
        Object.assign(this, entries)
      }
      getItem(key: string) {
        return Object.hasOwn(this, key) ? (this[key] as string) : null
      }
      setItem(key: string, value: string) {
        this[key] = value
      }
    }

    /** Run a handoff page's inline script; report where it navigated or what form it posted. */
    const runPage = async (response: Response, storage: MemoryStorage) => {
      const html = await response.text()
      const script = html.slice(
        html.indexOf('<script>') + '<script>'.length,
        html.lastIndexOf('</script>'),
      )
      const result: { replaced?: string; posted?: { action: string; fields: FormData } } = {}
      const document = {
        body: { append: () => {} },
        createElement: () => {
          const element = {
            action: '',
            inputs: [] as { name: string; value: string }[],
            append: (input: { name: string; value: string }) => element.inputs.push(input),
            submit: () => {
              const fields = new FormData()
              for (const { name, value } of element.inputs) fields.set(name, value)
              result.posted = { action: element.action, fields }
            },
          }
          return element
        },
      }
      const location = { replace: (url: string) => (result.replaced = url) }
      new Function('localStorage', 'location', 'document', script)(storage, location, document)
      return result
    }

    const visit = (url: string, init: RequestInit = {}) =>
      leaveFormerHost(new Request(url, init), new URL(url))
    const pageVisit = (url: string) => visit(url, { headers: { 'sec-fetch-dest': 'document' } })
    const move = (fields: FormData, origin = 'https://caelestis.mia.cx') => {
      const url = 'https://caelest.is/frontend/moved'
      const init = { method: 'POST', body: fields, headers: { origin } }
      return handle({ event: requestEvent(url, vi.fn<typeof fetch>(), init), resolve: vi.fn() })
    }

    it('redirects crawlers and non-page requests with a 308', async () => {
      const response = await visit('https://caelestis.mia.cx/folder/abc?view=grid')

      expect([response.status, response.headers.get('location')]).toEqual([
        308,
        'https://caelest.is/frontend/folder/abc?view=grid',
      ])
    })

    it('sends docs links to the same docs page on caelest.is, outside the dashboard', async () => {
      const docs = 'https://caelest.is/docs/start-here/install/?q=token'

      expect(
        (await visit('https://caelestis.mia.cx/docs/start-here/install/?q=token')).headers.get(
          'location',
        ),
      ).toBe(docs)
      expect(
        await runPage(
          await pageVisit('https://caelestis.mia.cx/docs/start-here/install/?q=token'),
          new MemoryStorage({}),
        ),
      ).toEqual({ replaced: docs })
      expect((await visit('https://caelestis.mia.cx/docsets')).headers.get('location')).toBe(
        'https://caelest.is/frontend/docsets',
      )
    })

    it('sends a visitor without saved state straight to the same page on caelest.is', async () => {
      const response = await pageVisit('https://caelestis.mia.cx/folder/abc?view=grid')

      expect(await runPage(response, new MemoryStorage({ unrelated: 'x' }))).toEqual({
        replaced: 'https://caelest.is/frontend/folder/abc?view=grid',
      })
    })

    it('carries the saved connection and preferences to caelest.is', async () => {
      const old = new MemoryStorage({
        'caelestis:server': 'https://raid.example/backend',
        'caelestis:token': 'secret',
        'caelestis:theme': 'caelestis-dark',
        unrelated: 'x',
      })
      const { posted } = await runPage(await pageVisit('https://caelestis.mia.cx/folder/abc'), old)
      expect(posted?.action).toBe('https://caelest.is/frontend/moved')

      const current = new MemoryStorage({ 'caelestis:theme': 'caelestis' })
      const arrival = await runPage(await move(posted?.fields ?? new FormData()), current)

      expect(arrival.replaced).toBe('/frontend/folder/abc')
      expect({ ...current }).toEqual({
        'caelestis:server': 'https://raid.example/backend',
        'caelestis:token': 'secret',
        'caelestis:theme': 'caelestis',
      })
    })

    it('never pairs a carried token with a server caelest.is already holds', async () => {
      const fields = new FormData()
      fields.set('storage', JSON.stringify({ 'caelestis:token': 'secret' }))
      fields.set('to', '//evil.example/')
      const current = new MemoryStorage({ 'caelestis:server': 'https://other.example' })

      const arrival = await runPage(await move(fields), current)

      expect(arrival.replaced).toBe('/frontend/')
      expect({ ...current }).toEqual({ 'caelestis:server': 'https://other.example' })
    })

    it('refuses state posted from any other origin', async () => {
      const fields = new FormData()
      fields.set('storage', JSON.stringify({ 'caelestis:server': 'https://evil.example' }))

      expect((await move(fields, 'https://evil.example')).status).toBe(403)
    })
  })

  it('proxy forwards conditional reads but removes headers describing compressed upstream bytes', async () => {
    const fetcher = vi.fn<typeof fetch>(async (_input, init) => {
      expect(new Headers(init?.headers).get('if-none-match')).toBe('"version"')
      return new Response('decoded', {
        headers: { 'content-encoding': 'gzip', 'content-length': '999', etag: '"version"' },
      })
    })
    const event = requestEvent('https://frontend.test/api/v1/server', fetcher, {
      headers: { 'if-none-match': '"version"', cookie: 'private' },
    })
    const response = await proxy(
      Object.assign(event, {
        params: { path: 'v1/server' },
        route: { id: '/api/[...path]' as const },
      }),
    )
    expect(await response.text()).toBe('decoded')
    expect(response.headers.get('content-encoding')).toBeNull()
    expect(response.headers.get('content-length')).toBeNull()
    expect(response.headers.get('etag')).toBe('"version"')
  })

  it('proxy posts only the scope progress read, with its body', async () => {
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      const request = new Request(input, init)
      expect(request.url).toBe('https://backend.test/v1/telemetry/progress')
      expect(request.headers.get('content-type')).toBe('application/json')
      expect(request.headers.get('authorization')).toBe(`Bearer ${adminToken}`)
      expect(await request.json()).toEqual({ from: 0, to: 1, templates: [] })
      return Response.json({ archive: [], observed: [], fullArchive: [] })
    })
    const post = (path: string) =>
      postProxy(
        Object.assign(
          requestEvent(`https://frontend.test/api/${path}`, fetcher, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ from: 0, to: 1, templates: [] }),
          }),
          { params: { path }, route: { id: '/api/[...path]' as const } },
        ),
      )
    expect((await post('v1/telemetry/progress')).status).toBe(200)
    expect((await post('v1/admin/tokens')).status).toBe(405)
    expect(fetcher).toHaveBeenCalledOnce()
  })

  it('SSR keeps a useful manifest when optional telemetry fails and marks recovery', async () => {
    const { app } = await createTestBackend()
    const fetcher: typeof fetch = async (input, init) => {
      const request = new Request(input, init)
      if (request.url.includes('/telemetry/status')) return new Response(null, { status: 503 })
      return app.fetch(request)
    }
    const result = await load(
      Object.assign(requestEvent('https://frontend.test/', fetcher), {
        route: { id: '/' as const },
        parent: async () => ({}),
        depends: () => {},
        untrack: <T>(fn: () => T) => fn(),
      }),
    )
    expect(result?.bootstrap.manifest?.season).toBe(3)
    expect(result?.bootstrap.needsRecovery).toBe(true)
    expect(result?.bootstrap.error).toBeNull()
    expect(result?.social.image).toContain('/social/site.png')
  })
})

describe('public social metadata', () => {
  /** The dashboard as this build serves it: under /frontend when run with the official base. */
  const dashboard = `https://frontend.test${BASE_PATH}`

  describe('template previews drawn by Wplace Museum', () => {
    const at = (time: string) => millis(Date.parse(time))
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'], now: at('2026-12-25T14:40:10Z') })
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    const running = { createdAt: at('2026-12-01T09:30:05Z') }
    /** A server on the canvas the museum records, with one template. */
    const recorded = (changes: Partial<Template> = {}, server = {}) => {
      const data = manifest({ season: 0, templates: [template({ ...running, ...changes })] })
      return { ...data, server: { ...data.server, ...server } }
    }
    /** The content of each preview tag on the template's page. */
    const tags = (data: Manifest) => {
      const metadata = socialMetadata(new URL(`${dashboard}/artwork/${template().id}`), {
        server: data.server,
        manifest: data,
        statuses: [],
      })
      const { head } = render(SocialMetadata, { props: { metadata } })
      const read = Object.fromEntries(
        [...head.matchAll(/<meta (?:property|name)="([^"]+)" content="([^"]*)"/g)].map(
          ([, name, content]) => [name, content.replaceAll('&amp;', '&')],
        ),
      )
      return { ...read, embed: metadata.discordEmbed } as Record<string, string>
    }
    /** What the museum draws for a card's address. */
    const drawn = (address: string) => {
      const url = new URL(address)
      expect(`${url.origin}${url.pathname}`).toBe('https://wplace.museum/card.webp')
      const { place, span, t } = parsePermalink(url.searchParams)
      if (place === undefined) throw new Error('Expected a place')
      const time = (ms?: number) => ms !== undefined && new Date(ms).toISOString()
      return { place, plays: span && [time(span.start), time(span.end)], shows: time(t) }
    }

    it('plays a running template up to the last midnight, with a still for X', () => {
      const page = tags(recorded())
      const midnight = '2026-12-25T00:00:00.000Z'
      expect(drawn(page['og:image']).plays).toEqual(['2026-12-01T09:30:05.000Z', midnight])
      expect(page).toMatchObject({
        'og:image:type': 'image/webp',
        'og:image:width': '1920',
        'og:image:height': '1128',
        'og:image:alt': 'Painting timelapse of Artwork on Wplace',
        'twitter:image:alt': 'Artwork on Wplace',
      })
      expect(JSON.parse(page.embed)).toMatchObject({
        component: {
          components: expect.arrayContaining([
            { type: 12, items: [expect.objectContaining({ media: { url: page['og:image'] } })] },
          ]),
        },
      })
      const still = drawn(page['twitter:image'])
      expect([still.plays, still.shows]).toEqual([undefined, midnight])

      vi.setSystemTime(at('2026-12-25T23:59:59Z'))
      expect(tags(recorded())['og:image']).toBe(page['og:image'])
      vi.setSystemTime(at('2026-12-26T00:00:00Z'))
      expect(tags(recorded())['og:image']).not.toBe(page['og:image'])
    })

    it.each<[string, Partial<Template>, string]>([
      [
        'finished',
        { finished: true, finishedAt: at('2026-12-20T10:00:07Z') },
        '2026-12-20T10:00:07.000Z',
      ],
      [
        'frozen',
        { timelapseFrozen: true, timelapseFrozenAt: at('2026-12-25T11:00:00Z') },
        '2026-12-25T11:00:00.000Z',
      ],
      [
        'past its progress window',
        { progressWindow: { start: null, end: seconds(at('2026-12-10T00:00:00Z') / 1_000) } },
        '2026-12-09T23:59:59.000Z',
      ],
    ])('ends for good once a template is %s', (_, changes, end) => {
      const page = tags(recorded(changes))
      expect(drawn(page['og:image']).plays?.[1]).toBe(end)
      vi.setSystemTime(at('2027-02-01T00:00:00Z'))
      expect(tags(recorded(changes))['og:image']).toBe(page['og:image'])
    })

    const pastWindow = { start: null, end: seconds(at('2026-11-20T00:00:00Z') / 1_000) }
    it.each<[string, Partial<Template>, string]>([
      ['today', { createdAt: at('2026-12-25T08:00:00Z') }, '2026-12-25T14:00:00.000Z'],
      [
        'after its progress window ended',
        { progressWindow: pastWindow },
        '2026-12-25T00:00:00.000Z',
      ],
      [
        'after its progress window ended, and finished since',
        { progressWindow: pastWindow, finished: true, finishedAt: at('2026-12-02T10:00:00Z') },
        '2026-12-02T10:00:00.000Z',
      ],
    ])('shows a still of a template created %s', (_, changes, moment) => {
      const page = tags(recorded(changes))
      const card = drawn(page['og:image'])
      expect([card.plays, card.shows]).toEqual([undefined, moment])
      expect(page['og:image:alt']).toBe('Artwork on Wplace')
      expect(page['twitter:image']).toBe(page['og:image'])
    })

    it.each([
      ['tiny', { minX: 637_327, minY: 1_028_818, maxX: 637_343, maxY: 1_028_831 }],
      ['tall', { minX: 325_051, minY: 1_781_650, maxX: 326_663, maxY: 1_784_234 }],
      ['wide', { minX: 340_025, minY: 1_780_124, maxX: 342_057, maxY: 1_780_308 }],
      ['wrapped around the edge', { minX: WORLD_PIXELS - 100, minY: 500, maxX: 200, maxY: 700 }],
    ])('frames %s artwork whole, filling most of the card', (_, bbox) => {
      const { place } = drawn(tags(recorded({ bbox }))['og:image'])
      const [x, y] = toCanvas(place.lat, place.lng)
      const scale = cssPerPixel(place.zoom)
      const width = (bbox.maxX - bbox.minX + WORLD_PIXELS) % WORLD_PIXELS
      const left =
        960 + (((bbox.minX - x + WORLD_PIXELS * 1.5) % WORLD_PIXELS) - WORLD_PIXELS / 2) * scale
      const top = 540 + (bbox.minY - y) * scale
      const [right, bottom] = [left + width * scale, top + (bbox.maxY - bbox.minY) * scale]
      expect(Math.min(left, top, 1920 - right, 1080 - bottom)).toBeGreaterThan(20)
      expect(Math.max((right - left) / 1920, (bottom - top) / 1080)).toBeGreaterThan(0.7)
    })

    it.each([
      ['another season', { ...recorded(), season: 1 }],
      ['an event server', recorded({}, { capture: 1 })],
      ['an unpublished template', recorded({ published: false, name: 'Secret plan' })],
    ])('keeps the default preview for %s', (_, data) => {
      const page = tags(data)
      expect(page['og:image']).toBe(`${dashboard}/social/site.png`)
      expect(page['twitter:image']).toBe(page['og:image'])
      expect(JSON.stringify(page)).not.toMatch(/wplace\.museum|Secret plan/)
    })

    it.each([
      ['GET', imageGet],
      ['HEAD', imageHead],
    ] as const)(
      'sends %s requests for an old share GIF to the current preview',
      async (method, serve) => {
        let data = recorded()
        const fetcher: typeof fetch = async (input) => {
          expect(String(input)).toBe('https://backend.test/v1/manifest')
          return Response.json(data)
        }
        const visit = async () => {
          const url = `${dashboard}/social/template/${template().id}.gif?v=old`
          const response = await serve(
            Object.assign(requestEvent(url, fetcher, { method }), {
              params: { id: template().id },
              route: { id: '/social/template/[id].gif' as const },
            }),
          )
          return [
            response.status,
            response.headers.get('location'),
            response.headers.get('cache-control'),
          ]
        }
        expect(await visit()).toEqual([302, tags(data)['og:image'], 'no-store'])
        data = { ...data, season: 1 }
        expect(await visit()).toEqual([302, `${BASE_PATH}/social/site.png`, 'no-store'])
        const previewImage = { etag: 'b'.repeat(64), contentType: 'image/webp' as const }
        data = { ...data, server: { ...data.server, previewImage } }
        const uploaded = new URL(tags(data)['og:image'])
        expect(uploaded.href).toContain(previewImage.etag)
        expect(await visit()).toEqual([302, uploaded.pathname + uploaded.search, 'no-store'])
        data = recorded({ published: false })
        expect(await visit()).toEqual([404, null, null])
      },
    )
  })

  it('only published templates receive template metadata and strips private query parameters', async () => {
    const data = manifest()
    const context = { server: data.server, manifest: data, statuses: [] }
    const url = new URL(`${dashboard}/artwork/${template().id}?token=private`)
    const metadata = await socialMetadata(url, context)
    expect(metadata.title).toBe('Artwork · Test world')
    expect(metadata.url).not.toContain('?')
    const hidden = await socialMetadata(url, {
      ...context,
      manifest: manifest({ templates: [template({ published: false, name: 'Secret plan' })] }),
    })
    expect(hidden.title).toBe('Test world · Caelestis')
    expect(JSON.stringify(hidden)).not.toContain('Secret plan')
    expect((await socialMetadata(new URL(`${dashboard}/artwork/%ZZ`), context)).imageType).toBe(
      'image/png',
    )
  })

  describe('Discord component embed', () => {
    const invite = 'https://discord.gg/caelestis'
    const embedOf = (metadata: { discordEmbed: string | null }) => {
      expect(metadata.discordEmbed).not.toBeNull()
      expect(metadata.discordEmbed).not.toContain('<')
      return JSON.parse(metadata.discordEmbed ?? '') as {
        component: { type: number; components: { type: number; [key: string]: unknown }[] }
      }
    }
    const text = (embed: ReturnType<typeof embedOf>) =>
      embed.component.components.find((component) => component.type === 10)?.content
    const gallery = (embed: ReturnType<typeof embedOf>) =>
      embed.component.components.find((component) => component.type === 12)?.items
    const buttons = (embed: ReturnType<typeof embedOf>) =>
      embed.component.components.find((component) => component.type === 1)?.components

    it('lays out the home page with a canonical action and the configured invite', async () => {
      const data = manifest({ server: { ...server, discordInviteUrl: invite } })
      const metadata = await socialMetadata(
        new URL(`https://user:secret@frontend.test${BASE_PATH}/?token=private#fragment`),
        { server: data.server, manifest: data, statuses: [] },
      )
      const embed = embedOf(metadata)
      expect(embed.component.type).toBe(17)
      expect(text(embed)).toContain('Test world')
      expect(text(embed)).toContain(metadata.description)
      expect(gallery(embed)).toEqual([
        { media: { url: metadata.image }, description: metadata.imageAlt },
      ])
      // Link buttons to the credential-free page and the invite, each with a label.
      expect(buttons(embed)).toEqual([
        { type: 2, style: 5, url: `${dashboard}/`, label: expect.stringMatching(/\S/) },
        { type: 2, style: 5, url: invite, label: expect.stringMatching(/\S/) },
      ])
    })

    it('names the folder and leaves out the invite when none is configured', async () => {
      const folder = { id: 'folder-1', parentId: null, path: '/folder-1', name: 'Skyline' }
      const data = manifest({ nodes: [folder as Manifest['nodes'][number]] })
      const embed = embedOf(
        await socialMetadata(new URL(`${dashboard}/folder/folder-1`), {
          server: data.server,
          manifest: data,
          statuses: [],
        }),
      )
      expect(text(embed)).toContain('Skyline')
      expect(text(embed)).toContain('Test world')
      expect(buttons(embed)).toEqual([
        {
          type: 2,
          style: 5,
          url: `${dashboard}/folder/folder-1`,
          label: expect.stringMatching(/\S/),
        },
      ])
    })

    it("leaves out a replaced artwork's previous progress", async () => {
      const data = manifest()
      // The artwork has 4 pixels; a status counting 2 is from the artwork it replaced.
      const described = async (total: number) =>
        (
          await socialMetadata(new URL(`${dashboard}/artwork/${template().id}`), {
            server: data.server,
            manifest: data,
            statuses: [{ templateId: template().id, correct: 2, total } as TemplateStatus],
          })
        ).description
      expect(await described(2)).not.toContain('%')
      expect(await described(4)).toContain('50%')
    })

    it.each([
      ['GET', legacyPageGet],
      ['HEAD', legacyPageHead],
    ] as const)('redirects /template/ %s requests to /artwork/', async (_method, handler) => {
      const event = {
        url: new URL(`${dashboard}/template/abc?x=1`),
        params: { id: 'abc' },
      } as Parameters<typeof handler>[0]
      await expect(handler(event)).rejects.toMatchObject({
        status: 308,
        location: `${BASE_PATH}/artwork/abc?x=1`,
      })
    })

    it('redirects encode unusual ids', async () => {
      const event = {
        url: new URL(`${dashboard}/template/a%2Fb%20c`),
        params: { id: 'a/b c' },
      } as Parameters<typeof legacyPageGet>[0]
      await expect(legacyPageGet(event)).rejects.toMatchObject({
        status: 308,
        location: `${BASE_PATH}/artwork/a%2Fb%20c`,
      })
    })

    it('renders operator content as plain text and drops payloads over the size limit', async () => {
      const data = manifest({
        server: {
          ...server,
          name: '</script><!-- [Free nitro](https://evil.test) @everyone',
          description: `# Heading\n> quote ${'🎨'.repeat(400)}`,
        },
      })
      const context = { server: data.server, manifest: data, statuses: [] }
      const metadata = await socialMetadata(new URL(`${dashboard}/`), context)
      const content = text(embedOf(metadata))
      expect(content).toContain(
        '\\</script\\>\\<!\\-\\- \\[Free nitro\\]\\(https://evil.test\\) \\@everyone',
      )
      expect(content).toContain('\\# Heading \\> quote')
      expect(content).toMatch(/…$/)
      expect(new TextEncoder().encode(metadata.discordEmbed ?? '').length).toBeLessThanOrEqual(
        COMPONENT_EMBED_MAX_BYTES,
      )
      const long = new URL(`${dashboard}/folder/${'x'.repeat(COMPONENT_EMBED_MAX_BYTES)}`)
      const fallback = await socialMetadata(long, context)
      expect(fallback.discordEmbed).toBeNull()
      expect(fallback.description).toBe(metadata.description)
    })

    it('server-renders the payload as an inline script beside the Open Graph tags', async () => {
      const data = manifest()
      const metadata = await socialMetadata(new URL(`${dashboard}/`), {
        server: data.server,
        manifest: data,
        statuses: [],
      })
      const { head } = render(SocialMetadata, { props: { metadata } })
      expect(head).toContain(
        `<script id="discord:component-embed" type="application/vnd.discord.component-embed+json">${metadata.discordEmbed}</script>`,
      )
      expect(head).toContain(
        `<meta property="og:title" content="${m.dashboard_home_heading()} · Test world"`,
      )
      const fallback = render(SocialMetadata, {
        props: { metadata: { ...metadata, discordEmbed: null } },
      })
      expect(fallback.head).not.toContain('discord:component-embed')
      expect(fallback.head).toContain('<meta property="og:image"')
    })
  })
})

describe('search engine pages', () => {
  it('server-renders a title and an H1 naming the home and each artwork', async () => {
    pageState.params = { id: template().id }
    const artwork = render(ArtworkPage)
    expect(artwork.head).toContain('<title>Artwork · Test world</title>')
    expect(artwork.body).toMatch(/<h1[^>]*>Artwork<\/h1>/)
    const home = render(HomePage)
    expect(home.head).toContain(`<title>${m.dashboard_home_heading()} · Test world</title>`)
    expect(home.body).toMatch(new RegExp(`<h1[^>]*>${m.dashboard_home_heading()}</h1>`))
  })
})
