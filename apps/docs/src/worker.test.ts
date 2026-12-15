import { describe, expect, test } from 'vitest'
import worker from './worker'

// The build output as the assets binding serves it: pages as HTML, copies beside them.
const files: Record<string, [body: string, type: string]> = {
  '/docs/': ['<h1>Caelestis</h1>', 'text/html'],
  '/docs/index.md': ['# Caelestis', 'text/markdown'],
  '/docs/start-here/getting-started/': ['<h1>Getting started</h1>', 'text/html'],
  '/docs/start-here/getting-started.md': ['# Getting started', 'text/markdown'],
  '/docs/feed/': ['<h1>Recent changes</h1>', 'text/html'],
}

const env = {
  SITE_ORIGIN: 'https://caelest.is',
  ASSETS: {
    async fetch(request: Request) {
      const file = files[new URL(request.url).pathname]
      return file
        ? new Response(file[0], { headers: { 'content-type': file[1] } })
        : new Response('Not found', { status: 404 })
    },
  },
}

const get = (path: string, headers: Record<string, string> = {}) =>
  worker.fetch(new Request(`https://caelest.is${path}`, { headers }), env)

const redirect = async (url: string) => {
  const response = await worker.fetch(new Request(url), env)
  return [response.status, response.headers.get('location')]
}

describe('docs worker', () => {
  test.each([
    [
      'an Accept header that asks for Markdown',
      '/docs/start-here/getting-started/',
      { accept: 'text/markdown' },
      '# Getting started',
    ],
    [
      'an AI agent user agent',
      '/docs/',
      { 'user-agent': 'Mozilla/5.0 (compatible; ClaudeBot/1.0)' },
      '# Caelestis',
    ],
  ])('answers %s with the Markdown copy', async (_, path, headers, body) => {
    const response = await get(path, headers)

    expect(await response.text()).toBe(body)
    expect(response.headers.get('content-type')).toBe('text/markdown; charset=utf-8')
    expect(response.headers.get('vary')).toContain('User-Agent')
  })

  test('serves browsers the HTML page', async () => {
    const response = await get('/docs/start-here/getting-started/', {
      accept: 'text/html,application/xhtml+xml',
      'user-agent': 'Mozilla/5.0 (Macintosh) Chrome/150.0',
    })

    expect(await response.text()).toBe('<h1>Getting started</h1>')
    expect(response.headers.get('vary')).toContain('Accept')
  })

  test('falls back to HTML for a page without a Markdown copy', async () => {
    const response = await get('/docs/feed/', { accept: 'text/markdown' })

    expect(response.status).toBe(200)
    expect(await response.text()).toBe('<h1>Recent changes</h1>')
  })

  test('sends the former docs host to the same page under caelest.is/docs', async () => {
    expect(await redirect('https://docs.caelest.is/')).toEqual([301, 'https://caelest.is/docs/'])
    expect(await redirect('https://docs.caelest.is/privacy/?ref=store')).toEqual([
      301,
      'https://caelest.is/docs/privacy/?ref=store',
    ])
  })

  test('forwards a moved page', async () => {
    expect(await redirect('https://caelest.is/docs/use-caelestis/userscript.md')).toEqual([
      301,
      'https://caelest.is/docs/paint/arrange-your-controls.md',
    ])
  })

  test('sends the privacy policy link from the store listings to the product site', async () => {
    expect(await redirect('https://caelest.is/docs/privacy/')).toEqual([
      301,
      'https://caelest.is/legal/privacy/',
    ])
  })
})

test('staging asks search engines to skip every page, production does not', async () => {
  const page = (staging: boolean) =>
    worker.fetch(
      new Request('https://caelest.is/docs/start-here/getting-started/'),
      staging ? { ...env, NOINDEX: 'true' } : env,
    )

  expect((await page(true)).headers.get('x-robots-tag')).toBe('noindex')
  expect((await page(false)).headers.get('x-robots-tag')).toBeNull()
})
