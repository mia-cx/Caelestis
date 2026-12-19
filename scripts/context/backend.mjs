/**
 * A Caelestis backend for surfaces that read one: the backend's in-memory test app, seeded with a
 * folder of templates, served over HTTP on a free local port. Needs `@caelestis/backend` built.
 */
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const backendRequire = createRequire(new URL('../../apps/backend/package.json', import.meta.url))
const load = (specifier) => import(pathToFileURL(backendRequire.resolve(specifier)).href)

/** The administrator token the seeded backend accepts. */
export const ADMIN_TOKEN = 'CONTEXT-CAPTURE-ADMIN'

/** Templates the backend starts with: name, size, and whether painters see it yet. */
const TEMPLATES = [
  { name: 'Sunrise over the bay', width: 48, height: 32, published: true },
  { name: 'Lighthouse', width: 16, height: 40, published: true },
  { name: 'Harbour banner', width: 64, height: 16, published: false },
]

/** Where clients that take an origin-only address look for the backend (`BACKEND_MOUNT`). */
const MOUNT = '/backend'

/** Serves `app` (a fetch handler) on 127.0.0.1 and resolves to its origin and `close`. */
const serve = (app) =>
  new Promise((resolve) => {
    const server = createServer(async (incoming, outgoing) => {
      const chunks = []
      for await (const chunk of incoming) chunks.push(chunk)
      const body = ['GET', 'HEAD'].includes(incoming.method) ? undefined : Buffer.concat(chunks)
      const headers = new Headers()
      for (const [name, value] of Object.entries(incoming.headers))
        if (typeof value === 'string') headers.set(name, value)
      const response = await app.fetch(
        new Request(`http://${incoming.headers.host}${incoming.url}`, {
          method: incoming.method,
          headers,
          body,
        }),
      )
      outgoing.writeHead(response.status, Object.fromEntries(response.headers))
      outgoing.end(Buffer.from(await response.arrayBuffer()))
    })
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((done) => server.close(done)),
      })
    })
  })

/**
 * Starts the seeded backend. `url` serves it over HTTP; `fetch` answers a request directly, for a
 * tab that intercepts its requests. Either takes paths with or without the `/backend` mount.
 */
export const startBackend = async () => {
  const { createTestBackend } = await load('@caelestis/backend/testing')
  const { encodeIndexedPng } = await load('@caelestis/shared')
  const { app } = await createTestBackend({ tokens: { [ADMIN_TOKEN]: 'admin' } })
  const admin = async (path, init = {}) => {
    const headers = new Headers(init.headers)
    headers.set('authorization', `Bearer ${ADMIN_TOKEN}`)
    const response = await app.fetch(new Request(`http://backend${path}`, { ...init, headers }))
    if (!response.ok) throw new Error(`${path}: HTTP ${response.status} ${await response.text()}`)
    return response.json()
  }
  const json = (body, method = 'POST') => ({
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const folder = await admin('/admin/nodes', json({ season: 3, parentId: null, name: 'Harbour' }))
  for (const [index, { name, width, height, published }] of TEMPLATES.entries()) {
    const pixels = Uint8Array.from({ length: width * height }, (_, at) => 2 + ((at + index) % 7))
    const form = new FormData()
    const png = await encodeIndexedPng(width, height, pixels)
    form.set('png', new File([Uint8Array.from(png)], `${index}.png`, { type: 'image/png' }))
    if (index < 2) form.set('nodeId', folder.id)
    else form.set('season', '3')
    form.set('name', name)
    form.set('originX', String(1000 + index * 80))
    form.set('originY', '1000')
    const { templateId } = await admin('/admin/templates', { method: 'POST', body: form })
    if (published) await admin(`/admin/templates/${templateId}`, json({ published }, 'PATCH'))
  }
  const mounted = {
    fetch: (request) => {
      const url = new URL(request.url)
      if (url.pathname.startsWith(`${MOUNT}/`)) url.pathname = url.pathname.slice(MOUNT.length)
      return app.fetch(new Request(url, request))
    },
  }
  return { ...(await serve(mounted)), fetch: mounted.fetch }
}
