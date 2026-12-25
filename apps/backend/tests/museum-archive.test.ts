import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { seconds, TILE_SIZE, TRANSPARENT_INDEX } from '@caelestis/shared'
import sharp from 'sharp'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { UnreadableTileError } from '../src/backfill/port.js'
import { MuseumArchive } from '../src/museum/archive.js'
import { decodeLosslessWebp } from '../src/museum/webp.js'
import { museumFetch, publishMuseum, snapshotMs, tilePixels } from './support/museum.js'

const tile = { x: 70, y: 3 }
/** Midnight UTC on a day in the middle of the made-up history; ids are hours. */
const DAY = 24 * 100

/** Two daily snapshots, then a recording that starts the next evening and misses some hours. */
const history = (first = 5) => ({
  dailyArchives: {
    startMs: snapshotMs(DAY),
    endMs: snapshotMs(DAY + 20),
    tiles: [
      {
        tile,
        segments: [
          [
            [snapshotMs(DAY), tilePixels(first)],
            [snapshotMs(DAY + 20), tilePixels(first, { 0: 9, 999999: TRANSPARENT_INDEX })],
          ],
        ] as const,
      },
    ],
  },
  recording: {
    startMs: snapshotMs(DAY + 23) + 60_000,
    endMs: snapshotMs(DAY + 24 * 4),
    // The second day's 02:00 falls in here, up to 04:30.
    unwatched: [[snapshotMs(DAY + 49) + 1, snapshotMs(DAY + 52) + 1_800_000]] as const,
    tiles: [
      {
        tile,
        segments: [
          [
            [snapshotMs(DAY + 25), tilePixels(6)],
            [snapshotMs(DAY + 26), tilePixels(6, { 1: 7 })],
            [snapshotMs(DAY + 26) + 1, tilePixels(6, { 1: 8 })],
          ],
          [[snapshotMs(DAY + 60), tilePixels(20)]],
        ] as const,
      },
    ],
  },
})

