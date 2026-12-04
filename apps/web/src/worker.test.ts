import { expect, test } from 'vitest'
import worker from './worker'

const env = {
  ASSETS: {
    async fetch(request: Request) {
      return new Response(`file ${new URL(request.url).pathname}`)
    },
  },
}

const visit = async (url: string, staging = false) => {
  const response = await worker.fetch(new Request(url), staging ? { ...env, NOINDEX: 'true' } : env)
  return { status: response.status, location: response.headers.get('location'), response }
}

test('sends www to the bare host, path and query kept', async () => {
  expect(await visit('https://www.caelest.is/legal/privacy/?ref=1')).toMatchObject({
    status: 301,
    location: 'https://caelest.is/legal/privacy/?ref=1',
  })
})

test.each([
  ['/artwork/abc?x=1', '/frontend/artwork/abc?x=1'],
  ['/template/abc', '/frontend/template/abc'],
  ['/folder/f1', '/frontend/folder/f1'],
  ['/social/template/abc.gif?v=2', '/frontend/social/template/abc.gif?v=2'],
  ['/admin/accounts', '/frontend/admin/accounts'],
  ['/api/v1/manifest', '/frontend/api/v1/manifest'],
])('keeps the old dashboard link %s working', async (path, moved) => {
  expect(await visit(`https://caelest.is${path}`)).toMatchObject({
    status: 308,
    location: `https://caelest.is${moved}`,
  })
})

test('serves the site for every other path', async () => {
  const { status, response } = await visit('https://caelest.is/artworks')

  expect(status).toBe(200)
  expect(await response.text()).toBe('file /artworks')
})

test('staging asks search engines to skip every page, production does not', async () => {
  expect((await visit('https://caelest.is/', true)).response.headers.get('x-robots-tag')).toBe(
    'noindex',
  )
  expect((await visit('https://caelest.is/')).response.headers.get('x-robots-tag')).toBeNull()
})
