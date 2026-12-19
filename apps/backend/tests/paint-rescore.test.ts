import { encodeIndexedPng, type Millis, TRANSPARENT_INDEX } from '@caelestis/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { relationalSqlStore } from '../src/adapters/relational-sql-store.js'
import { portableJobs } from '../src/server/jobs.js'
import { RelationalHistoryStore } from '../src/telemetry/history/relational.js'
import type { PaintEventAccounting, PaintMiss } from '../src/telemetry/history/store.js'
import { authorized, createTestBackend } from './support/backend.js'

type Backend = Awaited<ReturnType<typeof createTestBackend>>

const DAY = 86_400

afterEach(() => vi.restoreAllMocks())

/** A one-row artwork at the canvas origin, from its palette indices. */
const artwork = async (...row: number[]) => {
  const body = new FormData()
  const png = await encodeIndexedPng(row.length, 1, new Uint8Array(row))
  body.set('png', new File([new Uint8Array(png)], 'art.png'))
  body.set('originX', '0')
  body.set('originY', '0')
  return body
}

const create = async (server: Backend, ...row: number[]): Promise<string> => {
  const body = await artwork(...row)
  body.set('season', '3')
  body.set('name', 'Art')
  const response = await server.app.fetch(authorized('/admin/templates', { method: 'POST', body }))
  expect(response.status).toBe(201)
  return ((await response.json()) as { templateId: string }).templateId
}

