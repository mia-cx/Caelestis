import { isPackedIndices, PACKED_INDEX_BITS, packIndices, unpackIndices } from './bitmask.js'
import type { CaptureClientEvent, CaptureServerEvent } from './capture-run.js'
import { isSafeInteger } from './guards.js'
import { TRANSPARENT_INDEX } from './palette.js'
import type { RegionDocument } from './region-shape.js'
import type { PainterIdentity } from './telemetry.js'
import type { TemplateSurface } from './template-surface.js'
import type { TerritoryTeam } from './territory.js'

/**
 * Live painter presence: where each online painter is looking, what they have drafted, and which
 * regions they have claimed. Viewports and drafts are ephemeral and never stored; region claims are
 * the only persisted record.
 *
 * Traffic budget, because this has to hold with hundreds of painters on one artwork:
 *
 * - The client is the throttle. Nothing goes on a schedule except the heartbeat: a viewport is
 *   published only when a pan or zoom changed it, at most once per `PRESENCE_VIEWPORT_MIN_MS`
 *   while moving and once more when the movement stops; a draft at most once per
 *   `PRESENCE_DRAFT_MIN_MS` when it changed; a heartbeat every `PRESENCE_HEARTBEAT_MS`.
 * - The server batches every change into one tick per `PRESENCE_TICK_MS` and sends each subscriber
 *   only the peers whose rect intersects that subscriber's viewport padded by one tile, capped at
 *   `MAX_PRESENCE_PEERS` nearest by centre distance.
 * - Rects are quantised to `PRESENCE_RECT_GRID` pixels so a slow pan does not produce a message per
 *   frame, and draft masks are bounded by `MAX_PRESENCE_MASK_BITS`.
 */

export const PRESENCE_PROTOCOL_V1 = 'caelestis.presence.v1'

/**
 * How often a moving viewport is sent; the last one lands when the movement stops. Peers glide
 * to each update over the same span, so a steady pan reads as continuous motion.
 */
export const PRESENCE_VIEWPORT_MIN_MS = 300
export const PRESENCE_DRAFT_MIN_MS = 1_000
/** Quick claims coalesce to one send per half second, so drawing fast stays inside the rate limit. */
export const PRESENCE_QUICK_CLAIMS_MIN_MS = 500
export const PRESENCE_HEARTBEAT_MS = 30_000
/** The server batches at the same cadence as a moving viewport, so a pan is relayed as it goes. */
export const PRESENCE_TICK_MS = 300
/** A peer whose heartbeat is older than this is dropped even if its socket has not closed yet. */
export const PRESENCE_STALE_MS = 90_000
export const PRESENCE_RECT_GRID = 8
export const MAX_PRESENCE_PEERS = 64
/** Padding around a subscriber's viewport, in canvas pixels, that still counts as nearby. */
export const PRESENCE_INTEREST_PADDING = 1_000
export const MAX_PRESENCE_MASK_BITS = 32_768
/**
 * The longest message a presence socket takes. The largest is a capture lock-in: a full wall and
 * 64 guard zones as large as the wire allows, 12,032 world pixels of up to seven digits each.
 */
export const MAX_PRESENCE_MESSAGE_CODE_UNITS = 256 * 1024
export const MAX_PRESENCE_SUBSCRIBERS = 2_048
export const MAX_PRESENCE_SUBSCRIBERS_PER_CLIENT = 4
/**
 * Incoming messages per socket per second before the server closes it: four viewports (at 300 ms
 * a boundary can land four in a second), one draft and two quick-claim lists is the honest
 * maximum, with room for a heartbeat landing in the same second.
 */
export const MAX_PRESENCE_MESSAGES_PER_SECOND = 8
export const MAX_PRESENCE_REGION_PIXELS = 4_000_000
export const MAX_PRESENCE_REGION_LABEL = 64
/**
 * Rectangles one session may claim while painting. Quick claims are session state, like the draft,
 * so the server forgets them with the session; the cap keeps them inside its hibernation state.
 */
export const MAX_QUICK_CLAIMS = 16
/** Claims expire after thirty days without an authenticated owner connection. */
export const REGION_CLAIM_TTL_MS = 30 * 24 * 60 * 60 * 1_000

/** Axis-aligned rect in canvas pixels. `x`/`y` are the top-left corner, sizes are exclusive. */
export interface PresenceRect {
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
}

