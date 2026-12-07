import type { ServerAsset } from './server-branding.js'
import type { TemplateTag } from './tags.js'
import type { TemplateSurface } from './template-surface.js'
import { type Millis, type Seconds, seconds } from './time.js'

export interface ProgressWindow {
  readonly start: Seconds | null
  /** Exclusive end; the userscript stores midnight after the selected end date. */
  readonly end: Seconds | null
}

export const parseProgressWindow = (value: unknown): ProgressWindow | null => {
  if (value === null || typeof value !== 'object' || !('start' in value) || !('end' in value))
    return null
  const bound = (input: unknown): input is number | null =>
    input === null ||
    (typeof input === 'number' &&
      Number.isSafeInteger(input) &&
      input >= 0 &&
      input < 4_102_444_800)
  const { start, end } = value
  if (!bound(start) || !bound(end) || (start !== null && end !== null && start >= end)) return null
  return { start: start === null ? null : seconds(start), end: end === null ? null : seconds(end) }
}

/** Whether `at` (seconds) falls inside a progress window; no window covers all time. */
export const inProgressWindow = (at: number, window: ProgressWindow | undefined): boolean =>
  at >= (window?.start ?? -Infinity) && at < (window?.end ?? Infinity)

/** Canonical chunk-grid coordinate. World keys are non-negative; centred surfaces may be signed. */
export type SurfaceChunkKey = `${number}/${number}`

/**
 * A server's manifest is the only thing a client needs before it can decide whether to touch a
 * given wplace tile at all. It is polled with `If-None-Match`, so it must stay small enough that a
 * 304 is the common case and a full body is cheap when it is not.
 */
export interface Manifest {
  /** Reusable catalog; admin manifests also include unassigned labels. */
  readonly tags?: readonly TemplateTag[]
  /** Opaque, changes whenever anything below changes. Surfaced to the user as a "what changed" diff. */
  readonly version: string
  readonly season: number
  /** Changes when coordination changes, so the existing live manifest channel refreshes work. */
  readonly workRevision?: number
  /** Absent means the world canvas, preserving the v1 manifest representation. */
  readonly surface?: TemplateSurface
  readonly server: ServerInfo
  readonly nodes: readonly Node[]
  readonly templates: readonly Template[]
  /**
   * Union of every tile any template touches, including templates the user has disabled.
   * Including disabled ones means toggling never forces a manifest refetch.
   */
  readonly tiles: readonly SurfaceChunkKey[]
}

export interface ServerInfo {
  readonly id: string
  readonly name: string
  readonly description?: string
  readonly auth: 'none' | 'access_token'
  /** Legacy live protocol version. Keep this at v1 while v1 clients remain supported. */
  readonly liveSync?: 1 | 2
  /** Highest live protocol version accepted by this server. */
  readonly liveSyncMax?: 1 | 2
  /** Present only when the legacy v1 live channel accepts hash-cache tile offer commands. */
  readonly liveTileOffers?: 1
  /** Present when `/telemetry/presence` accepts the live painter presence protocol. */
  readonly presence?: 1
  /**
   * Present on an event server (`EVENT_SERVER=true`), whose presence rooms run capture runs for
   * Wplace's territory event; see `isEventServer`.
   */
  readonly capture?: 1
  /**
   * On an event server, the most painters a capture lobby plans for. Missing on a server before
   * backend 1.9, which plans for 16.
   */
  readonly capturePainters?: number
  /** On an event server, present when a host can open a private lobby (`CaptureRun.code`). */
  readonly capturePrivate?: 1
  /** Present when an administrator can ban a painter from the whole server, not only the room. */
  readonly presenceServerBans?: 1
  /** Accepts bounded paint-part transfers on live protocol v2. */
  readonly livePaintParts?: 1
  /** Canonical `https://discord.gg/<code>` the public home page offers as a join action. */
  readonly discordInviteUrl?: string
  /** Backend package version, e.g. `0.9.0`. Absent on deployments that predate reporting. */
  readonly version?: string
  /** Deploy/build identifier: the first 12 characters of the release SHA, or `development`. */
  readonly build?: string
  /** Operator copy for the home page, in the bounded format `parseHomeCopy` accepts. */
  readonly homeCopy?: string
  /** Header text when no logo image is set. Absent means the server name. */
  readonly logoText?: string
  /** Header logo image, served at `serverAssetPath('logo', ...)`. */
  readonly logoImage?: ServerAsset
  /** Default link preview for non-template routes, served at `serverAssetPath('preview', ...)`. */
  readonly previewImage?: ServerAsset
}

