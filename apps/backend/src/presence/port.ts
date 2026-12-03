import {
  type PainterIdentity,
  parseTemplateSurfaceKey,
  parseWholeNumber,
  type TemplateSurface,
  templateSurfaceKey,
} from '@caelestis/shared'
import type { LiveCredential } from '../live/session.js'
import { type IngestTimingSnapshot, IngestTimings } from '../metrics/ingest-timing.js'
import { NotFoundError } from '../runtime/errors.js'

/** An authenticated presence connection: who paints, and on which surface. */
export interface PresenceConnection extends LiveCredential {
  /** The browser's client id hashed without the credential, so it outlasts a change of token. */
  readonly browserHash: string
  readonly publisherId?: string
  /** The userscript's own `major.minor.patch`, as it said; absent when it said none. */
  readonly clientVersion?: string
  readonly surface: TemplateSurface
  readonly painter: PainterIdentity
}

/** A room's identity: the season and drawing surface it serves. */
export interface PresenceRoomId {
  readonly season: number
  readonly surface: TemplateSurface
}

/** One room, in process or behind a Durable Object stub. */
export interface PresenceRoom {
  /** Deliver persisted region changes to the room's sockets. */
  publishRegions(): Promise<void>
  /**
   * The room's own timing collector. Every host gives each room its own, as a Durable Object's
   * isolate does, so the admin endpoint reads the same room on every host.
   */
  readIngestTimings(reset: boolean): IngestTimingSnapshot | Promise<IngestTimingSnapshot>
  /** Count open room sockets without starting presence delivery. */
  online(): Promise<number>
  closeCredential(tokenHash: string): Promise<void>
  /** Close the sessions the server's bans cover, and send the room's administrators the lists. */
  applyServerBans(): Promise<void>
  /** `request` is what a Durable Object hop forwards; an in-process room needs only the connection. */
  connect(connection: PresenceConnection, request: Request): Promise<Response>
}

/** The presence rooms, one per season and drawing surface. */
export type PresenceRooms = (season: number, surface: TemplateSurface) => PresenceRoom

/**
 * How a server ban reaches every room, as revocation does: each room records itself with its
 * season's status shard before it admits anyone, and a ban asks every season's shard to have each
 * recorded room apply the server's bans.
 */
export interface ServerBanRoutes {
  readonly register: () => Promise<void>
  readonly spread: () => Promise<void>
}

/**
 * `ServerBanRoutes` over status shards: `room` registers with its own season's, and a ban spreads
 * through every season's up to the server's `currentSeason`, since a room from an earlier season
 * can still hold sockets, and an administrator can still be in one.
 */
export const shardServerBanRoutes = (
  room: PresenceRoomId,
  shard: (season: number) => {
    registerPresenceRoom(surface: TemplateSurface): Promise<void>
    applyPresenceBans(): Promise<void>
  },
  currentSeason: number,
): ServerBanRoutes => ({
  register: () => shard(room.season).registerPresenceRoom(room.surface),
  spread: async () => {
    const seasons = Math.max(room.season, currentSeason) + 1
    await Promise.all(
      Array.from({ length: seasons }, (_, season) => shard(season).applyPresenceBans()),
    )
  },
})

const notServed = (): Promise<never> => Promise.reject(new NotFoundError({ message: 'not found' }))

/** A host without live sockets, such as tests and scripts: nothing to deliver, nothing to join. */
export const noPresence: PresenceRooms = () => ({
  publishRegions: async () => {},
  readIngestTimings: () => new IngestTimings().snapshot(),
  online: notServed,
  closeCredential: async () => {},
  applyServerBans: async () => {},
  connect: notServed,
})

/** A room's durable name: its season and surface. Node also keys its state by it. */
export const presenceRoomName = (season: number, surface: TemplateSurface): string =>
  `${season}:${templateSurfaceKey(surface)}`

/** The season and surface a room name was built from, or null when it names no room. */
export const parsePresenceRoomName = (name: string): PresenceRoomId | null => {
  const separator = name.indexOf(':')
  const season = parseWholeNumber(name.slice(0, separator))
  const surface = parseTemplateSurfaceKey(name.slice(separator + 1))
  return season !== null && surface !== null ? { season, surface } : null
}