/**
 * Pixels drafted but not yet placed. `mask` is a row-major palette index per cell over `rect`,
 * base64, `PACKED_INDEX_BITS` bits each, MSB first - `TRANSPARENT_INDEX` marks a cell nothing is
 * drafted on. One array carries both occupancy and colour, so there is nothing to keep in sync
 * between them: a cell is drafted exactly when its index is not `TRANSPARENT_INDEX`.
 */
export interface PresenceDraft {
  readonly rect: PresenceRect
  readonly mask?: string
  readonly pixels: number
}

/** What one connected painter session publishes. Absent fields mean unchanged. */
export interface PresenceUpdate {
  readonly type: 'presence-update'
  readonly viewport?: PresenceRect | null
  readonly draft?: PresenceDraft | null
  /** Rectangles claimed for the current paint session; `[]` clears them. */
  readonly quickClaims?: readonly PresenceRect[]
  /**
   * On an event server, the painter's event team: capture runs are shared within a team only, so a
   * session that has not said sees none of them. Viewports and drafts reach every team.
   */
  readonly team?: TerritoryTeam
  /**
   * Sent with `team` by a tab whose capture lobby card has a Ready button. It holds for the
   * session, so a place the session takes, by joining or by taking over from another tab, is one
   * Wait for Ready waits for. A session that never says so is never waited for.
   */
  readonly captureReady?: true
  /**
   * Sent with `team` by a tab that reads a spur. It holds for the session, which the server gives
   * a place in a lobby with a spur locked in only if it said so: a tab that predates spurs sees
   * such a lobby still choosing.
   */
  readonly captureSpur?: true
  /**
   * Sent with `team` by a tab that reads `CaptureRun.steps`. It holds for the session, which keeps
   * its place in a countdown started with no wall only if it said so.
   */
  readonly captureSteps?: true
  /**
   * Sent with `team` by a tab that reads lobbies past userscript 1.9.1's bounds: more than 16
   * painters or guards, or a wall past 960 pixels. The server sends a session that never says so
   * only the lobbies within them, since such a tab drops every lobby over one it can't read.
   */
  readonly captureWide?: true
}

export type PresenceClientEvent =
  | PresenceUpdate
  | { readonly type: 'presence-heartbeat' }
  /**
   * An administrator bans the painter of session `sessionId` within `scope`: their Wplace account
   * and the browser it connected from, so neither connects again. Without a scope, as servers before
   * scopes read it, the ban is `event`. A server that predates bans drops it.
   */
  | {
      readonly type: 'presence-ban'
      readonly sessionId: string
      readonly scope?: PresenceBanScope
    }
  /** An administrator lifts a ban on a Wplace account, and the browsers banned with it. */
  | {
      readonly type: 'presence-unban'
      readonly wplaceUserId: number
      readonly scope?: PresenceBanScope
    }
  | CaptureClientEvent

/**
 * Where a ban holds: `event` keeps the painter out of one presence room (a season and drawing
 * surface, the event's canvas on an event server); `server` keeps them out of every room the server
 * has, in every season.
 */
export type PresenceBanScope = 'event' | 'server'

/** A painter banned from a server, as its administrators see the list. */
export interface PresenceBan {
  readonly wplaceUserId: number
  /** Their Wplace name when banned. */
  readonly displayName: string
  /** When they were banned, in epoch milliseconds. */
  readonly at: number
  readonly scope: PresenceBanScope
}

/** One online painter session as every peer sees it. */
export interface PresencePeer {
  readonly sessionId: string
  /** Random per-tab identity shared across servers; absent on older servers. */
  readonly publisherId?: string
  readonly painter: PainterIdentity
  readonly viewport: PresenceRect | null
  readonly draft: PresenceDraft | null
  /** The peer's quick claims for its current paint session; absent when it has none. */
  readonly quickClaims?: readonly PresenceRect[]
  /** On an event server, the event team the peer last reported; absent elsewhere. */
  readonly team?: TerritoryTeam
}

/**
 * A persisted region claim. Coordinates are canvas pixels, like templates. `rect` is the shape's
 * bounding box, derived by the server, so interest checks and older readers need only rects.
 *
 * A claim stands on its own anywhere on the canvas. `templateId` is a hint that the claim was drawn
 * over that template, nothing more: it is never required and never enforced.
 */
export interface RegionClaim {
  readonly id: string
  readonly season: number
  readonly surface: TemplateSurface
  readonly templateId: string | null
  readonly claimant: PainterIdentity
  /** The editable vector document; `rect` is its rasterised bounding box. */
  readonly document: RegionDocument
  readonly rect: PresenceRect
  readonly label: string
  readonly createdAt: number
  /** Absent on servers predating claim expiry. */
  readonly expiresAt?: number
}

