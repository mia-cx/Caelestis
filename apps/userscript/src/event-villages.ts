import { isRecord } from '@caelestis/shared'
import { count } from './debug.js'
import { notifyListeners, type Stop } from './listeners.js'
import { observePageRequests, type RequestRoute } from './page-requests.js'
import { pageWindow } from './page-world.js'
import { BACKEND_ORIGIN } from './wplace-raster.js'

/**
 * The villages of Wplace's Christmas event (24 to 31 December 2026) and the challenges they hold,
 * as Wplace's own requests carry them. Wplace reads them in square chunks around the view.
 */

/** A sticker a painter races for: whoever accepts it first gets the race. */
export interface Challenge {
  /** Counts up within one village, so it names a challenge only together with its host. */
  readonly id: number
  readonly sticker: string
  /** When it was put up, in Unix milliseconds. */
  readonly at: number
}

export interface Village {
  readonly userId: number
  readonly name: string
  readonly x: number
  readonly y: number
  readonly offers: readonly Challenge[]
}

const MAP_PATH = /^\/album\/map\/-?\d+\/-?\d+$/
/**
 * Where village 0, 0 has its corner on the canvas, and how many pixels apart villages lie. Wplace
 * fixes both in its event's code.
 */
const VILLAGE_ORIGIN = { x: 466_000, y: 35_000 }
export const VILLAGE_SIZE = 72
/** Villages along one side of a chunk. */
const CHUNK_SIZE = 32
const READ_TIMEOUT_MS = 5_000

const pathOf = (x: number, y: number): string =>
  `/album/map/${Math.floor(x / CHUNK_SIZE)}/${Math.floor(y / CHUNK_SIZE)}`

const isChallenge = (value: unknown): value is Challenge =>
  isRecord(value) &&
  typeof value.id === 'number' &&
  typeof value.sticker === 'string' &&
  typeof value.at === 'number'

/** One unreadable challenge drops its whole village: a village without it would say it was taken. */
const isVillage = (value: unknown): value is Village =>
  isRecord(value) &&
  typeof value.userId === 'number' &&
  typeof value.name === 'string' &&
  typeof value.x === 'number' &&
  typeof value.y === 'number' &&
  Array.isArray(value.offers) &&
  value.offers.every(isChallenge)

/** Each chunk by its path, with where its request falls in the order they were sent. */
const chunks = new Map<string, { readonly sent: number; readonly villages: readonly Village[] }>()
let requests = 0
const listeners = new Set<() => void>()

/** Run `listener` whenever a chunk of villages arrives. */
export const onVillagesChange = (listener: () => void): Stop => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Every village read in this tab, as last read. */
export const villages = (): readonly Village[] =>
  [...chunks.values()].flatMap((chunk) => chunk.villages)

/** The canvas pixel in the middle of `village`. */
export const villageCentre = ({ x, y }: Village): { readonly x: number; readonly y: number } => ({
  x: VILLAGE_ORIGIN.x + (x + 0.5) * VILLAGE_SIZE,
  y: VILLAGE_ORIGIN.y + (y + 0.5) * VILLAGE_SIZE,
})

/** The village at `x`, `y`, as last read. */
export const villageAt = (x: number, y: number): Village | undefined =>
  chunks.get(pathOf(x, y))?.villages.find((village) => village.x === x && village.y === y)

const villagesRoute: RequestRoute = (request) => {
  const { origin, pathname } = request.url
  if (origin !== BACKEND_ORIGIN || !MAP_PATH.test(pathname) || !request.isGet()) return
  requests += 1
  const sent = requests
  return {
    response: (response) => {
      if (response.ok)
        void response
          .clone()
          .json()
          .then((body: unknown) => {
            // A read sent earlier can arrive last; it must not bring back a taken challenge.
            if (!Array.isArray(body) || (chunks.get(pathname)?.sent ?? 0) > sent) return
            chunks.set(pathname, { sent, villages: body.filter(isVillage) })
            notifyListeners(listeners, 'village listener failed')
          })
          .catch(() => count('event:villages unreadable'))
      return response
    },
  }
}

/** Follow Wplace's own reads of the villages. Install once, with the page hooks. */
export const observeVillages = (): void => {
  observePageRequests(villagesRoute)
}

/** How a read of one chunk went; `refused` means Wplace wants no more reads now. */
type ReadOutcome = 'read' | 'failed' | 'refused'

/** The reads Caelestis sent that are still running, by chunk path. */
const refreshing = new Map<string, Promise<ReadOutcome>>()
/** Chunks read at once when all of them are, so a painter who has panned far doesn't flood Wplace. */
const READS_AT_ONCE = 4
const TOO_MANY_REQUESTS = 429

const readChunk = async (path: string): Promise<ReadOutcome> => {
  try {
    const page = pageWindow()
    const response = await page.fetch(`${BACKEND_ORIGIN}${path}`, {
      cache: 'no-cache',
      signal: page.AbortSignal.timeout(READ_TIMEOUT_MS),
    })
    // The read runs until its body is in, not just its headers.
    await response.arrayBuffer()
    if (response.ok) return 'read'
    return response.status === TOO_MANY_REQUESTS ? 'refused' : 'failed'
  } catch (error) {
    count('event:village refresh failed')
    // The browser hides a refusal sent without CORS headers, so it looks like being offline.
    return (error as Error).name === 'TimeoutError' ? 'failed' : 'refused'
  }
}

/**
 * Read one chunk again, or join the read of it still running. It goes out as Wplace's own read
 * does, so an unchanged chunk answers without a body, and through the page's `fetch`, where the
 * route above takes the answer in. A read that fails changes nothing.
 */
const refreshChunk = (path: string): Promise<ReadOutcome> => {
  const running = refreshing.get(path)
  if (running !== undefined) return running
  const read = readChunk(path).finally(() => refreshing.delete(path))
  refreshing.set(path, read)
  return read
}

/** Read the chunk around `x`, `y` again, unless a read of it is still running. */
export const refreshVillages = async (x: number, y: number): Promise<void> => {
  await refreshChunk(pathOf(x, y))
}

/**
 * Read every chunk read in this tab again, a few at a time, until Wplace refuses one. Returns
 * whether any of them came in.
 */
export const refreshAllVillages = async (): Promise<boolean> => {
  const queue = [...chunks.keys()]
  let anyRead = false
  const readQueue = async (): Promise<void> => {
    for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
      const outcome = await refreshChunk(path)
      if (outcome === 'read') anyRead = true
      if (outcome === 'refused') queue.length = 0
    }
  }
  await Promise.all(Array.from({ length: READS_AT_ONCE }, readQueue))
  return anyRead
}
