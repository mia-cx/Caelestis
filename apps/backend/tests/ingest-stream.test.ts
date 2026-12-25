import { encodeIndexedPng, millis, sha256Hex, TRANSPARENT_INDEX } from '@caelestis/shared'
import { afterEach, expect, it, vi } from 'vitest'
import { hashToken } from '../src/auth/tokens.js'
import { authorized, createTestBackend } from './support/backend.js'

type Backend = Awaited<ReturnType<typeof createTestBackend>>
type Row = readonly number[]

const _ = TRANSPARENT_INDEX
const SEASON = 3
/**
 * One more than a server that stored images asked for: the first offer of a canvas it knows after
 * the artwork on it changed, before the server has read the tile itself.
 */
const UPLOADS = 6 + 1
const START = Date.parse('2026-12-20T12:00:00Z')

afterEach(() => vi.restoreAllMocks())

/** A canvas tile whose first pixels are `row`. */
const canvas = async (row: Row) => {
  const indices = new Uint8Array(1_000_000).fill(TRANSPARENT_INDEX)
  indices.set(row)
  const bytes = await encodeIndexedPng(1000, 1000, indices)
  return { bytes, hash: await sha256Hex(bytes) }
}

/** Wplace as the server reaches it: a tile answers once it is opened, with what painters see. */
const wplace = () => {
  const shown = new Map<string, Uint8Array>()
  const open = new Set<string>()
  const fetch: typeof globalThis.fetch = async (input) => {
    const tile = /tiles\/(\d+\/\d+)\.png$/.exec(String(input))?.[1]
    const bytes = tile !== undefined && open.has(tile) ? shown.get(tile) : undefined
    return bytes === undefined
      ? new Response(null, { status: 503 })
      : new Response(new Uint8Array(bytes))
  }
  return { fetch, shown, open }
}

/**
 * Painters reporting to one server for an hour, each as its userscript would: it offers every tile
 * it sees and uploads the ones the server wants. `updated` runs once the mural's artwork changed.
 */
