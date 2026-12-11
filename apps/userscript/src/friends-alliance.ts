import { type CanvasPixel, isRecord, latLngToCanvasPixel } from '@caelestis/shared'
import { log } from './debug.js'
import { notifyListeners, type Stop } from './listeners.js'
import { observePageRequests, type RequestRoute } from './page-requests.js'
import { pageWindow } from './page-world.js'
import { navigateTo } from './templates/navigate.js'
import { BACKEND_ORIGIN } from './wplace-raster.js'

/**
 * Where friends in the painter's own alliance last painted.
 *
 * Wplace shares a member's last pixel only on their alliance's member leaderboard, and only for
 * members who keep `showLastPixel` on. Friends outside the alliance have no location. The
 * leaderboard is read when the friends menu opens, at most once a minute, and from Wplace's own
 * reads of it.
 */

const LEADERBOARD_PATH = /^\/alliance\/leaderboard\/[\w-]+$/
/** Every member is on the all-time board; the last pixel is the same on each. */
const ALL_TIME = '/alliance/leaderboard/all-time'
const READ_EVERY_MS = 60_000
const READ_TIMEOUT_MS = 5_000
/** How much of the map a flight to a last pixel frames, in canvas pixels. */
const FRAME_PIXELS = 64

let lastPixels: ReadonlyMap<number, CanvasPixel> = new Map()
let readAt = 0
const listeners = new Set<() => void>()

/** Each member's last pixel in a member leaderboard answer, by Wplace user id. */
export const lastPixelsFrom = (body: unknown): Map<number, CanvasPixel> => {
  const found = new Map<number, CanvasPixel>()
  if (!Array.isArray(body)) return found
  for (const entry of body) {
    if (!isRecord(entry)) continue
    const id = entry.userId ?? entry.id
    const { lastLatitude: lat, lastLongitude: lng } = entry
    // Wplace's own board shows the button only when both are set and not zero.
    if (typeof id !== 'number' || typeof lat !== 'number' || typeof lng !== 'number') continue
    if (lat === 0 || lng === 0) continue
    found.set(id, latLngToCanvasPixel({ lat, lng }))
  }
  return found
}

const adopt = (next: ReadonlyMap<number, CanvasPixel>): void => {
  lastPixels = next
  notifyListeners(listeners, 'alliance last pixel listener failed')
}

/** Whether friend `id`'s last pixel is known. */
export const hasLastPixel = (id: number): boolean => lastPixels.has(id)

/** Fly the map to friend `id`'s last pixel. Returns whether it is known. */
export const flyToLastPixel = (id: number): boolean => {
  const pixel = lastPixels.get(id)
  if (pixel === undefined) return false
  navigateTo({ ...pixel, width: FRAME_PIXELS, height: FRAME_PIXELS }, { reload: false })
  return true
}

/**
 * Read the leaderboard again, unless it was read in the last minute. Signed out, or outside an
 * alliance, Wplace refuses and nobody has a location.
 *
 * Through the page's `fetch`, which carries Wplace's session cookie in every build.
 */
export const refreshLastPixels = async (): Promise<void> => {
  if (Date.now() - readAt < READ_EVERY_MS) return
  readAt = Date.now()
  const page = pageWindow()
  try {
    const response = await page.fetch(`${BACKEND_ORIGIN}${ALL_TIME}`, {
      credentials: 'include',
      signal: page.AbortSignal.timeout(READ_TIMEOUT_MS),
    })
    adopt(response.ok ? lastPixelsFrom(await response.json()) : new Map())
  } catch (error) {
    log(`alliance leaderboard unread: ${String(error)}`)
  }
}

const leaderboardRoute: RequestRoute = (request) => {
  if (request.url.origin !== BACKEND_ORIGIN || !LEADERBOARD_PATH.test(request.url.pathname)) return
  if (!request.isGet()) return
  return {
    response: (response) => {
      if (response.ok)
        void response
          .clone()
          .json()
          .then((body) => {
            readAt = Date.now()
            adopt(lastPixelsFrom(body))
          })
          .catch(() => undefined)
      return response
    },
  }
}

/** Follow Wplace's own leaderboard reads, and tell `listener` when last pixels change. */
export const watchLastPixels = (listener: () => void): Stop => {
  listeners.add(listener)
  const stopRoute = observePageRequests(leaderboardRoute)
  return () => {
    listeners.delete(listener)
    stopRoute()
    lastPixels = new Map()
    readAt = 0
  }
}
