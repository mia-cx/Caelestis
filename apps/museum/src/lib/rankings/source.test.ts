import { readFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { openRankings } from './source.ts'
import type { Rankings } from './types.ts'

/**
 * What `wpa-rankings` published of made-up records around the reset of December 26, 2026, by its
 * own test (tools/wplace-archive/bins/rankings/tests/publish.rs), which also keeps it current.
 */
const PUBLISHED = fileURLToPath(new URL('../fixtures/rankings/', import.meta.url))
const RESET = Date.UTC(2026, 11, 26)
const SECOND = 1000
const HOUR = 3600 * SECOND
const picture = expect.stringMatching(/^\/cdn\/rankings\/pictures\/[0-9a-f]{32}\.png$/)

let server: Server
/** The requests answered, and files that are gone. */
let asked: string[]
let gone: Set<string>
/** A manifest to answer with instead of the published one. */
let manifest: string | undefined
/** Holds back each answer until it resolves. */
let held: Promise<void> | undefined

/** Serves the published files as the CDN does: 404s, and byte ranges. */
beforeAll(async () => {
  server = createServer(async (request, response) => {
    const name = request.url?.replace('/cdn/rankings/', '') ?? ''
    asked.push(name)
    await held
    const body = await readFile(PUBLISHED + name).catch(() => undefined)
    if (!body || gone.has(name)) return response.writeHead(404).end()
    if (manifest && name === 'manifest.json') return response.end(manifest)
    const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? '')
    if (!range) return response.end(body)
    response.writeHead(206).end(body.subarray(Number(range[1]), Number(range[2]) + 1))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const { fetch } = globalThis
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => fetch(base + url, init))
})
afterAll(() => {
  vi.unstubAllGlobals()
  server.close()
})

let rankings: Rankings
beforeEach(async () => {
  asked = []
  gone = new Set()
  held = undefined
  manifest = undefined
  rankings = await openRankings()
  // Any question reads the manifest first; nothing was recorded then, so this reads no more.
  await rankings.world('player', 'today', 0)
  asked = []
})
afterEach(() => {
  vi.useRealTimers()
})

it('answers that nothing was recorded while no rankings are published', async () => {
  gone.add('manifest.json')
  const none = await openRankings()
  expect(await none.world('player', 'today', RESET)).toBeUndefined()
  expect(await none.headquarters(RESET)).toBeUndefined()
  expect(none.start).toEqual({ boards: Infinity, alliances: Infinity })
})

it('asks for the manifest again after it failed to load', async () => {
  manifest = 'cut off'
  const opened = await openRankings()
  await expect(opened.world('player', 'today', RESET - SECOND)).rejects.toThrow()
  manifest = undefined
  expect(await opened.world('player', 'today', RESET - SECOND)).toBeDefined()
})

it('says when the first of each was recorded', async () => {
  expect(rankings.start).toEqual({
    boards: RESET - 15 * HOUR + SECOND,
    alliances: RESET - 30 * 24 * HOUR,
  })
  const { start, ...rest } = JSON.parse(await readFile(`${PUBLISHED}manifest.json`, 'utf8'))
  manifest = JSON.stringify({ ...rest, start: { boards: start.boards } })
  const opened = await openRankings()
  await opened.world('player', 'today', 0)
  expect(opened.start).toEqual({
    boards: RESET - 15 * HOUR + SECOND,
    alliances: Infinity,
  })
})

describe("a worldwide board is the period's last record at or before a moment", () => {
  const today = async (t: number) => {
    const board = await rankings.world('player', 'today', t)
    return board && [board.at - RESET, ...board.rows.map((row) => [row.id, row.pixels])]
  }

  it.each([
    ['before the first record', -15 * HOUR - 1, undefined],
    ['at the first record', -15 * HOUR, [-15 * HOUR, [1, 100]]],
    ['just before the reset', -1, [-10 * SECOND, [2, 300], [1, 100]]],
    ['after the reset, before a record', 4 * SECOND, undefined],
    ['just after the reset', 5 * SECOND, [5 * SECOND, [3, 1]]],
    ['in a gap', 4 * HOUR, [2 * HOUR, [3, 50]]],
    ['later that day', 9 * HOUR, [5 * HOUR, [3, 60]]],
    ['on a day without records', 48 * HOUR, undefined],
  ])('%s', async (_, after, expected) => {
    expect(await today(RESET + after)).toEqual(expected)
  })

  // Saturday belongs to Friday's week and month; Monday starts a week.
  it.each([
    ['alliance', 'week', 24 * HOUR, 7],
    ['alliance', 'week', 48 * HOUR, undefined],
    ['country', 'month', 5 * 24 * HOUR, 75],
    ['country', 'month', 6 * 24 * HOUR, undefined],
    ['region', 'all-time', 90 * 24 * HOUR, 4212],
  ] as const)('%s, %s: goes on after the reset', async (kind, period, after, first) => {
    const board = await rankings.world(kind, period, RESET + after)
    expect(board?.rows[0].id).toBe(first)
  })
})

it('says who each row is, with a picture or a seed', async () => {
  const morning = RESET - 15 * HOUR
  const row = async (
    ...[kind, period]: ['player' | 'alliance' | 'region', 'today' | 'week' | 'all-time']
  ) => (await rankings.world(kind, period, morning))?.rows[0]
  expect(await row('player', 'today')).toEqual({
    id: 1,
    name: 'Player 1',
    pixels: 100,
    picture,
    alliance: { id: 7, name: 'Seven' },
    country: 75,
  })
  // Its version 4 was never recorded, so its version 3 stands in.
  expect(await row('alliance', 'week')).toEqual({ id: 7, name: 'Seven', pixels: 90, picture })
  expect(await row('region', 'all-time')).toEqual({
    id: 4212,
    name: 'Paris #3',
    pixels: 70,
    country: 75,
    at: [466_000, 34_000],
  })
})

it("has a region's boards of that day only", async () => {
  const painted = RESET - 15 * HOUR + 120 * SECOND
  const at = async (t: number) => (await rankings.region(4212, 'player', t))?.at
  expect(await at(painted - 1)).toBeUndefined()
  expect(await at(RESET - 1)).toBe(painted - 120 * SECOND + HOUR)
  expect(await at(RESET + HOUR)).toBeUndefined()
  // The same rows as an hour before.
  const later = await rankings.region(4212, 'player', RESET - HOUR)
  expect(later?.rows).toMatchObject([{ id: 2, pixels: 5, seed: 'seed-2' }])
  expect(await rankings.region(4212, 'alliance', RESET - 1)).toEqual({ at: painted, rows: [] })
  expect(await rankings.region(1, 'player', RESET - 1)).toBeUndefined()
  // Wplace gave a link for a picture, which is never published.
  const [linked] = (await rankings.region(900, 'player', RESET - 1))?.rows ?? []
  expect(linked).toMatchObject({ id: 4, seed: 'seed-4' })
  expect(linked).not.toHaveProperty('picture')
})

describe('alliances', () => {
  const NOVEMBER = RESET - 30 * 24 * HOUR
  const names = async (t: number) =>
    (await rankings.headquarters(t))?.map(({ alliance, name }) => [alliance, name]).sort()

  it('has every headquarters as it stood', async () => {
    expect(await names(NOVEMBER - 1)).toBeUndefined()
    const before = [
      [10, 'Ten'],
      [7, 'Seven'],
      [8, 'Eight'],
      [9, 'Nine'],
    ]
    expect(await names(NOVEMBER)).toEqual(before)
    expect(await names(RESET - 1)).toEqual(before)
    expect(await names(RESET)).toEqual([
      [7, 'Seven'],
      [8, 'Huit'],
    ])
    const place = async (t: number) =>
      (await rankings.headquarters(t))?.find((h) => h.alliance === 7)
    expect(await place(RESET - 1)).toEqual({
      alliance: 7,
      name: 'Seven',
      at: [1_536_000, 1_024_000],
      picture,
      since: NOVEMBER,
      pixels: 783_007,
    })
    // It moved, so it stands like this since the reset.
    expect(await place(RESET + HOUR)).toMatchObject({ at: [1_536_000, 736_716], since: RESET })
  })

  it('ranks a headquarters by what was known of its alliance, once a month', async () => {
    const pixels = async (id: number, t: number) =>
      (await rankings.headquarters(t))?.find((h) => h.alliance === id)?.pixels
    // Its first profile came just after the sweep that found it.
    expect(await pixels(10, NOVEMBER + 9)).toBeUndefined()
    expect(await pixels(10, NOVEMBER + 10)).toBe(783_010)
    // It painted more on November 28, which counts from December on.
    const december = Date.UTC(2026, 11, 1)
    expect(await pixels(10, december - 1)).toBe(783_010)
    expect(await pixels(10, december)).toBe(785_010)
    // One that moves takes what was known then, not the profile that follows.
    expect(await pixels(7, RESET + HOUR)).toBe(783_007)
  })

  it('gives the same headquarters again while none changed', async () => {
    const first = await rankings.headquarters(NOVEMBER + 10)
    expect(await rankings.headquarters(NOVEMBER + 4 * 24 * HOUR)).toBe(first)
    // The next month has its own pack, and what alliance 10 had painted by then.
    const december = await rankings.headquarters(RESET - 24 * HOUR)
    expect(december).not.toBe(first)
    expect(await rankings.headquarters(RESET - 1)).toBe(december)
    const changed = await rankings.headquarters(RESET)
    expect(changed).not.toBe(december)
    expect(await rankings.headquarters(RESET + HOUR)).toBe(changed)
  })

  it('has a profile from its month, or the last before', async () => {
    const before = await rankings.alliance(9, RESET)
    expect(before).toMatchObject({
      name: 'Nine',
      recorded: NOVEMBER + 9,
      description: 'We paint.\nJoin!',
    })
    expect(before?.headquarters).toEqual({ at: [1_536_000, expect.any(Number)], image: picture })
    const after = await rankings.alliance(9, RESET + HOUR)
    expect(after).toMatchObject({
      members: 4,
      created: Date.UTC(2025, 7, 1, 0, 0, 0, 500),
      picture,
    })
    expect(after?.headquarters).toBeUndefined()
    expect((await rankings.alliance(8, RESET + HOUR))?.name).toBe('Huit')
  })

  it('has its headquarters canvas as it was, and none while nothing is painted', async () => {
    const canvas = async (id: number, t: number) =>
      (await rankings.alliance(id, t))?.headquarters?.image
    const before = await canvas(7, RESET - 1)
    expect(before).toEqual(picture)
    expect(await canvas(7, RESET + HOUR)).toEqual(picture)
    expect(await canvas(7, RESET + HOUR)).not.toBe(before)
    expect(await rankings.alliance(8, RESET + HOUR)).toMatchObject({
      headquarters: { at: expect.any(Array) },
    })
    expect(await canvas(8, RESET + HOUR)).toBeUndefined()
  })

  it('has none before its first record, once it ended, or never recorded', async () => {
    expect(await rankings.alliance(9, NOVEMBER)).toBeUndefined()
    expect(await rankings.alliance(10, RESET + 9)).toBeDefined()
    expect(await rankings.alliance(10, RESET + 10)).toBeUndefined()
    expect(await rankings.alliance(1234, RESET)).toBeUndefined()
  })
})

describe('requests', () => {
  it('reads a day of a board once, and a region in two', async () => {
    await Promise.all([1, 2, 3, 4].map((h) => rankings.world('player', 'today', RESET - h * HOUR)))
    expect(asked).toHaveLength(1)
    await rankings.region(4212, 'player', RESET - 1)
    await rankings.region(4212, 'alliance', RESET - HOUR)
    expect(asked).toHaveLength(3)
  })

  it('stops for one reader without stopping another', async () => {
    let release = () => {}
    held = new Promise((resolve) => {
      release = resolve
    })
    const stop = new AbortController()
    const stopped = rankings.world('player', 'today', RESET - 1, stop.signal)
    const kept = rankings.world('player', 'today', RESET - 1)
    await vi.waitFor(() => expect(asked).toHaveLength(1))
    stop.abort()
    await expect(stopped).rejects.toThrow('aborted')
    release()
    expect((await kept)?.rows).toHaveLength(2)
    expect(asked).toHaveLength(1)
  })

  it('tries again after a read everyone gave up on', async () => {
    const stop = new AbortController()
    const stopped = rankings.world('player', 'today', RESET - 1, stop.signal)
    stop.abort()
    await expect(stopped).rejects.toThrow('aborted')
    expect(await rankings.world('player', 'today', RESET - 1)).toBeDefined()
  })

  it('looks for newer records past the last, at most once a minute', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
    const last = RESET + 5 * HOUR
    await rankings.world('player', 'today', last + 1)
    expect(asked).not.toContain('manifest.json')
    vi.setSystemTime(Date.now() + 61 * SECOND)
    await rankings.world('player', 'today', last)
    expect(asked).not.toContain('manifest.json')
    await Promise.all([1, 2].map((ms) => rankings.world('player', 'today', last + ms)))
    await rankings.world('player', 'today', last + 3)
    expect(asked.filter((name) => name === 'manifest.json')).toHaveLength(1)
  })

  it('reads the manifest again when a pack was replaced', async () => {
    const pack = JSON.parse(await readFile(`${PUBLISHED}manifest.json`, 'utf8')).days['2026-12-25']
      .world.pack
    gone.add(`packs/${pack}.pack`)
    await expect(rankings.world('player', 'today', RESET - 1)).rejects.toThrow('gone')
    expect(asked.map((name) => name.split('/')[0])).toEqual(['packs', 'manifest.json', 'packs'])
  })
})