export type PresenceServerEvent =
  | { readonly type: 'claims-renewed'; readonly expiresAt: number; readonly ids: readonly string[] }
  | {
      readonly type: 'presence-ready'
      readonly sessionId: string
      readonly online: number
      readonly peers: readonly PresencePeer[]
      readonly regions: readonly RegionClaim[]
      readonly ownedRegionIds?: readonly string[]
      readonly canWrite?: boolean
    }
  | {
      readonly type: 'presence-delta'
      readonly online: number
      readonly upsert: readonly PresencePeer[]
      readonly remove: readonly string[]
    }
  | {
      readonly type: 'regions'
      readonly regions: readonly RegionClaim[]
      readonly ownedRegionIds?: readonly string[]
    }
  /**
   * To administrators only: everyone banned from the room and from the server, when they connect and
   * on change. A painter banned in both scopes is listed once per scope.
   */
  | { readonly type: 'presence-bans'; readonly bans: readonly PresenceBan[] }
  | CaptureServerEvent

export interface RegionClaimRequest {
  /** The template the shape was drawn over, if any. Optional and unenforced. */
  readonly templateId?: string | null
  readonly document: RegionDocument
  readonly label: string
  readonly actor: PainterIdentity
}

export const isPresenceRect = (value: unknown): value is PresenceRect =>
  typeof value === 'object' &&
  value !== null &&
  isSafeInteger((value as PresenceRect).x) &&
  isSafeInteger((value as PresenceRect).y) &&
  isSafeInteger((value as PresenceRect).w) &&
  isSafeInteger((value as PresenceRect).h) &&
  (value as PresenceRect).x >= 0 &&
  (value as PresenceRect).y >= 0 &&
  (value as PresenceRect).w > 0 &&
  (value as PresenceRect).h > 0

/** A quick-claim list anyone may send: bounded in count, each rect bounded in area. */
export const isQuickClaimList = (value: unknown): value is readonly PresenceRect[] =>
  Array.isArray(value) &&
  value.length <= MAX_QUICK_CLAIMS &&
  value.every((rect) => isPresenceRect(rect) && rect.w * rect.h <= MAX_PRESENCE_REGION_PIXELS)

export const rectsIntersect = (a: PresenceRect, b: PresenceRect): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

export const rectIntersection = (a: PresenceRect, b: PresenceRect): PresenceRect | null => {
  const x = Math.max(a.x, b.x)
  const y = Math.max(a.y, b.y)
  const right = Math.min(a.x + a.w, b.x + b.w)
  const bottom = Math.min(a.y + a.h, b.y + b.h)
  return right <= x || bottom <= y ? null : { x, y, w: right - x, h: bottom - y }
}

export const padRect = (rect: PresenceRect, padding: number): PresenceRect => ({
  x: Math.max(0, rect.x - padding),
  y: Math.max(0, rect.y - padding),
  w: rect.w + padding * 2,
  h: rect.h + padding * 2,
})

export const sameRect = (a: PresenceRect | null, b: PresenceRect | null): boolean =>
  a === b || (a !== null && b !== null && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h)

/** Snap outward to the presence grid so a slow pan does not change the rect every frame. */
export const quantiseRect = (rect: PresenceRect, grid = PRESENCE_RECT_GRID): PresenceRect => {
  const x = Math.floor(rect.x / grid) * grid
  const y = Math.floor(rect.y / grid) * grid
  const right = Math.ceil((rect.x + rect.w) / grid) * grid
  const bottom = Math.ceil((rect.y + rect.h) / grid) * grid
  return { x, y, w: Math.max(grid, right - x), h: Math.max(grid, bottom - y) }
}

export const rectCentreDistance = (a: PresenceRect, b: PresenceRect): number => {
  const dx = a.x + a.w / 2 - (b.x + b.w / 2)
  const dy = a.y + a.h / 2 - (b.y + b.h / 2)
  return Math.hypot(dx, dy)
}

/** Which of `peer`'s rects matter to someone looking at `viewport`. */
export const peerRect = (peer: PresencePeer): PresenceRect | null =>
  peer.draft?.rect ?? peer.viewport

/** Cells beyond this many palette-index bits drop the mask; peers see only the rect and count. */
const fitsPresenceMask = (cells: number): boolean => cells * PACKED_INDEX_BITS <= MAX_PRESENCE_MASK_BITS

