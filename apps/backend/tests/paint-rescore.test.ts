import {
  bucketInProgressWindow,
  encodeIndexedPng,
  type HistoryResponse,
  type Millis,
  millis,
  type PainterTotalsResponse,
  seconds,
  TRANSPARENT_INDEX,
  WORLD_TEMPLATE_SURFACE,
} from '@caelestis/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { relationalSqlStore } from '../src/adapters/relational-sql-store.js'
import { portableJobs } from '../src/server/jobs.js'
import { DirectStatusReadModel } from '../src/status-read-model/port.js'
import { RelationalHistoryStore } from '../src/telemetry/history/relational.js'
import type { PaintEventAccounting, PaintMiss } from '../src/telemetry/history/store.js'
import { authorized, createTestBackend } from './support/backend.js'
import { beforePaintCutover } from './support/paint-upgrade.js'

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
const paint = async (
  server: Backend,
  eventId: string,
  left: number,
  right: number,
  ts = Math.floor(Date.now() / 1_000),
) => {
  const response = await server.app.fetch(
    authorized('/telemetry/paints', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        eventId,
        wplaceUserId: 7,
        displayName: 'Painter',
        season: 3,
        ts,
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
  const pace = await read<{ buckets: { placed: number; correct: number }[] }>(
    server,
    `/telemetry/history?${range}`,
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
    pace: sum(pace.buckets),
  }
}

const everywhere = (placed: number, correct: number) => ({
  contributions: { placed, correct },
  leaderboard: { placed, correct },
  painters: { placed, correct },
  history: { placed, correct },
  pace: { placed, correct },
})

/** A server with one historical minute, now seven hours into its first new day. */
const upgraded = async () => {
  const stores = beforePaintCutover()
  const server = await createTestBackend({ stores })
  const templateId = await create(server, 1, 2)
  await stores.connection
    .prepare('INSERT INTO telemetry_buckets VALUES (?, 60, 120, 1, 1, 0)')
    .bind(templateId)
    .run()
  await stores.connection.prepare('UPDATE painter_bucket_collection SET since_s = 0').run()
  stores.upgrade()
  const row = await stores.connection
    .prepare('SELECT since_s FROM paint_cutover')
    .first<{ since_s: number }>()
  if (!row) throw new Error('Missing cutover')
  const start = row.since_s
  const clock = vi.spyOn(Date, 'now').mockReturnValue((start + 7 * 3600) * 1000)
  return { server, templateId, start, clock, connection: stores.connection }
}

describe('paint credit across template versions', () => {
  it.each(['template', 'folder'])(
    'removes historical and new paint when deleting a %s',
    async (kind) => {
      const { server, templateId, start, connection } = await upgraded()
      await paint(server, '01890f3e-7b2c-7abc-8def-0123456789a3', 1, 3, start + 120)
      await update(server, templateId, 1, 3)
      const scope = { templateIds: [templateId], includeUnpublished: true }
      expect(await server.sql.readContributions(scope)).toMatchObject([{ placed: 2, correct: 2 }])
      if (kind === 'folder') {
        const id = '01890f3e-7b2c-7abc-8def-0123456789a4'
        await server.sql.insertNode({
          id,
          name: 'Folder',
          slug: 'folder',
          season: 3,
          surface: WORLD_TEMPLATE_SURFACE,
          parentId: null,
          description: null,
          createdAt: millis(Date.now()),
        })
        await server.sql.updateTemplate(templateId, { nodeId: id }, millis(Date.now()))
        await server.sql.deleteNodeCascade(id, { nodes: 1, templates: 1 })
      } else {
        const template = await server.sql.readTemplate(templateId)
        if (!template?.currentVersionId) throw new Error('Missing template')
        expect(
          await server.sql.deleteTemplate(templateId, {
            versionId: template.currentVersionId,
            updatedAt: template.updatedAt,
          }),
        ).toBe(true)
      }
      expect(await server.sql.readContributions(scope)).toEqual([])
      expect(
        await server.sql.readBuckets({
          ...scope,
          fromSeconds: seconds(0),
          toSeconds: seconds(start + 600),
          resolution: 300,
        }),
      ).toEqual([])
      for (const table of ['paint_misses', 'paint_rescores'])
        expect(
          await connection
            .prepare(`SELECT 1 FROM ${table} WHERE template_id = ?`)
            .bind(templateId)
            .first(),
        ).toBeNull()
    },
  )
  it('fits a scattered paint within D1 Free on upgrade day and when reported late', async () => {
    const { server, templateId, start, clock, connection } = await upgraded()
    const tiles = Array.from({ length: 42 }, (_, x) => ({
      x,
      y: 0,
      pixels: { x: [0], y: [0], colors: [2] },
    }))
    const ts = start - 600
    const queries = vi.spyOn(connection, 'execute')
    for (const [index, now] of [ts, start + 7 * 3600].entries()) {
      clock.mockReturnValue(now * 1000)
      queries.mockClear()
      const response = await server.app.fetch(
        authorized('/telemetry/paints', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            eventId: `01890f3e-7b2c-7abc-8def-0123456789a${index}`,
            wplaceUserId: 7,
            displayName: 'Painter',
            season: 3,
            ts,
            tiles,
            painted: tiles.length,
          }),
        }),
      )
      expect(await response.json()).toMatchObject({ accepted: true, partial: false })
      // The in-process SQLite adapter omits D1's extra archive guard.
      expect(queries.mock.calls.length).toBeLessThanOrEqual(49)
      expect(queries.mock.calls.every(([, , args]) => args.length <= 100)).toBe(true)
    }
    expect(
      await server.sql.readBuckets({
        templateIds: [templateId],
        resolution: 60,
        fromSeconds: seconds(ts),
        toSeconds: seconds(start),
      }),
    ).toMatchObject([{ placed: 2, correct: 2 }])
  })
  it('keeps a late paint in a three-minute progress window before and after folding', async () => {
    const { server, templateId, start } = await upgraded()
    const progressWindow = { start: seconds(start + 60), end: seconds(start + 240) }
    await server.sql.updateTemplate(templateId, { progressWindow }, millis(Date.now()))
    await paint(server, '01890f3e-7b2c-7abc-8def-0123456789a3', 1, 3, start + 120)
    const range = `templateIds=${templateId}&from=${start}&to=${start + 600}`
    const check = async () => {
      for (const route of ['history', 'painter-history']) {
        const { buckets } = await read<HistoryResponse>(
          server,
          `/telemetry/${route}?${range}&painters=7`,
        )
        expect(
          buckets.filter((bucket) => bucketInProgressWindow(bucket, progressWindow)),
        ).toMatchObject([{ placed: 2 }])
      }
      expect(
        await read(
          server,
          `/telemetry/painters?${range}&windows=${progressWindow.start}:${progressWindow.end}:0&limit=10`,
        ),
      ).toMatchObject({ painters: [{ placed: 2 }] })
    }
    await check()
    await server.sql.foldPaintHistory(seconds(start + 32 * DAY))
    await check()
  })
  it('keeps the original permanent coverage start on both historical graphs', async () => {
    const { server, templateId } = await upgraded()
    for (const route of ['history', 'painter-history']) {
      expect(
        await read(
          server,
          `/telemetry/${route}?templateIds=${templateId}&painters=7&from=1&to=600&maxResolution=21600`,
        ),
      ).toMatchObject({ resolution: 21600, coverageStart: 1 })
    }
  })

  it('assigns paint to the same page in the picker and both histories by retained bucket start', async () => {
    const { server, templateId, start, clock } = await upgraded()
    clock.mockReturnValue((start + 120) * 1000)
    await paint(server, '01890f3e-7b2c-7abc-8def-0123456789a2', 1, 2, start + 120)
    clock.mockReturnValue((start + 7 * 3600) * 1000)
    // Split before the minute, then through it. An overlap check would count it twice.
    for (const [from, to, expected] of [
      [0, 90, 0],
      [90, 600, 2],
      [0, 150, 2],
      [150, 600, 0],
    ] as const) {
      const range = `templateIds=${templateId}&from=${start + from}&to=${start + to}`
      const { painters } = await read<PainterTotalsResponse>(
        server,
        `/telemetry/painters?${range}&limit=10`,
      )
      const placed = painters[0]?.placed ?? 0
      expect(placed).toBe(expected)
      for (const route of ['history', 'painter-history']) {
        const { buckets } = await read<HistoryResponse>(
          server,
          `/telemetry/${route}?${range}&painters=7&maxResolution=300`,
        )
        expect(buckets.reduce((sum, bucket) => sum + bucket.placed, 0)).toBe(placed)
      }
    }
  })

  it('combines on-time and late paint on an exact grid after upgrade', async () => {
    const { server, templateId, start, clock } = await upgraded()
    clock.mockReturnValue((start + 120) * 1000)
    await paint(server, '01890f3e-7b2c-7abc-8def-0123456789a2', 1, 2, start + 120)
    clock.mockReturnValue((start + 7 * 3600) * 1000)
    await paint(server, '01890f3e-7b2c-7abc-8def-0123456789a3', 1, 3, start + 120)
    const url = `/telemetry/history?templateIds=${templateId}&from=${start}&to=${start + 600}`
    for (const param of ['maxResolution', 'resolution']) {
      expect(await read(server, `${url}&${param}=300`)).toMatchObject({
        buckets: [{ placed: 4, correct: 3 }],
      })
    }
  })
  it('keeps reporter maxima without counting a correction twice after migration', async () => {
    const stores = beforePaintCutover()
    const server = await createTestBackend({ stores })
    const templateId = await create(server, 1, 2)
    const now = Math.floor(Date.now() / 1_000)
    const day = now - (now % DAY)
    const minute = now - (now % 60)
    const templateStart = now - (now % 300)
    const { connection } = stores
    await connection.batch([
      connection
        .prepare(`INSERT INTO paint_misses
        (template_id, event_id, part, version_id, wplace_user_id, reported_with_token, occurred_at_s, painter_resolution, pixels)
        SELECT id, 'old', 0, current_version_id, 7, ?, ?, 60, '[[0,0,0,0,3,1],[0,0,1,0,4,1]]'
        FROM templates WHERE id = ?`)
        .bind('a'.repeat(64), now, templateId),
      connection
        .prepare(`INSERT INTO painter_telemetry_buckets
        (template_id,wplace_user_id,resolution,bucket_start_s,placed,correct,repairs)
        VALUES (?,7,60,?,5,3,2)`)
        .bind(templateId, minute),
      connection
        .prepare(`INSERT INTO contributions (
        template_id, wplace_user_id, day_s, reported_with_token, reported_by_user_id, placed, correct, repairs
      ) VALUES (?, 7, ?, ?, 7, 5, 3, 2), (?, 7, ?, ?, 8, 4, 4, 4)`)
        .bind(templateId, day, 'a'.repeat(64), templateId, day, 'b'.repeat(64)),
      connection
        .prepare('INSERT INTO telemetry_buckets VALUES (?, 300, ?, 5, 3, 2)')
        .bind(templateId, templateStart),
    ])
    stores.upgrade()
    const query = { templateIds: [templateId], includeUnpublished: true }
    expect(await server.sql.readContributions(query)).toMatchObject([
      { placed: 5, correct: 4, repairs: 4 },
    ])
    // Another reporter already counted the first correction. It cannot turn 4/5 into 5/5.
    await update(server, templateId, 3, 2)
    expect(await credit(server, templateId)).toEqual(everywhere(5, 4))
    await update(server, templateId, 3, 4)
    expect(await credit(server, templateId)).toEqual(everywhere(5, 5))
    expect(await server.sql.readLeaderboard(query, 1)).toMatchObject([
      { placed: 5, correct: 5, repairs: 4 },
    ])
    const range = {
      templateIds: [templateId],
      resolution: 300,
      fromSeconds: seconds(templateStart),
      toSeconds: seconds(templateStart + 300),
    }
    expect(await server.sql.readBuckets({ ...range, exact: true })).toMatchObject([
      { placed: 5, correct: 5 },
    ])
    await server.sql.applyPaintEvent('wrong', 7, 'Painter', millis(now * 1000), {
      reporterTokenHash: 'a'.repeat(64),
      painterBuckets: [
        {
          templateId,
          wplaceUserId: 7,
          bucketStart: seconds(minute),
          resolution: 60,
          placed: 1,
          correct: 0,
          repairs: 0,
        },
      ],
    })
    expect(await credit(server, templateId)).toEqual(everywhere(6, 5))
  })

  it('ignores a report beyond the clock grace period, including its later credits', async () => {
    const server = await createTestBackend()
    const templateId = await create(server, 1, 2)
    const now = Math.floor(Date.now() / 1_000)
    vi.spyOn(Date, 'now').mockReturnValue(now * 1_000)
    await paint(server, '01890f3e-7b2c-7abc-8def-0123456789a4', 1, 3, now + 31)
    await update(server, templateId, 1, 3)
    expect(await credit(server, templateId)).toEqual(everywhere(0, 0))
  })

  it('counts a late report alongside an earlier minute that has yet to fold', async () => {
    const server = await createTestBackend()
    const templateId = await create(server, 1, 2)
    const at = Math.floor(Date.now() / 1_000)
    await paint(server, '01890f3e-7b2c-7abc-8def-0123456789a2', 1, 2, at)
    vi.spyOn(Date, 'now').mockReturnValue((at + 7 * 3_600) * 1_000)
    await paint(server, '01890f3e-7b2c-7abc-8def-0123456789a3', 1, 3, at)
    expect(await credit(server, templateId)).toEqual(everywhere(4, 3))
    await portableJobs(server, { season: 3, tileGc: 'dry-run' }, async () => {}).rescore()
    expect(await credit(server, templateId)).toEqual(everywhere(4, 3))
    await update(server, templateId, 1, 3)
    expect(await credit(server, templateId)).toEqual(everywhere(4, 4))
  })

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

  it('retains the original event, reporter, bucket and amount for a filled hole after gc', async () => {
    const server = await createTestBackend()
    const templateId = await create(server, 1, TRANSPARENT_INDEX, 2)
    const eventId = '01890f3e-7b2c-7abc-8def-0123456789d2'
    const ts = Math.floor(Date.now() / 1000)
    await server.app.fetch(
      authorized('/telemetry/paints', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          eventId,
          wplaceUserId: 7,
          displayName: 'Painter',
          season: 3,
          ts,
          tiles: [{ x: 0, y: 0, pixels: { x: [1], y: [0], colors: [5] } }],
          painted: 1,
        }),
      }),
    )
    expect(await credit(server, templateId)).toEqual(everywhere(0, 0))
    await update(server, templateId, 1, 4, 2)
    await server.sql.prunePaintMisses(seconds(ts + 1))
    expect(await credit(server, templateId)).toEqual(everywhere(1, 1))
    const row = await server.connection
      .prepare(`
      SELECT r.* FROM applied_events e JOIN paint_rescores r ON e.event_id = r.event_id
      WHERE e.event_id = ? AND json_extract(e.accounting_json, '$.reporterTokenHash') = r.reported_with_token
    `)
      .bind(eventId)
      .first()
    expect(row).toMatchObject({
      template_id: templateId,
      wplace_user_id: 7,
      occurred_at_s: ts,
      resolution: 60,
      added: 1,
      corrected: 0,
    })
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

  it('spreads a rescore too large for one query budget over the update and the rescore job', async () => {
    const server = await createTestBackend()
    const templateId = await create(server, 1, 2)
    // The update reaches only part of the backlog.
    const paints = 170
    for (let index = 0; index < paints; index++)
      await paint(server, `01890f3e-7b2c-7abc-8def-${String(index).padStart(12, '0')}`, 3, 2)

    await update(server, templateId, 3, 2)
    const afterUpdate = (await credit(server, templateId)).contributions.correct
    expect(afterUpdate).toBeGreaterThan(paints)
    expect(afterUpdate).toBeLessThan(2 * paints)

    const statusReadModel = new DirectStatusReadModel(server.sql)
    const notify = vi.spyOn(statusReadModel, 'notifyDashboardChange')
    const jobs = portableJobs(
      { ...server, statusReadModel },
      { season: 3, tileGc: 'dry-run' },
      async () => {},
    )
    await jobs.rescore()
    expect(await credit(server, templateId)).toEqual(everywhere(2 * paints, 2 * paints))
    await jobs.rescore()
    expect(notify.mock.calls).toEqual([[3]])
  })

  it('credits a paint whose misses outgrow one bound value across several calls', async () => {
    const server = await createTestBackend()
    // 102,400 pixels: their stored misses bind about 1.85 MB, past one call's share of D1's 2 MB.
    const [width, height] = [256, 400]
    const solid = async (index: number) => {
      const body = new FormData()
      const png = await encodeIndexedPng(width, height, new Uint8Array(width * height).fill(index))
      body.set('png', new File([new Uint8Array(png)], 'art.png'))
      body.set('originX', '0')
      body.set('originY', '0')
      return body
    }
    const body = await solid(1)
    body.set('season', '3')
    body.set('name', 'Large')
    const created = await server.app.fetch(authorized('/admin/templates', { method: 'POST', body }))
    expect(created.status).toBe(201)
    const { templateId } = (await created.json()) as { templateId: string }
    const xs = Array.from({ length: width * height }, (_, index) => index % width)
    const ys = Array.from({ length: width * height }, (_, index) => Math.floor(index / width))
    const painted = await server.app.fetch(
      authorized('/telemetry/paints', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          eventId: '01890f3e-7b2c-7abc-8def-0123456789f2',
          wplaceUserId: 7,
          displayName: 'Painter',
          season: 3,
          ts: Math.floor(Date.now() / 1_000),
          tiles: [{ x: 0, y: 0, pixels: { x: xs, y: ys, colors: xs.map(() => 3) } }],
          painted: xs.length,
        }),
      }),
    )
    expect(painted.status).toBe(200)

    const updated = await server.app.fetch(
      authorized(`/admin/templates/${templateId}/versions`, {
        method: 'POST',
        body: await solid(2),
      }),
    )
    expect(updated.status).toBe(201)
    expect((await credit(server, templateId)).contributions).toEqual({
      placed: width * height,
      correct: width * height,
    })
  })

  it('finishes a failed rescore on the next rescore job', async () => {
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

    await portableJobs(server, { season: 3, tileGc: 'dry-run' }, async () => {}).rescore()
    expect(await credit(server, templateId)).toEqual(everywhere(2, 2))
  })
})