const update = async (server: Backend, templateId: string, ...row: number[]) => {
  const response = await server.app.fetch(
    authorized(`/admin/templates/${templateId}/versions`, {
      method: 'POST',
      body: await artwork(...row),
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

const read = async <Body>(server: Backend, path: string): Promise<Body> =>
  (await (await server.app.fetch(authorized(path))).json()) as Body

/** The painter's credit on a template through every read a dashboard draws it from. */
const credit = async (server: Backend, templateId: string) => {
  const now = Math.floor(Date.now() / 1_000)
  // From the start of yesterday, so contribution days stay inside the range across midnight.
  const range = `templateIds=${templateId}&from=${Math.floor(now / DAY) * DAY - DAY}&to=${now + 60}`
  const { days } = await read<{ days: { placed: number; correct: number }[] }>(
    server,
    `/telemetry/contributions?${range}`,
  )
  const { entries } = await read<{ entries: { placed: number; correct: number }[] }>(
    server,
    `/telemetry/leaderboard?season=3&templateIds=${templateId}`,
  )
  const { painters } = await read<{ painters: { placed: number; correct: number }[] }>(
    server,
    `/telemetry/painters?${range}&limit=10`,
  )
  const { buckets } = await read<{ buckets: { placed: number; correct: number }[] }>(
    server,
    `/telemetry/painter-history?${range}&painters=7`,
  )
  const sum = (rows: readonly { placed: number; correct: number }[]) => ({
    placed: rows.reduce((total, row) => total + row.placed, 0),
    correct: rows.reduce((total, row) => total + row.correct, 0),
  })
  return {
    contributions: sum(days),
    leaderboard: sum(entries),
    painters: sum(painters),
    history: sum(buckets),
  }
}

const everywhere = (placed: number, correct: number) => ({
  contributions: { placed, correct },
  leaderboard: { placed, correct },
  painters: { placed, correct },
  history: { placed, correct },
})

describe('paint credit across template versions', () => {
  it('credits pixels painted ahead of the update that asks for them, once', async () => {
    const server = await createTestBackend()
    const templateId = await create(server, 1, 2)

    // The painter paints the new design, then the template is updated to match it.
    await paint(server, '01890f3e-7b2c-7abc-8def-0123456789a1', 3, 2)
    expect(await credit(server, templateId)).toEqual(everywhere(2, 1))

    await update(server, templateId, 3, 2)
    expect(await credit(server, templateId)).toEqual(everywhere(2, 2))

    // A credited pixel is spent: another version wanting it again credits nothing more.
    await update(server, templateId, 3, 4)
    await update(server, templateId, 3, 2)
    expect(await credit(server, templateId)).toEqual(everywhere(2, 2))
  })

  it('keeps a miss for whichever later version wants it', async () => {
    const server = await createTestBackend()
    const templateId = await create(server, 1, 2)
    await paint(server, '01890f3e-7b2c-7abc-8def-0123456789b1', 5, 6)

    await update(server, templateId, 5, 2)
    expect((await credit(server, templateId)).contributions.correct).toBe(1)
    await update(server, templateId, 5, 6)
    expect(await credit(server, templateId)).toEqual(everywhere(2, 2))
  })

  it('credits a hole painted ahead of the update that fills it', async () => {
    const server = await createTestBackend()
    // An upload is cropped to its opaque pixels, so the hole sits inside the artwork's bounds.
    const templateId = await create(server, 1, TRANSPARENT_INDEX, 1)
    await paint(server, '01890f3e-7b2c-7abc-8def-0123456789c1', 1, 4)
    expect(await credit(server, templateId)).toEqual(everywhere(1, 1))

    await update(server, templateId, 1, 4, 1)
    expect(await credit(server, templateId)).toEqual(everywhere(2, 2))
  })

  it('counts no activity for a paint that placed nothing on the artwork', async () => {
    const server = await createTestBackend()
    const templateId = await create(server, 1, TRANSPARENT_INDEX)
    const response = await server.app.fetch(
      authorized('/telemetry/paints', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          eventId: '01890f3e-7b2c-7abc-8def-0123456789d1',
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
    expect(await credit(server, templateId)).toEqual(everywhere(0, 0))
  })

  it('credits a paint scored against the version an update replaced while it was in flight', async () => {
    let beforeApply: (() => Promise<void>) | undefined
    class UpdateMidPaint extends RelationalHistoryStore {
      override async applyPaintEvent(
        eventId: string,
        wplaceUserId: number,
        displayName: string,
        seenAt: Millis,
        accounting: PaintEventAccounting,
        misses?: readonly PaintMiss[],
      ) {
        const hook = beforeApply
        beforeApply = undefined
        await hook?.()
        return super.applyPaintEvent(eventId, wplaceUserId, displayName, seenAt, accounting, misses)
      }
    }
    const server = await createTestBackend({
      sql: (connection) => relationalSqlStore(connection, { history: UpdateMidPaint }),
    })
    const templateId = await create(server, 1, 2)
    // The update commits and rescores after the paint was scored, before its misses are stored.
    beforeApply = () => update(server, templateId, 3, 2)
    await paint(server, '01890f3e-7b2c-7abc-8def-0123456789e1', 3, 2)
    expect(await credit(server, templateId)).toEqual(everywhere(2, 2))
  })

  it('spreads a rescore too large for one query budget over the update and the next gc run', async () => {
    const server = await createTestBackend()
    const templateId = await create(server, 1, 2)
    // Each paint's credit costs three statements: twelve of them overrun one rescore's budget.
    const paints = 12
    for (let index = 0; index < paints; index++)
      await paint(
        server,
        `01890f3e-7b2c-7abc-8def-0123456790${String(index).padStart(2, '0')}`,
        3,
        2,
      )

    await update(server, templateId, 3, 2)
    const afterUpdate = (await credit(server, templateId)).contributions.correct
    expect(afterUpdate).toBeGreaterThan(paints)
    expect(afterUpdate).toBeLessThan(2 * paints)

    await portableJobs(server, { season: 3, tileGc: 'dry-run' }, async () => {}).gc()
    expect(await credit(server, templateId)).toEqual(everywhere(2 * paints, 2 * paints))
  })

  it('finishes a failed rescore on the next gc run', async () => {
    let failing = false
    class FailingRescore extends RelationalHistoryStore {
      override async readPaintMisses(
        ...args: Parameters<RelationalHistoryStore['readPaintMisses']>
      ) {
        if (failing) throw new Error('database unavailable')
        return super.readPaintMisses(...args)
      }
    }
    const server = await createTestBackend({
      sql: (connection) => relationalSqlStore(connection, { history: FailingRescore }),
    })
    const templateId = await create(server, 1, 2)
    await paint(server, '01890f3e-7b2c-7abc-8def-0123456789f1', 3, 2)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    failing = true
    await update(server, templateId, 3, 2)
    failing = false
    expect((await credit(server, templateId)).contributions.correct).toBe(1)

    const jobs = portableJobs(server, { season: 3, tileGc: 'dry-run' }, async () => {})
    await jobs.gc()
    expect(await credit(server, templateId)).toEqual(everywhere(2, 2))
  })
})
