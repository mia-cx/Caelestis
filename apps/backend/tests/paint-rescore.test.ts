import { encodeIndexedPng, TRANSPARENT_INDEX } from '@caelestis/shared'
import { describe, expect, it } from 'vitest'
import { authorized, createTestBackend } from './support/backend.js'

type Backend = Awaited<ReturnType<typeof createTestBackend>>

/** A 2x1 artwork at the canvas origin, from its two palette indices. */
const artwork = async (left: number, right: number) => {
  const body = new FormData()
  const png = await encodeIndexedPng(2, 1, new Uint8Array([left, right]))
  body.set('png', new File([new Uint8Array(png)], 'art.png'))
  body.set('originX', '0')
  body.set('originY', '0')
  return body
}

const create = async (server: Backend, left: number, right: number): Promise<string> => {
  const body = await artwork(left, right)
  body.set('season', '3')
  body.set('name', 'Art')
  const response = await server.app.fetch(authorized('/admin/templates', { method: 'POST', body }))
  expect(response.status).toBe(201)
  return ((await response.json()) as { templateId: string }).templateId
}

const update = async (server: Backend, templateId: string, left: number, right: number) => {
  const response = await server.app.fetch(
    authorized(`/admin/templates/${templateId}/versions`, {
      method: 'POST',
      body: await artwork(left, right),
    }),
  )
  expect(response.status).toBe(201)
}

/** One painter's paint of both artwork pixels, in palette indices. */
const paint = async (server: Backend, eventId: string, left: number, right: number) => {
  const response = await server.app.fetch(
    authorized('/telemetry/paints', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        eventId,
        wplaceUserId: 7,
        displayName: 'Painter',
        season: 3,
        ts: Math.floor(Date.now() / 1_000),
        // Wplace numbers colours from 1; 0 is transparent.
        tiles: [{ x: 0, y: 0, pixels: { x: [0, 1], y: [0, 0], colors: [left + 1, right + 1] } }],
        painted: 2,
      }),
    }),
  )
  expect(response.status).toBe(200)
}

const credit = async (server: Backend, templateId: string) => {
  const now = Math.floor(Date.now() / 1_000)
  const range = `templateIds=${templateId}&from=${now - 86_400}&to=${now + 60}`
  const { days } = (await (
    await server.app.fetch(authorized(`/telemetry/contributions?${range}`))
  ).json()) as { days: { placed: number; correct: number }[] }
  const { painters } = (await (
    await server.app.fetch(authorized(`/telemetry/painters?${range}&limit=10`))
  ).json()) as { painters: { placed: number; correct: number }[] }
  return {
    placed: days.reduce((sum, day) => sum + day.placed, 0),
    correct: days.reduce((sum, day) => sum + day.correct, 0),
    painter: painters.map(({ placed, correct }) => ({ placed, correct })),
  }
}

describe('paint credit across template versions', () => {
  it('credits pixels painted ahead of the update that asks for them, once', async () => {
    const server = await createTestBackend()
    const templateId = await create(server, 1, 2)

    // The painter paints the new design, then the template is updated to match it.
    await paint(server, '01890f3e-7b2c-7abc-8def-0123456789a1', 3, 2)
    expect(await credit(server, templateId)).toEqual({
      placed: 2,
      correct: 1,
      painter: [{ placed: 2, correct: 1 }],
    })

    await update(server, templateId, 3, 2)
    expect(await credit(server, templateId)).toEqual({
      placed: 2,
      correct: 2,
      painter: [{ placed: 2, correct: 2 }],
    })

    // A credited pixel is spent: another version wanting it again credits nothing more.
    await update(server, templateId, 3, 4)
    await update(server, templateId, 3, 2)
    expect(await credit(server, templateId)).toEqual({
      placed: 2,
      correct: 2,
      painter: [{ placed: 2, correct: 2 }],
    })
  })

  it('keeps a miss for whichever later version wants it', async () => {
    const server = await createTestBackend()
    const templateId = await create(server, 1, 2)
    await paint(server, '01890f3e-7b2c-7abc-8def-0123456789b1', 5, 6)

    await update(server, templateId, 5, 2)
    expect((await credit(server, templateId)).correct).toBe(1)
    await update(server, templateId, 5, 6)
    expect((await credit(server, templateId)).correct).toBe(2)
  })

  it('counts no activity for a paint that placed nothing on the artwork', async () => {
    const server = await createTestBackend()
    const templateId = await create(server, 1, TRANSPARENT_INDEX)
    const response = await server.app.fetch(
      authorized('/telemetry/paints', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          eventId: '01890f3e-7b2c-7abc-8def-0123456789c1',
          wplaceUserId: 7,
          displayName: 'Painter',
          season: 3,
          ts: Math.floor(Date.now() / 1_000),
          // The transparent half and a pixel outside the artwork: neither is a placement on it.
          tiles: [{ x: 0, y: 0, pixels: { x: [1, 500], y: [0, 500], colors: [4, 4] } }],
          painted: 2,
        }),
      }),
    )
    expect(response.status).toBe(200)
    expect(await credit(server, templateId)).toEqual({ placed: 0, correct: 0, painter: [] })
  })
})
