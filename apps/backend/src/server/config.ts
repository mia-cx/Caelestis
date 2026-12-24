import {
  isUuidV7,
  MAX_DESCRIPTION_LENGTH,
  MAX_NAME_LENGTH,
  parseWholeNumber,
} from '@caelestis/shared'
import { ARCHIVE_SETTLE_MILLISECONDS } from '../archive/fence.js'
import { MAX_LIVE_SUBSCRIBERS } from '../live/session.js'
import { MUSEUM_ARCHIVE_URL } from '../museum/archive.js'
import type { TileBlobGcMode } from '../telemetry/tile-blobs.js'
import { buildId, type Release } from './release.js'

/** The variables every host reads. Worker `Env` and `process.env` both satisfy it. */
export type ServerEnvironment = {
  readonly [Name in
    | 'SEASON'
    | 'OPEN_ACCESS'
    | 'EVENT_SERVER'
    | 'SERVER_ID'
    | 'SERVER_NAME'
    | 'SERVER_DESCRIPTION'
    | 'ADMIN_TOKEN'
    | 'TILE_BLOB_GC_MODE'
    | 'ARCHIVE_SETTLE_SECONDS'
    | 'BASE_PATH'
    | 'SHARD_STRATEGY'
    | 'CLIENT_IP_HEADER'
    | 'MUSEUM_ARCHIVE_URL'
    | 'CAELESTIS_LIVE_SUBSCRIBER_LIMIT']?: string | undefined
}

export interface ServerConfig {
  readonly season: number
  /** Serve the read surface without a token, and advertise `auth: 'none'`. */
  readonly openAccess: boolean
  /** Serve Wplace event tools, such as capture runs, and advertise them in `/server`. */
  readonly eventServer: boolean
  /** Absent on a host that generates and stores its own id. */
  readonly serverId: string | undefined
  readonly serverName: string
  readonly serverDescription: string | undefined
  /** The operator's bootstrap credential; absent once a real admin token exists. */
  readonly adminToken: string | undefined
  readonly tileGc: TileBlobGcMode
  /** How long a restore waits for cached gate reads to expire before accepting records. */
  readonly archiveSettleMilliseconds: number
  /** Where the host mounts the app, or undefined when it serves the app at the root. */
  readonly basePath: string | undefined
  /** Capacity measurements raise this on an isolated stack; production keeps the default. */
  readonly liveSubscriberLimit: number
  /** The lowercase header a trusted proxy sets to the client's IP; unset records no IP. */
  readonly clientIpHeader: string | undefined
  /** Where history from before the server's own comes from, without a trailing slash. */
  readonly museumArchiveUrl: string
  readonly version: string | undefined
  readonly build: string
}

const DEFAULT_SERVER_NAME = 'Caelestis'

/** A whole-number environment variable, or `fallback` when it is unset or empty. */
export const wholeNumberVariable = (
  env: Readonly<Record<string, string | undefined>>,
  name: string,
  fallback: number,
): number => {
  const value = env[name] || undefined
  if (value === undefined) return fallback
  const parsed = parseWholeNumber(value)
  if (parsed === null)
    throw new Error(`${name} must be a non-negative integer: ${JSON.stringify(value)}`)
  return parsed
}

/**
 * Parse every setting both hosts share, once, before storage opens or traffic arrives.
 *
 * An empty value means unset: the shipped self-hosted example sets `SERVER_DESCRIPTION = ""`.
 * Anything else that would fail the wire schema later, such as a typo in `SEASON` or an
 * over-long name, is refused here, so the operator hears about it at startup instead of from a
 * client that cannot decode the manifest.
 */