const openArchive = async () => {
  const files = await publishMuseum(history())
  const { fetch, requests } = museumFetch(() => files)
  return { archive: new MuseumArchive('https://museum.test', fetch), requests }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Wplace Museum archive', () => {
  it('lists every daily archive snapshot, then every watched hour of the recording', async () => {
    const { archive } = await openArchive()
    const snapshots = await archive.snapshots()
    const hours = (from: number, to: number) =>
      Array.from({ length: to - from + 1 }, (_, at) => from + at)
    // Nobody recorded from 01:00 to 04:30 on the second day.
    expect(snapshots.map(({ id }) => id - DAY)).toEqual([0, 20, ...hours(24, 49), ...hours(53, 96)])
    expect(snapshots[0]?.at).toBe(snapshotMs(DAY) / 1_000)
  })

  it('reads a tile at each snapshot, in any order, from one download per segment', async () => {
    const { archive, requests } = await openArchive()
    const read = async (hour: number) => {
      const pixels = await archive.tile(DAY + hour, tile)
      return pixels && [pixels[0], pixels[1], pixels[999_999]]
    }
    expect(await read(0)).toEqual([5, 5, 5])
    expect(await read(20)).toEqual([9, 5, TRANSPARENT_INDEX])
    expect(await read(0)).toEqual([5, 5, 5])
    // The recording's change a millisecond after the hour isn't part of it.
    expect(await read(26)).toEqual([6, 7, 6])
    expect(await read(53)).toEqual([6, 8, 6])
    expect(await read(74)).toEqual([20, 20, 20])
    const reads = requests.length
    await read(26)
    await read(20)
    expect(requests).toHaveLength(reads)
  })

  it.each([
    ['between the archives', 22, tile],
    ['while nobody was recording', 50, tile],
    ['after the last upload', 24 * 5, tile],
    ['before the tile was first seen', 24, tile],
    ['on a tile without history', 26, { x: 71, y: 3 }],
    ['in an area without history', 26, { x: 500, y: 500 }],
  ])('has no pixels %s', async (_, hour, where) => {
    const { archive } = await openArchive()
    expect(await archive.tile(DAY + hour, where)).toBeNull()
  })

  it.each([
    ['before anyone saw the tile', -1, null],
    ['in the daily archives', 0, 5],
    ['between the archives, what the last snapshot showed', 22, 9],
    ['before the recording saw the tile, what the last snapshot showed', 24, 9],
    ['while nobody was recording, what was last recorded', 50, 6],
    ['after the last upload, the newest state', 24 * 5, 20],
  ])('plays back %s', async (_, hour, colour) => {
    const { archive } = await openArchive()
    const pixels = await archive.lastSeen(tile, snapshotMs(DAY + hour))
    expect(pixels?.[0] ?? null).toBe(colour)
  })

  it('tells how many requests playback takes before making them', async () => {
    const { archive, requests } = await openArchive()
    // One index and one segment in the daily archives, then one index and two segments.
    const times = [0, 20, 50, 24 * 5].map((hour) => snapshotMs(DAY + hour))
    const expected = await archive.requests(tile, times)
    const before = requests.length
    for (const ms of times) await archive.lastSeen(tile, ms)
    expect(requests.length - before).toBe(expected)
    expect(expected).toBeGreaterThan(0)
  })

  it('carries on from a fresh manifest once the packs it knew are gone', async () => {
    let files = await publishMuseum(history())
    const archive = new MuseumArchive('https://museum.test', museumFetch(() => files).fetch)
    await archive.snapshots()
    files = await publishMuseum(history(), 2)
    expect((await archive.tile(DAY, tile))?.[0]).toBe(5)
  })

  it.each([
    ['daily archives', '/eralyon/manifest.json', 26, 0],
    ['recording', '/manifest.json', 0, 26],
  ])(
    'reads the other timelapse while the manifest of the %s is down',
    async (_, down, up, lost) => {
      const files = await publishMuseum(history())
      const { fetch } = museumFetch(() => files)
      const archive = new MuseumArchive('https://museum.test', async (input, init) =>
        new URL(String(input)).pathname === down
          ? new Response(null, { status: 502 })
          : fetch(input, init),
      )
      expect(await archive.tile(DAY + up, tile)).not.toBeNull()
      // Neither a missing day nor a missing half of the list may pass for no coverage.
      await expect(archive.tile(DAY + lost, tile)).rejects.toThrow('502')
      await expect(archive.snapshots()).rejects.toThrow('502')
    },
  )

  it('shows a recorded moment without the daily archives, and an older one without the recording', async () => {
    const files = await publishMuseum(history())
    const { fetch } = museumFetch(() => files)
    const around = (down: string, hour: number, until = hour) => {
      const archive = new MuseumArchive('https://museum.test', async (input, init) =>
        new URL(String(input)).pathname === down
          ? new Response(null, { status: 502 })
          : fetch(input, init),
      )
      const at = (hour: number) => seconds(snapshotMs(DAY + hour) / 1_000)
      return archive
        .around(at(hour), at(until), tile, AbortSignal.timeout(5_000))
        .then((views) => views.map((pixels) => pixels[0]))
    }
    expect(await around('/eralyon/manifest.json', 26)).toEqual([6])
    expect(await around('/manifest.json', 10)).toEqual([5, 9])
    // Between the two, the later snapshot is the recording's.
    expect(await around('', 22)).toEqual([9, 6])
    // A snapshot within the time asked about counts too.
    expect(await around('', 10, 22)).toEqual([5, 9, 6])
    await expect(around('/manifest.json', 22)).rejects.toThrow('502')
    await expect(around('/eralyon/manifest.json', 10)).rejects.toThrow('502')
  })

  it('reads on from the manifests it has when they cannot be refreshed', async () => {
    let now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    let files = await publishMuseum(history())
    let down = false
    const { fetch } = museumFetch(() => files)
    const archive = new MuseumArchive('https://museum.test', async (input, init) =>
      down && String(input).endsWith('manifest.json')
        ? new Response(null, { status: 502 })
        : fetch(input, init),
    )
    await archive.snapshots()
    down = true
    now += 60 * 60_000
    expect((await archive.tile(DAY, tile))?.[0]).toBe(5)
    // What the old copy lacks may have been published since: no list, and no gap for a later day.
    await expect(archive.snapshots()).rejects.toThrow('502')
    await expect(archive.tile(DAY + 24 * 5, tile)).rejects.toThrow('502')

    // Once a pack is gone too, the outage is why the tile can't be read, so it may pass.
    files = await publishMuseum(history(), 2)
    const failure = await archive.tile(DAY + 26, tile).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(Error)
    expect(failure).not.toBeInstanceOf(UnreadableTileError)
    down = false
    now += 60_000
    expect((await archive.tile(DAY + 26, tile))?.[1]).toBe(7)
  })

  it('tells an outage, which may pass, from data that will never read', async () => {
    const files = await publishMuseum(history())
    const failure = (respond: (path: string) => Response | undefined) => {
      const { fetch } = museumFetch(() => files)
      const archive = new MuseumArchive('https://museum.test', async (input, init) => {
        return respond(new URL(String(input)).pathname) ?? fetch(input, init)
      })
      return archive.tile(DAY, tile).then(
        () => 'read',
        (error: unknown) => (error instanceof UnreadableTileError ? 'final' : 'may pass'),
      )
    }
    const packs = (status: number, body?: string) => (path: string) =>
      path.includes('/packs/') ? new Response(body, { status }) : undefined
    expect(await failure(packs(502))).toBe('may pass')
    expect(await failure(packs(429))).toBe('may pass')
    expect(await failure(packs(206, 'cut short'))).toBe('may pass')
    expect(
      await failure(() => {
        throw new TypeError('fetch failed')
      }),
    ).toBe('may pass')
    const manifests = (older: number, recording: number) => (path: string) =>
      path.endsWith('manifest.json')
        ? new Response(null, { status: path.startsWith('/eralyon') ? older : recording })
        : undefined
    expect(await failure(manifests(404, 502))).toBe('may pass')
    expect(await failure(manifests(502, 404))).toBe('may pass')
    expect(await failure(manifests(404, 404))).toBe('final')
    expect(await failure(packs(404))).toBe('final')
    expect(await failure(packs(206, 'x'.repeat(1_000_000)))).toBe('final')
    expect(await failure(() => new Response('{"format":5}'))).toBe('final')
  })
})