/**
 * Groups and subgroups form an arbitrary-depth tree addressed by materialized path, so a rollup at
 * any depth is one prefix query. Templates may also sit directly under the server root.
 */
export interface Node {
  readonly progressWindow?: ProgressWindow
  readonly tags?: readonly TemplateTag[]
  readonly id: string
  readonly parentId: string | null
  /** e.g. `/canada/toronto/skyline` */
  readonly path: string
  readonly name: string
  readonly description?: string
  readonly createdAt: Millis
}

export interface Template {
  readonly progressWindow?: ProgressWindow
  /** Authoritative labels; absent on servers predating tags. */
  readonly tags?: readonly TemplateTag[]
  readonly id: string
  readonly nodeId: string | null
  readonly name: string
  readonly version: string
  readonly bbox: BoundingBox
  /** Non-transparent pixel count — the denominator for every progress figure. */
  readonly totalPixels: number
  readonly chunks: readonly Chunk[]
  readonly published: boolean
  /** Finished templates keep live status but stop accumulating history and contribution data. */
  readonly finished: boolean
  /** The instant the historical timeline stops, or null while the template is live. */
  readonly finishedAt: Millis | null
  /** Whether decay must preserve the archived portion of this timelapse. */
  readonly timelapseFrozen: boolean
  readonly createdAt: Millis
  /**
   * When anything about this template last changed — pixels, name, parent, or published state.
   *
   * `version` already answers "are my chunks current", because a new version is a new id and the
   * chunk list moves with it. It cannot answer "has anything changed", since renaming a template or
   * moving it to another node leaves every chunk exactly where it was. A client holding a local copy
   * needs both: one to decide whether to re-download pixels, and one to decide whether to touch the
   * copy at all.
   *
   * Equal to `createdAt` until the first edit.
   */
  readonly updatedAt: Millis
}

/** Global canvas pixel coordinates, inclusive of `min`, exclusive of `max`. */
export interface BoundingBox {
  readonly minX: number
  readonly minY: number
  readonly maxX: number
  readonly maxY: number
}

/**
 * A template sliced on tile boundaries. Chunks are content-addressed and immutable, so editing a
 * template only invalidates the tiles that actually changed.
 */
export interface Chunk {
  readonly tile: SurfaceChunkKey
  /** sha256 of the stored indexed PNG; also its storage key. */
  readonly hash: string
}

/** Every template directly or indirectly contained by one folder. */
export const templatesInFolderSubtree = <T extends { readonly nodeId: string | null }>(
  nodes: readonly { readonly id: string; readonly parentId: string | null }[],
  templates: readonly T[],
  rootId: string,
): readonly T[] => {
  const children = new Map<string, string[]>()
  for (const node of nodes) {
    if (node.parentId === null) continue
    const siblings = children.get(node.parentId) ?? []
    siblings.push(node.id)
    children.set(node.parentId, siblings)
  }

  const within = new Set<string>()
  const stack = [rootId]
  while (stack.length > 0) {
    const id = stack.pop()
    if (id === undefined || within.has(id)) continue
    within.add(id)
    for (const child of children.get(id) ?? []) stack.push(child)
  }
  return templates.filter((template) => template.nodeId !== null && within.has(template.nodeId))
}

/**
 * Whether a server is an event server: it runs capture runs, shares presence within each event
 * team only, and takes no claims.
 */
export const isEventServer = (info: Pick<ServerInfo, 'capture'> | null | undefined): boolean =>
  info?.capture === 1