const play = async (
  server: Backend,
  world: ReturnType<typeof wplace>,
  updated: (versionId: string) => Promise<void>,
) => {
  let now = START
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  const minutes = (count: number) => {
    now += count * 60_000
  }
  const painterToken = 'PAINTER'
  await server.sql.insertAccessToken({
    tokenHash: await hashToken(painterToken),
    label: 'painters',
    scope: 'report',
    createdWithToken: 'a'.repeat(64),
    createdAt: millis(1),
  })
  const send = async (admin: boolean, path: string, init: RequestInit): Promise<unknown> => {
    const headers = {
      ...init.headers,
      ...(admin ? {} : { authorization: `Bearer ${painterToken}` }),
    }
    const response = await server.app.fetch(authorized(path, { ...init, headers }))
    expect(response.ok, `${path}: ${response.status}`).toBe(true)
    return response.json()
  }
  const json = (body: unknown): RequestInit => ({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

  const names = new Map<string, string>()
  const upload = async (path: string, row: Row, left: number, fields: Record<string, string>) => {
    const body = new FormData()
    const png = await encodeIndexedPng(row.length, 1, new Uint8Array(row))
    body.set('png', new File([new Uint8Array(png)], 'art.png'))
    body.set('originX', String(left))
    body.set('originY', '0')
    for (const [name, value] of Object.entries(fields)) body.set(name, value)
    return (await send(true, path, { method: 'POST', body })) as {
      templateId: string
      versionId: string
    }
  }
  const create = async (name: string, row: Row, left: number, published: boolean) => {
    const made = await upload('/admin/templates', row, left, { season: String(SEASON), name })
    names.set(made.templateId, name).set(made.versionId, `${name} v1`)
    if (published)
      await send(true, `/admin/templates/${made.templateId}`, {
        ...json({ published }),
        method: 'PATCH',
      })
    return made.templateId
  }

  let uploads = 0
  const see = async (
    user: number,
    tile: string,
    { bytes, hash }: Awaited<ReturnType<typeof canvas>>,
    admin = false,
  ) => {
    const identity = { wplaceUserId: user, displayName: `Painter ${user}` }
    const ts = Math.floor(now / 1000)
    world.shown.set(tile, bytes)
    const { wanted } = (await send(
      admin,
      '/telemetry/tiles/offers',
      json({ ...identity, season: SEASON, offers: [{ tile, sha256: hash, ts }] }),
    )) as { wanted: string[] }
    if (!wanted.includes(tile)) return
    uploads++
    await send(admin, `/telemetry/tiles/${tile}/${hash}`, {
      method: 'PUT',
      body: new Uint8Array(bytes),
      headers: {
        'x-caelestis-season': String(SEASON),
        'x-caelestis-observed-at': String(ts),
        'x-caelestis-wplace-user-id': String(user),
        'x-caelestis-display-name': identity.displayName,
      },
    })
  }
  let paints = 0
  const paint = (user: number, x: number, row: Row, admin = false) =>
    send(
      admin,
      '/telemetry/paints',
      json({
        eventId: `01890f3e-7b2c-7abc-8def-${String(++paints).padStart(12, '0')}`,
        wplaceUserId: user,
        displayName: `Painter ${user}`,
        season: SEASON,
        ts: Math.floor(now / 1000),
        // Wplace numbers colours from 1; 0 is transparent.
        tiles: [
          {
            x: 0,
            y: 0,
            pixels: {
              x: row.map((_colour, at) => x + at),
              y: row.map(() => 0),
              colors: row.map((colour) => colour + 1),
            },
          },
        ],
        painted: row.length,
      }),
    )

  // A mural over two tiles, a badge over its start, and a draft only administrators see.
  const mural = await create('mural', [1, 1, 1, _, 2, 2, ...Array(994).fill(1), 3, 3], 0, true)
  const badge = await create('badge', [2, 1], 1, true)
  const draft = await create('draft', [4, 4, 4], 0, false)

  const empty = await canvas([])
  const griefed = await canvas([5, 5, 1, 5, 2])
  await see(41, '0/0', empty)
  await see(42, '0/0', empty)
  await see(41, '1/0', await canvas([3, 2]))
  minutes(5)
  await paint(41, 0, [1, 1])
  await see(43, '0/0', griefed)
  minutes(5)
  // Repairs of both templates, a wrong colour, and a hole a later version fills.
  await paint(41, 0, [1, 1, 1, 6, 1])
  await paint(42, 1, [2])
  const repaired = await canvas([1, 1, 1, 6, 1])
  await see(41, '0/0', repaired)
  await see(44, '0/0', repaired)
  minutes(5)
  // The canvas returns to a state seen before.
  await see(42, '0/0', griefed)
  await paint(42, 0, [1])
  minutes(5)
  // An administrator watches the same tile, and repairs the draft.
  await see(7, '0/0', griefed, true)
  await paint(7, 0, [4, 4], true)
  minutes(5)
  // New artwork over canvas everyone has reported already. Painters offer one of its two tiles
  // again; only the server itself looks at the other, whose image it once would have kept.
  world.open.add('1/0')
  const version = await upload(
    `/admin/templates/${mural}/versions`,
    [5, 1, 1, 6, 2, 2, ...Array(994).fill(1), 3, 3],
    0,
    {},
  )
  names.set(version.versionId, 'mural v2')
  await updated(version.versionId)
  await see(43, '0/0', griefed)
  minutes(5)
  await paint(43, 1, [1, 1, 6])
  await see(43, '0/0', await canvas([5, 1, 1, 6, 2, 2]))
  minutes(5)
  await see(41, '1/0', await canvas([3, 3]))
  return { templates: { mural, badge, draft }, names, uploads: () => uploads, send }
}

/** Random ids, and counters that also move when the server reads a tile itself. */
const BOOKKEEPING = new Set([
  'claim_id',
  'alarm_id',
  'commit_order',
  'revision',
  'observation_revision',
])

/** Everything the reports left behind that a reader can see, with names for the random ids. */
const outcome = async (server: Backend, stream: Awaited<ReturnType<typeof play>>) => {
  const named = (value: unknown): unknown =>
    JSON.parse(
      [...stream.names].reduce(
        (text, [id, name]) => text.replaceAll(id, name),
        JSON.stringify(value),
      ),
    )
  const table = async (name: string) => {
    const { results } = await server.connection.prepare(`SELECT * FROM ${name}`).all()
    return (named(results) as Record<string, unknown>[])
      .map((row) =>
        Object.entries(row)
          .filter(([column]) => !BOOKKEEPING.has(column))
          .map(([, value]) => value)
          .join(' | '),
      )
      .sort()
  }
  const get = async (path: string) => named(await stream.send(true, path, {}))
  const { templates } = stream
  const range = `from=${START / 1000 - 3_600}&to=${START / 1000 + 7_200}`
  const masks: Record<string, string> = {}
  for (const { template_id, version_id } of (
    await server.connection
      .prepare('SELECT id AS template_id, current_version_id AS version_id FROM templates')
      .all<{ template_id: string; version_id: string }>()
  ).results) {
    const response = await server.app.fetch(
      authorized(
        `/telemetry/templates/${template_id}/versions/${version_id}/tiles/0/0/mismatches?season=${SEASON}`,
      ),
    )
    masks[stream.names.get(version_id) ?? ''] = response.ok
      ? await sha256Hex(new Uint8Array(await response.arrayBuffer()))
      : String(response.status)
  }
  return {
    history: await table('tile_history'),
    canvas: await table('canvas_tiles'),
    statuses: await table('template_tile_statuses'),
    alarms: await table('template_alarm_states'),
    painters: await table('painter_telemetry_buckets'),
    contributions: await table('contributions'),
    misses: await table('paint_misses'),
    masks,
    status: ((await get(`/telemetry/status?season=${SEASON}`)) as { templates: unknown }).templates,
    canvasReads: await get(`/telemetry/canvas?season=${SEASON}`),
    leaderboard: await get(
      `/telemetry/leaderboard?season=${SEASON}&templateIds=${Object.values(templates).join()}`,
    ),
    progress: await Promise.all(
      Object.values(templates).map((id) => get(`/telemetry/progress/${id}?${range}`)),
    ),
  }
}

it('records a stream of reports as it did when servers stored canvas images, storing none', async () => {
  const world = wplace()
  const server = await createTestBackend({ wplaceFetch: world.fetch })
  const written: string[] = []
  const put = server.blobs.put.bind(server.blobs)
  vi.spyOn(server.blobs, 'put').mockImplementation(async (namespace, key, bytes) => {
    written.push(namespace)
    return put(namespace, key, bytes)
  })
  const stream = await play(server, world, (versionId) =>
    vi.waitFor(async () => {
      const { results } = await server.connection
        .prepare('SELECT 1 FROM template_tile_statuses WHERE version_id = ?')
        .bind(versionId)
        .all()
      expect(results).toHaveLength(1)
    }),
  )
  await expect(`${JSON.stringify(await outcome(server, stream), null, 2)}\n`).toMatchFileSnapshot(
    './fixtures/ingest-stream.json',
  )
  expect(new Set(written)).toEqual(new Set(['chunks', 'derived']))
  expect(stream.uploads()).toBe(UPLOADS)
})