describe('lossless WebP', () => {
  const fixtures = '../../../tools/wplace-archive/crates/codec/fixtures'
  const byName: Record<string, () => Promise<Uint8Array>> = {}
  // Real tiles, then images whose shapes make libwebp pick each of its transforms.
  for (const name of ['berlin-1096-667', 'tokyo-1814-805'])
    byName[name] = () => readFile(join(import.meta.dirname, fixtures, `${name}.webp`))
  let seed = 7
  const random = (): number => {
    seed = Math.imul(seed, 48_271) % 2_147_483_647
    return seed & 0xff
  }
  const drawn: Record<string, (x: number, y: number) => readonly number[]> = {
    'two colours': (x, y) => (((x >> 5) + (y >> 4)) % 2 === 0 ? [0, 0, 0, 0] : [237, 28, 36, 255]),
    'a dozen colours': (x, y) => [((x + y) % 12) * 20, 40, 90, 255],
    'a photo': (x, y) => {
      const light = 128 + 90 * Math.sin(x / 37) * Math.cos(y / 53) + random() / 30
      return [light, light * 0.8, light * 0.5 + 20, 255]
    },
    noise: () => [random(), random(), random(), random()],
  }
  for (const [name, colour] of Object.entries(drawn))
    byName[name] = () => {
      const pixels = new Uint8Array(TILE_SIZE * TILE_SIZE * 4)
      for (let at = 0; at < TILE_SIZE * TILE_SIZE; at++)
        pixels.set(colour(at % TILE_SIZE, Math.floor(at / TILE_SIZE)), at * 4)
      return sharp(pixels, { raw: { width: TILE_SIZE, height: TILE_SIZE, channels: 4 } })
        .webp({ lossless: true, exact: true })
        .toBuffer()
    }

  it.each(Object.keys(byName))('decodes %s as libwebp does', async (name) => {
    const file = await byName[name]!()
    const expected = await sharp(file).ensureAlpha().raw().toBuffer()
    const decoded = Buffer.alloc(expected.length)
    for (const [at, pixel] of decodeLosslessWebp(file, TILE_SIZE).entries())
      decoded.writeUInt32BE(((pixel << 8) | (pixel >>> 24)) >>> 0, at * 4)
    expect(decoded.equals(expected)).toBe(true)
  })

  it('refuses a truncated image', async () => {
    const file = Uint8Array.from(await byName['berlin-1096-667']!())
    const half = file.slice(0, file.length / 2)
    new DataView(half.buffer).setUint32(16, half.length - 20, true)
    expect(() => decodeLosslessWebp(half, TILE_SIZE)).toThrow('damaged')
    expect(() => decodeLosslessWebp(file.slice(0, half.length), TILE_SIZE)).toThrow('lossless')
  })
})