/**
 * Pack drafted canvas pixels, each with its palette colour, into a bounded draft. Beyond
 * `MAX_PRESENCE_MASK_BITS` worth of cells the mask is omitted and peers only see the rect; the
 * count still tells them how much is drafted.
 */
export const encodePresenceDraft = (
  pixels: readonly { readonly x: number; readonly y: number; readonly index: number }[],
): PresenceDraft | null => {
  if (pixels.length === 0) return null
  let left = Number.POSITIVE_INFINITY
  let top = Number.POSITIVE_INFINITY
  let right = Number.NEGATIVE_INFINITY
  let bottom = Number.NEGATIVE_INFINITY
  for (const { x, y } of pixels) {
    if (x < left) left = x
    if (y < top) top = y
    if (x > right) right = x
    if (y > bottom) bottom = y
  }
  const rect: PresenceRect = { x: left, y: top, w: right - left + 1, h: bottom - top + 1 }
  const cells = rect.w * rect.h
  if (!fitsPresenceMask(cells)) return { rect, pixels: pixels.length }
  const indices = new Uint8Array(cells).fill(TRANSPARENT_INDEX)
  for (const { x, y, index } of pixels) {
    indices[(y - rect.y) * rect.w + (x - rect.x)] = index
  }
  return { rect, mask: packIndices(indices), pixels: pixels.length }
}

/** Every drafted pixel's palette index in canvas coordinates, or null when the draft is rect-only. */
export const decodePresenceDraftColours = (draft: PresenceDraft): Uint8Array | null => {
  if (draft.mask === undefined) return null
  const cells = draft.rect.w * draft.rect.h
  if (!fitsPresenceMask(cells)) return null
  return unpackIndices(draft.mask, cells)
}

/**
 * Every drafted pixel in canvas coordinates as a 0/1 occupancy mask, or null when the draft
 * carries only a rect. A cell is occupied exactly when its colour is not `TRANSPARENT_INDEX`;
 * callers that only need "is something drafted here" (the scene layer, quantisation) can ignore
 * colour entirely and keep reading this the same way they read the old presence-only bitmask.
 */
export const decodePresenceDraftMask = (draft: PresenceDraft): Uint8Array | null => {
  const colours = decodePresenceDraftColours(draft)
  if (colours === null) return null
  const mask = new Uint8Array(colours.length)
  for (let i = 0; i < colours.length; i++) mask[i] = colours[i] === TRANSPARENT_INDEX ? 0 : 1
  return mask
}

export const isPresenceDraft = (value: unknown): value is PresenceDraft => {
  if (typeof value !== 'object' || value === null) return false
  const draft = value as PresenceDraft
  if (!isPresenceRect(draft.rect) || !isSafeInteger(draft.pixels) || draft.pixels < 0) return false
  if (draft.mask === undefined) return true
  const cells = draft.rect.w * draft.rect.h
  return fitsPresenceMask(cells) && isPackedIndices(draft.mask, cells)
}

export interface PresenceColour {
  readonly name: string
  /** 0..255 channels. */
  readonly rgb: readonly [number, number, number]
}

/**
 * Wplace's own user colours, in Wplace's order: the Tailwind `text-*-500` classes its client
 * assigns a painter by `id % 14`, converted from their oklch definitions to sRGB on the live page
 * (Tailwind 4, read 2026-09-12). Matching this list is what makes our colour agree with the one
 * Wplace shows next to a painter's name.
 */
export const PRESENCE_COLOURS: readonly PresenceColour[] = [
  { name: 'red', rgb: [251, 44, 54] },
  { name: 'orange', rgb: [255, 105, 0] },
  { name: 'yellow', rgb: [240, 177, 0] },
  { name: 'lime', rgb: [124, 207, 0] },
  { name: 'emerald', rgb: [0, 188, 125] },
  { name: 'teal', rgb: [0, 187, 167] },
  { name: 'cyan', rgb: [0, 184, 219] },
  { name: 'sky', rgb: [0, 166, 244] },
  { name: 'indigo', rgb: [97, 95, 255] },
  { name: 'violet', rgb: [142, 81, 255] },
  { name: 'purple', rgb: [173, 70, 255] },
  { name: 'fuchsia', rgb: [225, 42, 251] },
  { name: 'pink', rgb: [246, 51, 154] },
  { name: 'rose', rgb: [255, 32, 86] },
]

/** A painter's colour, the same as Wplace shows for them: their id modulo the list. */
export const presenceColour = (wplaceUserId: number): PresenceColour =>
  PRESENCE_COLOURS[Math.abs(wplaceUserId) % PRESENCE_COLOURS.length] as PresenceColour