export const parseServerConfig = (env: ServerEnvironment, release: Release = {}): ServerConfig => {
  const read = (name: keyof ServerEnvironment): string | undefined => env[name] || undefined
  const refuse = (name: keyof ServerEnvironment, rule: string): never => {
    throw new Error(`${name} must be ${rule}: ${JSON.stringify(env[name])}`)
  }
  const wholeNumber = (name: keyof ServerEnvironment, fallback: number): number =>
    wholeNumberVariable(env, name, fallback)

  const shardStrategy = read('SHARD_STRATEGY')
  if (shardStrategy !== undefined && shardStrategy !== 'single')
    refuse('SHARD_STRATEGY', '"single"')

  const openAccess = read('OPEN_ACCESS')
  if (openAccess !== undefined && openAccess !== 'true' && openAccess !== 'false')
    refuse('OPEN_ACCESS', 'true or false')

  const eventServer = read('EVENT_SERVER')
  if (eventServer !== undefined && eventServer !== 'true' && eventServer !== 'false')
    refuse('EVENT_SERVER', 'true or false')

  const serverId = read('SERVER_ID')
  if (serverId !== undefined && !isUuidV7(serverId)) refuse('SERVER_ID', 'a UUIDv7')

  const serverName = read('SERVER_NAME') ?? DEFAULT_SERVER_NAME
  if (serverName.length > MAX_NAME_LENGTH)
    refuse('SERVER_NAME', `at most ${MAX_NAME_LENGTH} characters`)

  const serverDescription = read('SERVER_DESCRIPTION')
  if (serverDescription !== undefined && serverDescription.length > MAX_DESCRIPTION_LENGTH)
    refuse('SERVER_DESCRIPTION', `at most ${MAX_DESCRIPTION_LENGTH} characters`)

  const tileGc = read('TILE_BLOB_GC_MODE') ?? 'dry-run'
  if (tileGc !== 'dry-run' && tileGc !== 'delete')
    return refuse('TILE_BLOB_GC_MODE', 'dry-run or delete')

  const rawBasePath = read('BASE_PATH')
  const basePath = rawBasePath === '/' ? undefined : rawBasePath
  if (
    basePath !== undefined &&
    (!basePath.startsWith('/') || basePath.endsWith('/') || /[?#]/.test(basePath))
  )
    refuse('BASE_PATH', 'an absolute path without a trailing slash')

  const clientIpHeader = read('CLIENT_IP_HEADER')?.toLowerCase()
  if (clientIpHeader !== undefined && !/^[a-z0-9-]+$/.test(clientIpHeader))
    refuse('CLIENT_IP_HEADER', 'a header name')

  const museumArchiveUrl = read('MUSEUM_ARCHIVE_URL') ?? MUSEUM_ARCHIVE_URL
  if (!/^https?:\/\/[^/?#]+(\/[^/?#]+)*$/.test(museumArchiveUrl) || !URL.canParse(museumArchiveUrl))
    refuse('MUSEUM_ARCHIVE_URL', 'an http or https URL without a trailing slash')

  const liveSubscriberLimit = wholeNumber('CAELESTIS_LIVE_SUBSCRIBER_LIMIT', MAX_LIVE_SUBSCRIBERS)
  if (liveSubscriberLimit < 1) refuse('CAELESTIS_LIVE_SUBSCRIBER_LIMIT', 'at least 1')

  return {
    season: wholeNumber('SEASON', 0),
    openAccess: openAccess === 'true',
    eventServer: eventServer === 'true',
    serverId,
    serverName,
    serverDescription,
    adminToken: read('ADMIN_TOKEN'),
    tileGc,
    archiveSettleMilliseconds:
      read('ARCHIVE_SETTLE_SECONDS') === undefined
        ? ARCHIVE_SETTLE_MILLISECONDS
        : wholeNumber('ARCHIVE_SETTLE_SECONDS', 0) * 1_000,
    basePath,
    liveSubscriberLimit,
    clientIpHeader,
    museumArchiveUrl,
    version: release.version,
    build: buildId(release.build),
  }
}

/** `request` as the app sees it: its path without the `mount` it starts with. */
export const unmounted = (request: Request, mount: string): Request => {
  const url = new URL(request.url)
  url.pathname = url.pathname.slice(mount.length) || '/'
  return new Request(url.href, request)
}
