import {
  type ContributionsResponse,
  decodeLiveTileUpload,
  encodeLiveServerEvent,
  exceedsUtf8Bytes,
  frameLiveServerEvent,
  type LeaderboardResponse,
  type LiveDashboardSubscription,
  LivePaintAssembler,
  LivePaintAssemblyError,
  type LiveProjectionState,
  type LiveSyncClientEvent,
  type LiveSyncServerEvent,
  type LiveTileUpload,
  MAX_LIVE_MESSAGE_BYTES,
  parseTemplateSurfaceKey,
  parseTileKey,
  type ServerInfo,
  type StatusDelta,
  seconds,
  sha256Hex,
  type TemplateSurface,
  type TileCoord,
  templateSurfaceKey,
} from '@caelestis/shared'
import {
  LiveSyncClientEvent as LiveSyncClientEventSchema,
  LiveTileUpload as LiveTileUploadSchema,
  PaintEvent as PaintEventSchema,
} from '@caelestis/wire-schema'
import { Effect, Schema } from 'effect'
import {
  mayReport,
  paintResult,
  parseOfferBatch,
  tileOfferResult,
  tileUploadResult,
} from '../live/replies.js'
import {
  createLiveSessionFence,
  type LiveHost,
  type LiveSocket,
  type LiveSubscriberAttachment,
  MAX_LIVE_ANONYMOUS_SUBSCRIBERS,
  MAX_LIVE_CLIENT_BINARY_BYTES,
  MAX_LIVE_CLIENT_MESSAGE_CODE_UNITS,
  MAX_LIVE_SUBSCRIBERS,
  MAX_LIVE_SUBSCRIBERS_PER_CLIENT,
  type StatusLiveConnection,
  subscriberOf,
} from '../live/session.js'
import { createChunkedManifestPersistence } from '../manifest/persistence.js'
import {
  type ManifestProjectionInput,
  type ManifestProjectionRead,
  seesUnpublished,
  type VisibilityScope,
} from '../manifest/read-model.js'
import { type IngestTimingSnapshot, ingestTimings } from '../metrics/ingest-timing.js'
import { type CacheOutcome, recordLiveTileOfferCacheMetric } from '../metrics/request-metrics.js'
import type { BlobStore, CounterStore, SqlStore } from '../ports/index.js'
import { BANNED_CLOSE, BANNED_REASON, isBrowserBanned } from '../presence/ban-store.js'
import type { PresenceRoom } from '../presence/port.js'
import {
  type BackendRuntime,
  createBackendRuntime,
  makeBackendContext,
} from '../runtime/backend-runtime.js'
import { ValidationError } from '../runtime/errors.js'
import { MAX_CANVAS_TILE_BYTES, offerTiles, uploadTile } from '../telemetry/ingest.js'
import { recordPaint } from '../telemetry/paint.js'
import { readAlarms, readContributions, readLeaderboard } from '../telemetry/queries.js'
import type {
  StatusProjectionChange,
  StatusProjectionMutation,
  StatusSnapshotRead,
} from './model.js'
import { createKeyedStatusPersistence } from './persistence.js'
import { createSeasonReadModels, type SeasonReadModels } from './season.js'
import { CoordinatedStatusReadModel, type StatusShard } from './shard.js'
import type {
  CommittedTileGeneration,
  PreparedTileGenerationCommit,
  TileGenerationCacheRead,
  TileGenerationOffer,
} from './tile-generation-cache.js'

const MAX_DELTA_MESSAGE_BYTES = 32 * 1024
const MAX_DASHBOARD_SUBSCRIPTIONS = 4
/** Storage keys of the season's presence rooms, by surface key, for server bans to visit. */
const PRESENCE_ROOM_PREFIX = 'presence-room:'

/** A live connection's answer, and how the status projection served its first read. */
export interface LiveAdmission {
  readonly response: Response
  readonly cacheOutcome: CacheOutcome
}

/** A subscriber's socket with its attachment, read once for the operation at hand. */
interface Subscriber {
  readonly socket: LiveSocket
  readonly attachment: LiveSubscriberAttachment
}

const tryEncode = (event: LiveSyncServerEvent): readonly string[] | null => {
  try {
    return encodeLiveServerEvent(event)
  } catch {
    return null
  }
}

/** Start each keyed read once per broadcast and hand every subscriber the same promise. */
const onePerKey = <A>() => {
  const pending = new Map<string, Promise<A>>()
  return (key: string, read: () => Promise<A>): Promise<A> => {
    let held = pending.get(key)
    if (held === undefined) {
      held = read()
      pending.set(key, held)
    }
    return held
  }
}

/** The surface a manifest projection names, or null for alarms or a resource its scope contradicts. */
const manifestSurface = (projection: LiveProjectionState): TemplateSurface | null => {
  if (projection.resource === 'telemetry-alarms') return null
  const surface = parseTemplateSurfaceKey(projection.scope)
  return surface !== null &&
    (projection.resource === 'world-manifest') === (surface.kind === 'world')
    ? surface
    : null
}

/** Live sync for one season: its read models, its subscribers, and the commands they send. */
export class StatusCoordinator<Client> implements StatusShard {
  private readonly readModels: SeasonReadModels
  private readonly liveSessions = createLiveSessionFence()
  private readonly paints = new LivePaintAssembler()
  /** Dashboard changes notified so far; a refresh repeats until it has served the latest. */
  private dashboardChanges = 0
  private dashboardRefreshing = false
  private runtime: BackendRuntime | null = null

  constructor(
    private readonly host: LiveHost<Client>,
    /** The season this coordinator serves; its host addresses it by `statusShardName(season)`. */
    private readonly season: number,
    private readonly sql: SqlStore,
    private readonly blobs: BlobStore,
    private readonly counters: () => CounterStore,
    /** The deployment's identity, as `serverInfo` builds it for every manifest. */
    private readonly server: ServerInfo,
    /** Reconcile the alarm watcher's wakeup with the earliest durable probe. */
    private readonly scheduleAlarms: () => Promise<void>,
    /** This season's presence room for `surface`, for revocation and server bans to reach. */
    private readonly presenceRoom: (
      surface: TemplateSurface,
    ) => Pick<PresenceRoom, 'closeCredential' | 'applyServerBans'>,
    private readonly requestMetrics?: Pick<AnalyticsEngineDataset, 'writeDataPoint'>,
    /** Deployment overrides; the defaults are the production limits. */
    private readonly limits: { readonly liveSubscribers?: number } = {},
  ) {
    this.readModels = createSeasonReadModels({
      season,
      sql,
      persistence: {
        status: createKeyedStatusPersistence(host.storage, season),
        manifest: createChunkedManifestPersistence(host.storage, season),
      },
    })
  }

  /**
   * Live commands run here and write only this season, so the read model they write through is
   * this coordinator.
   */
  private backendRuntime(): BackendRuntime {
    this.runtime ??= createBackendRuntime(
      makeBackendContext(
        this.blobs,
        this.sql,
        this.counters(),
        new CoordinatedStatusReadModel((season) => {
          if (season !== this.season)
            throw new RangeError(`season ${season} is served by another coordinator`)
          return this
        }),
      ),
    )
    return this.runtime
  }

  private send(socket: LiveSocket, event: LiveSyncServerEvent): void {
    this.sendEncoded(socket, tryEncode(event))
  }

  /**
   * Deliver an already-encoded event, so one encoding can serve many subscribers. `null` is an
   * event that could not be encoded, which closes the socket as a failed send does.
   */
  private sendEncoded(socket: LiveSocket, messages: readonly string[] | null): void {
    try {
      if (messages === null) throw new RangeError('live event could not be encoded')
      for (const message of messages) socket.send(message)
    } catch {
      try {
        socket.close(1011, 'live sync send failed')
      } catch {}
    }
  }

  /** Encode once and deliver the same messages to every subscriber. */
  private broadcast(subscribers: readonly Subscriber[], event: LiveSyncServerEvent): void {
    if (subscribers.length === 0) return
    const messages = tryEncode(event)
    for (const { socket } of subscribers) this.sendEncoded(socket, messages)
  }

  /** The snapshot one projection subscriber is owed, or null when it has none. */
  private async projectionSnapshot(
    attachment: LiveSubscriberAttachment,
    projection: LiveProjectionState,
  ): Promise<LiveSyncServerEvent | null> {
    if (projection.resource === 'telemetry-alarms') {
      if (projection.scope !== 'world') return null
      const alarms = await this.backendRuntime().run(
        readAlarms(attachment.season, seesUnpublished(attachment.scope)),
      )
      return { type: 'alarms-snapshot', alarms }
    }
    const surface = manifestSurface(projection)
    if (surface === null) return null
    const read = await this.readModels.readManifest({
      server: this.server,
      season: attachment.season,
      surface,
      scope: attachment.scope,
      ifNoneMatch: [],
    })
    if (read.notModified) return null
    return {
      type: 'manifest-snapshot',
      resource: projection.resource,
      scope: projection.scope,
      manifest: read.manifest,
    }
  }

  private async sendProjectionSnapshot(
    socket: LiveSocket,
    attachment: LiveSubscriberAttachment,
    projection: LiveProjectionState,
  ): Promise<void> {
    const event = await this.projectionSnapshot(attachment, projection)
    if (event !== null) this.send(socket, event)
  }

  private async liveProjectionVersion(
    season: number,
    scope: VisibilityScope,
    projection: LiveProjectionState,
  ): Promise<string | null> {
    if (projection.resource === 'telemetry-alarms') {
      if (projection.scope !== 'world') return null
      const alarms = await this.sql.readActiveAlarms(season, seesUnpublished(scope))
      return sha256Hex(new TextEncoder().encode(JSON.stringify(alarms)))
    }
    const surface = manifestSurface(projection)
    if (surface === null) return null
    return this.readModels.knownManifestVersion(scope, surface)
  }

  private async reconcileLiveState(
    socket: LiveSocket,
    attachment: LiveSubscriberAttachment,
    event: Extract<LiveSyncClientEvent, { readonly type: 'state-vector' }>,
  ): Promise<void> {
    const read = await this.readModels.status.reconcileSnapshot(attachment.scope)
    const authoritative = await Promise.all(
      event.projections.map(async (projection) => ({
        ...projection,
        version: await this.liveProjectionVersion(attachment.season, attachment.scope, projection),
      })),
    )
    if (attachment.protocol === 2) {
      if (event.revision !== read.snapshot.revision) {
        this.send(socket, { type: 'status-snapshot', status: read.snapshot })
      }
      await Promise.all(
        authoritative.map(async (projection, index) => {
          if (projection.version === event.projections[index]?.version) return
          await this.sendProjectionSnapshot(socket, attachment, projection)
        }),
      )
    }
    const usable =
      event.revision !== null &&
      event.projections.every((projection) => projection.version !== null) &&
      authoritative.every((projection) => projection.version !== null)
    this.send(socket, {
      type: 'state-correction',
      requestId: event.requestId,
      mode: usable ? 'correction' : 'snapshot',
      revision: read.snapshot.revision,
      projections: usable
        ? authoritative.filter(
            (projection, index) => projection.version !== event.projections[index]?.version,
          )
        : authoritative,
    })
  }

  /** Open, unrevoked subscribers of this season, optionally of one visibility scope. */
  private subscribers(scope?: VisibilityScope): readonly Subscriber[] {
    return this.host.getWebSockets('status').flatMap((socket) => {
      const attachment = subscriberOf(socket)
      return attachment !== null &&
        attachment.season === this.season &&
        attachment.revoked !== true &&
        (scope === undefined || attachment.scope === scope)
        ? [{ socket, attachment }]
        : []
    })
  }

  private snapshotSubscribers(): readonly Subscriber[] {
    return this.subscribers().filter(({ attachment }) => attachment.protocol === 2)
  }

  private broadcastStatus(scope: VisibilityScope, delta: StatusDelta): void {
    const subscribers = this.subscribers(scope)
    if (subscribers.length === 0) return
    // Serialize once to measure the delta, then frame that same text for every subscriber.
    const encoded = JSON.stringify({ type: 'status-delta', delta } satisfies LiveSyncServerEvent)
    if (exceedsUtf8Bytes(encoded, MAX_DELTA_MESSAGE_BYTES)) {
      this.broadcast(subscribers, { type: 'status-reconcile', revision: delta.revision })
      return
    }
    const messages = frameLiveServerEvent(encoded)
    for (const { socket } of subscribers) this.sendEncoded(socket, messages)
  }

  async applyCommittedChange(
    mutation?: StatusProjectionMutation,
  ): Promise<StatusProjectionChange | null> {
    const status = this.readModels.status
    const change = await status.applyCommittedChange(mutation)
    if (change === null) {
      const snapshot = await status.reconcileSnapshot('public')
      this.broadcast(this.subscribers(), {
        type: 'status-reconcile',
        revision: snapshot.snapshot.revision,
      })
    } else {
      this.broadcastStatus('public', change.public)
      this.broadcastStatus('admin', change.admin)
    }
    return change
  }

  reconcileSnapshot(scope: VisibilityScope): Promise<StatusSnapshotRead> {
    return this.readModels.status.reconcileSnapshot(scope)
  }

  async readManifestProjection(input: ManifestProjectionInput): Promise<ManifestProjectionRead> {
    const projection = await this.readModels.readManifest(input)
    if (projection.revisionChanged) this.broadcastManifest(projection.revision)
    return projection
  }

  private broadcastManifest(revision: number, surface?: TemplateSurface): void {
    this.broadcast(this.subscribers(), {
      type: 'manifest-reconcile',
      revision,
      ...(surface === undefined ? {} : { surface }),
    })
  }

  private async broadcastManifestSnapshots(surface?: TemplateSurface): Promise<void> {
    // Subscribers that share a visibility scope and projection are owed the same bytes, so each
    // audience costs one read and one encoding however many sockets it has. `undefined` means the
    // audience is owed nothing; `null` is an event `sendEncoded` cannot deliver.
    const audiences = onePerKey<readonly string[] | null | undefined>()
    const snapshotFor = (attachment: LiveSubscriberAttachment, projection: LiveProjectionState) =>
      audiences(
        `${attachment.season}:${attachment.scope}:${projection.resource}:${projection.scope}`,
        async () => {
          const event = await this.projectionSnapshot(attachment, projection)
          return event === null ? undefined : tryEncode(event)
        },
      )
    await Promise.all(
      this.snapshotSubscribers().map(async ({ socket, attachment }) => {
        for (const projection of attachment.projections ?? []) {
          const requested = manifestSurface(projection)
          if (
            requested === null ||
            (surface !== undefined && templateSurfaceKey(requested) !== templateSurfaceKey(surface))
          ) {
            continue
          }
          const messages = await snapshotFor(attachment, projection)
          if (messages !== undefined) this.sendEncoded(socket, messages)
        }
      }),
    )
  }

  async notifyManifestChange(surface?: TemplateSurface, affectsTileCoverage = true): Promise<void> {
    const revision = await this.readModels.invalidateManifest(surface, affectsTileCoverage)
    this.broadcastManifest(revision, surface)
    await Promise.all([
      this.broadcastManifestSnapshots(surface),
      // Which alarms a caller sees follows the templates on a surface. Metadata-only edits, such as
      // work, tags and folders, leave every alarm and its visibility unchanged.
      surface === undefined || !affectsTileCoverage
        ? Promise.resolve()
        : this.broadcastAlarmSnapshots(),
    ])
  }

  async resolveCurrentTileOffers(
    scope: VisibilityScope,
    offers: readonly TileGenerationOffer[],
  ): Promise<TileGenerationCacheRead> {
    return this.readModels.resolveTileOffers(scope, offers)
  }

  prepareTileGenerationCommit(tile: TileCoord): Promise<PreparedTileGenerationCommit> {
    return this.readModels.prepareTileCommit(tile)
  }

  applyCommittedTileGeneration(generation: CommittedTileGeneration): Promise<void> {
    return this.readModels.applyTileGeneration(generation)
  }

  finishTileGenerationCommit(tile: TileCoord, commit: PreparedTileGenerationCommit): Promise<void> {
    return this.readModels.finishTileCommit(tile, commit)
  }

  /** Stage timings for the live commands this coordinator handled since the last reset. */
  async readIngestTimings(reset: boolean): Promise<IngestTimingSnapshot> {
    return ingestTimings.read(reset)
  }

  /**
   * Wake the alarm watcher for any new probe, and tell subscribers their alarms changed. Each runs
   * even when the other fails.
   */
  async notifyAlarmChange(): Promise<void> {
    const results = await Promise.allSettled([
      this.scheduleAlarms(),
      (async () => {
        this.broadcast(this.subscribers(), { type: 'alarms-reconcile' })
        await this.broadcastAlarmSnapshots()
      })(),
    ])
    const errors = results.flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : [],
    )
    if (errors.length > 0) throw new AggregateError(errors, 'Alarm notification failed')
  }

  private async broadcastAlarmSnapshots(): Promise<void> {
    // One read and one encoding per season and scope, not one per subscriber: with hundreds of
    // sockets, a query each would starve every live command queued behind them.
    const encoded = onePerKey<readonly string[] | null>()
    const snapshotFor = ({ season, scope }: LiveSubscriberAttachment) =>
      encoded(`${season}:${scope}`, async () =>
        tryEncode({
          type: 'alarms-snapshot',
          alarms: await this.backendRuntime().run(readAlarms(season, seesUnpublished(scope))),
        }),
      )
    await Promise.all(
      this.snapshotSubscribers().map(async ({ socket, attachment }) => {
        this.sendEncoded(socket, await snapshotFor(attachment))
      }),
    )
  }

  /**
   * Dashboard reads for one moment. Subscriptions asking the same question of the same visibility
   * scope share one read, so equal dashboards on many sockets cost what one does.
   */
  private dashboardReads() {
    const now = seconds(Math.floor(Date.now() / 1_000) + 1)
    const contributionReads = onePerKey<ContributionsResponse>()
    const leaderboardReads = onePerKey<LeaderboardResponse>()
    return async (
      attachment: LiveSubscriberAttachment,
      subscription: LiveDashboardSubscription,
    ): Promise<LiveSyncServerEvent | null> => {
      if (subscription.contributionsFrom >= now) return null
      const includeUnpublished = seesUnpublished(attachment.scope)
      const audience = `${attachment.season}:${attachment.scope}:${JSON.stringify(subscription.templateIds)}`
      const [contributions, leaderboard] = await Promise.all([
        contributionReads(`${audience}:${subscription.contributionsFrom}`, () =>
          this.backendRuntime().run(
            readContributions({
              templateIds: subscription.templateIds,
              range: { fromSeconds: subscription.contributionsFrom, toSeconds: now },
              includeUnpublished,
            }),
          ),
        ),
        leaderboardReads(`${audience}:${subscription.leaderboardLimit}`, () =>
          this.backendRuntime().run(
            readLeaderboard({
              season: attachment.season,
              templateIds: subscription.templateIds,
              limit: subscription.leaderboardLimit,
              includeUnpublished,
            }),
          ),
        ),
      ])
      return {
        type: 'dashboard-snapshot',
        subscriptionId: subscription.subscriptionId,
        contributions,
        leaderboard,
      }
    }
  }

  private async broadcastDashboardSnapshots(): Promise<void> {
    const snapshot = this.dashboardReads()
    await Promise.all(
      this.snapshotSubscribers().flatMap(({ socket, attachment }) =>
        (attachment.dashboardSubscriptions ?? []).map(async (subscription) => {
          const event = await snapshot(attachment, subscription)
          if (event !== null) this.send(socket, event)
        }),
      ),
    )
  }

  /**
   * Schedule a dashboard refresh and return without waiting for it, so a paint is acknowledged
   * before its subscribers are. Changes that arrive during a refresh share one more refresh, which
   * starts after they landed.
   */
  async notifyDashboardChange(): Promise<void> {
    this.dashboardChanges++
    if (this.dashboardRefreshing) return
    this.dashboardRefreshing = true
    // A later task, not a microtask: synchronous drivers such as SQLite would otherwise run the
    // reads before the paint that notified is acknowledged.
    setTimeout(() => void this.refreshDashboards(), 0)
  }

  private async refreshDashboards(): Promise<void> {
    let served = -1
    try {
      while (served !== this.dashboardChanges) {
        served = this.dashboardChanges
        try {
          await this.broadcastDashboardSnapshots()
        } catch (error) {
          // A missed refresh is repaired by the next paint or a resubscribe.
          console.error('dashboard refresh failed', error)
        }
      }
    } finally {
      this.dashboardRefreshing = false
    }
  }

  /** Paint, offer and upload commands need protocol 2 and a credential that may report. */
  private canReport(
    attachment: LiveSubscriberAttachment | null,
    season: number,
  ): attachment is LiveSubscriberAttachment {
    return attachment?.protocol === 2 && mayReport(attachment, season)
  }

  private async handlePaintReport(
    socket: LiveSocket,
    attachment: LiveSubscriberAttachment | null,
    event: Extract<LiveSyncClientEvent, { readonly type: 'paint-report' }>,
  ): Promise<void> {
    const reply = (outcome: Parameters<typeof paintResult>[2]) =>
      this.send(socket, paintResult(event.requestId, event.event.eventId, outcome))
    if (!this.canReport(attachment, event.event.season)) return reply('forbidden')
    try {
      reply(
        await ingestTimings.timed('paint', 'total', () =>
          this.backendRuntime().run(
            recordPaint(event.event, attachment.tokenHash, seesUnpublished(attachment.scope)),
          ),
        ),
      )
    } catch {
      reply('unavailable')
    }
  }

  private async handlePaintPart(
    socket: LiveSocket,
    attachment: LiveSubscriberAttachment | null,
    part: Extract<LiveSyncClientEvent, { readonly type: 'paint-part' }>,
  ): Promise<void> {
    const reject = (error: 'forbidden' | 'invalid' | 'unavailable') => {
      this.paints.discard(socket)
      this.send(socket, paintResult(part.requestId, part.eventId, error))
    }
    if (!this.canReport(attachment, part.season)) return reject('forbidden')
    let encoded: string | null
    try {
      encoded = this.paints.push(socket, part)
    } catch (error) {
      if (error instanceof LivePaintAssemblyError) return reject(error.code)
      throw error
    }
    if (encoded === null) {
      this.send(socket, {
        type: 'paint-part-result',
        requestId: part.requestId,
        eventId: part.eventId,
        index: part.index,
      })
      return
    }
    try {
      const event = (() => {
        try {
          return Schema.decodeUnknownSync(PaintEventSchema)(JSON.parse(encoded))
        } catch {
          return null
        }
      })()
      if (event === null || event.eventId !== part.eventId || event.season !== part.season)
        return reject('invalid')
      await this.handlePaintReport(socket, attachment, {
        type: 'paint-report',
        requestId: part.requestId,
        event,
      })
    } finally {
      this.paints.finish(socket)
    }
  }

  private async handleTileOffer(
    socket: LiveSocket,
    attachment: LiveSubscriberAttachment | null,
    event: Extract<LiveSyncClientEvent, { readonly type: 'tile-offer' }>,
  ): Promise<void> {
    const reply = (outcome: Parameters<typeof tileOfferResult>[1]) =>
      this.send(socket, tileOfferResult(event.requestId, outcome))
    if (!this.canReport(attachment, event.batch.season)) return reply('forbidden')
    if (parseOfferBatch(event.batch) === null) return reply('invalid')
    try {
      const result = await ingestTimings.timed('offer', 'total', () =>
        this.backendRuntime().run(
          offerTiles({
            season: event.batch.season,
            reporter: {
              wplaceUserId: event.batch.wplaceUserId,
              displayName: event.batch.displayName,
              tokenHash: attachment.tokenHash,
            },
            includeUnpublished: seesUnpublished(attachment.scope),
            offers: event.batch.offers,
          }),
        ),
      )
      const deliveryOf = new Map<string, string>(
        event.batch.offers.map((offer) => [offer.tile, offer.deliveryId]),
      )
      const deliveries = (tiles: readonly string[]) =>
        tiles.flatMap((tile) => {
          const deliveryId = deliveryOf.get(tile)
          return deliveryId === undefined ? [] : [deliveryId]
        })
      const { coverageToken } = result
      reply({
        acknowledgedDeliveryIds: deliveries(result.acknowledged),
        wanted: deliveries(result.wanted).map((deliveryId) =>
          coverageToken === undefined ? { deliveryId } : { deliveryId, coverageToken },
        ),
        rejectedDeliveryIds: deliveries(result.rejected),
      })
    } catch {
      reply('unavailable')
    }
  }

  private async handleTileOfferCache(
    socket: LiveSocket,
    attachment: LiveSubscriberAttachment | null,
    event: Extract<LiveSyncClientEvent, { readonly type: 'tile-offer-cache' }>,
    startedAt: number,
  ): Promise<void> {
    const unresolvedDeliveryIds = event.batch.offers.map((offer) => offer.deliveryId)
    const refuse = (error: 'forbidden' | 'invalid') =>
      this.send(socket, {
        type: 'tile-offer-cache-result',
        requestId: event.requestId,
        response: { acknowledgedDeliveryIds: [], unresolvedDeliveryIds, error },
      })
    // Unlike the commands that write, a cache read is open to protocol 1 reporters too.
    if (!mayReport(attachment, event.batch.season)) return refuse('forbidden')
    const parsed = parseOfferBatch(event.batch)
    if (parsed === null) return refuse('invalid')
    const response = this.readModels.resolveTileOffers(
      attachment.scope,
      parsed.map(({ offer, tile }) => ({ deliveryId: offer.deliveryId, tile, hash: offer.sha256 })),
    )
    recordLiveTileOfferCacheMetric(this.requestMetrics, {
      client: attachment.metricClient ?? 'unknown',
      clientVersion: attachment.metricClientVersion ?? 'unknown',
      cacheOutcome: response.cacheOutcome,
      requested: event.batch.offers.length,
      acknowledged: response.acknowledgedDeliveryIds.length,
      durationMs: performance.now() - startedAt,
    })
    this.send(socket, {
      type: 'tile-offer-cache-result',
      requestId: event.requestId,
      response: {
        acknowledgedDeliveryIds: response.acknowledgedDeliveryIds,
        unresolvedDeliveryIds: response.unresolvedDeliveryIds,
      },
    })
  }

  private async handleTileUpload(
    socket: LiveSocket,
    attachment: LiveSubscriberAttachment | null,
    message: ArrayBuffer,
  ): Promise<void> {
    const frame = decodeLiveTileUpload(message)
    const metadata: LiveTileUpload | null = (() => {
      if (frame === null) return null
      try {
        return Schema.decodeUnknownSync(LiveTileUploadSchema)(frame.metadata)
      } catch {
        return null
      }
    })()
    if (frame === null || metadata === null) {
      socket.close(1003, 'invalid live tile upload')
      return
    }
    const reply = (error?: Parameters<typeof tileUploadResult>[2]) =>
      this.send(socket, tileUploadResult(metadata.requestId, metadata.deliveryId, error))
    if (!this.canReport(attachment, metadata.season)) return reply('forbidden')
    const tile = parseTileKey(metadata.tile)
    if (tile === null || frame.payload.byteLength > MAX_CANVAS_TILE_BYTES) return reply('invalid')
    try {
      const upload = uploadTile(
        {
          wplaceUserId: metadata.wplaceUserId,
          displayName: metadata.displayName,
          tokenHash: attachment.tokenHash,
          season: metadata.season,
          tile,
          hash: metadata.sha256,
          observedAt: seconds(metadata.ts),
          includeUnpublished: seesUnpublished(attachment.scope),
        },
        frame.payload,
      )
      reply(
        await ingestTimings.timed('upload', 'total', () =>
          this.backendRuntime().runHandled(Effect.as(upload, undefined), (error) =>
            error instanceof ValidationError ? 'invalid' : 'unavailable',
          ),
        ),
      )
    } catch {
      reply('unavailable')
    }
  }

  private async handleDashboardSubscription(
    socket: LiveSocket,
    attachment: LiveSubscriberAttachment | null,
    event: Extract<LiveSyncClientEvent, { readonly type: 'dashboard-subscribe' }>,
  ): Promise<void> {
    if (attachment?.protocol !== 2) return
    const retained = (attachment.dashboardSubscriptions ?? []).filter(
      (subscription) => subscription.subscriptionId !== event.subscription.subscriptionId,
    )
    if (retained.length >= MAX_DASHBOARD_SUBSCRIPTIONS) {
      socket.close(1008, 'too many dashboard subscriptions')
      return
    }
    const updated = { ...attachment, dashboardSubscriptions: [...retained, event.subscription] }
    socket.serializeAttachment(updated satisfies LiveSubscriberAttachment)
    const snapshot = await this.dashboardReads()(updated, event.subscription)
    if (snapshot !== null) this.send(socket, snapshot)
  }

  /** Persist routing before presence attachment so revocation also reaches hibernating rooms. */
  async registerPresenceSurface(tokenHash: string, surface: TemplateSurface): Promise<void> {
    const key = `presence:${tokenHash}:${templateSurfaceKey(surface)}`
    if ((await this.host.storage.get(key)) === undefined) await this.host.storage.put(key, surface)
  }

  /** Record a presence room before it admits anyone, so a server ban reaches it while it hibernates. */
  async registerPresenceRoom(surface: TemplateSurface): Promise<void> {
    const key = `${PRESENCE_ROOM_PREFIX}${templateSurfaceKey(surface)}`
    if ((await this.host.storage.get(key)) === undefined) await this.host.storage.put(key, surface)
  }

  /**
   * Close this season's live subscribers whose browser the server banned, fenced against admission
   * as revocation is, then have every presence room of this season apply the server's bans.
   */
  async applyPresenceBans(): Promise<void> {
    const bans = await this.sql.listServerBans()
    await this.liveSessions.revoke(() => {
      for (const { socket, attachment } of this.subscribers()) {
        if (!isBrowserBanned(bans, attachment)) continue
        socket.serializeAttachment({
          ...attachment,
          revoked: true,
        } satisfies LiveSubscriberAttachment)
        socket.close(BANNED_CLOSE, BANNED_REASON)
      }
    })
    const rooms = await this.host.storage.list<TemplateSurface>({ prefix: PRESENCE_ROOM_PREFIX })
    await Promise.all(
      [...rooms.values()].map((surface) => this.presenceRoom(surface).applyServerBans()),
    )
  }

  async closeCredential(tokenHash: string): Promise<void> {
    await this.liveSessions.revoke(() => {
      for (const { socket, attachment } of this.subscribers()) {
        if (attachment.tokenHash !== tokenHash) continue
        socket.serializeAttachment({
          ...attachment,
          revoked: true,
        } satisfies LiveSubscriberAttachment)
        socket.close(1008, 'credential revoked')
      }
    })
    const rooms = await this.host.storage.list<TemplateSurface>({
      prefix: `presence:${tokenHash}:`,
    })
    for (const [key, surface] of rooms) {
      await this.presenceRoom(surface).closeCredential(tokenHash)
      await this.host.storage.delete(key)
    }
  }

  /**
   * Every socket admission counts against the season's capacity, revoked ones included, with its
   * attachment or null where that does not decode.
   */
  occupants(): readonly (LiveSubscriberAttachment | null)[] {
    return this.host.getWebSockets('status').map(subscriberOf)
  }

  /** Admit one live-sync connection within the season's capacity and its credential's rights. */
  async connect(connection: StatusLiveConnection): Promise<LiveAdmission> {
    const { stateVector, ...held } = connection
    const { scope, tokenHash, clientHash, anonymous, revocable, protocol } = held
    const status = this.readModels.status
    let capacityExceeded = false
    let banned = false
    const admitted = await this.liveSessions.attach(
      async () => {
        const occupants = this.occupants()
        if (occupants.length >= (this.limits.liveSubscribers ?? MAX_LIVE_SUBSCRIBERS)) {
          capacityExceeded = true
          return false
        }
        let anonymousConnections = 0
        let clientConnections = 0
        for (const attachment of occupants) {
          if (attachment === null || attachment.revoked === true) continue
          if (attachment.anonymous === true) anonymousConnections += 1
          if (attachment.clientHash === clientHash) clientConnections += 1
        }
        if (
          (anonymous && anonymousConnections >= MAX_LIVE_ANONYMOUS_SUBSCRIBERS) ||
          clientConnections >= MAX_LIVE_SUBSCRIBERS_PER_CLIENT
        ) {
          capacityExceeded = true
          return false
        }
        banned = isBrowserBanned(
          held.browserHash === undefined ? [] : await this.sql.listServerBans(),
          held,
        )
        if (banned) return false
        if (!revocable) return true
        const token = await this.sql.readAccessToken(tokenHash)
        return token !== null && (scope === 'public' || token.scope === 'admin')
      },
      () => this.host.connect({ ...held, revoked: false } satisfies LiveSubscriberAttachment),
    )
    if (capacityExceeded) {
      const response = new Response('Live subscriber limit reached', {
        status: 503,
        headers: { 'Retry-After': '30' },
      })
      return { response, cacheOutcome: 'none' }
    }
    if (banned)
      return { response: new Response(BANNED_REASON, { status: 403 }), cacheOutcome: 'none' }
    if (admitted === null) {
      return { response: new Response('Credential revoked', { status: 401 }), cacheOutcome: 'none' }
    }
    const upgrade = async (cacheOutcome: CacheOutcome): Promise<LiveAdmission> => ({
      response: await this.host.upgradeResponse(
        admitted.client,
        new Headers({ 'sec-websocket-protocol': `caelestis.live.v${protocol}` }),
      ),
      cacheOutcome,
    })
    if (stateVector) return upgrade('none')
    try {
      const read = await status.reconcileSnapshot(scope)
      this.send(
        admitted.server,
        connection.lastRevision === read.snapshot.revision
          ? { type: 'ready', revision: read.snapshot.revision }
          : { type: 'status-reconcile', revision: read.snapshot.revision },
      )
      return upgrade(read.cacheOutcome)
    } catch (error) {
      admitted.server.close(1011, 'status reconciliation failed')
      throw error
    }
  }

  async webSocketMessage(socket: LiveSocket, message: string | ArrayBuffer): Promise<void> {
    const startedAt = performance.now()
    const attachment = subscriberOf(socket)
    if (attachment?.revoked === true) {
      this.paints.discard(socket)
      socket.close(1008, 'credential revoked')
      return
    }
    if (message instanceof ArrayBuffer) {
      if (message.byteLength > MAX_LIVE_CLIENT_BINARY_BYTES) {
        socket.close(1009, 'live message too large')
        return
      }
      await this.handleTileUpload(socket, attachment, message)
      return
    }
    if (
      message.length > MAX_LIVE_CLIENT_MESSAGE_CODE_UNITS ||
      new TextEncoder().encode(message).byteLength > MAX_LIVE_MESSAGE_BYTES
    ) {
      this.paints.discard(socket)
      socket.close(1009, 'live message too large')
      return
    }
    const raw: unknown = (() => {
      try {
        return JSON.parse(message)
      } catch {
        return null
      }
    })()
    const event: LiveSyncClientEvent | null = (() => {
      try {
        return Schema.decodeUnknownSync(LiveSyncClientEventSchema)(raw)
      } catch {
        return null
      }
    })()
    if (event === null) {
      if (typeof raw === 'object' && raw !== null && 'type' in raw && raw.type === 'paint-part') {
        this.paints.discard(socket)
        if (
          'requestId' in raw &&
          typeof raw.requestId === 'string' &&
          raw.requestId.length <= 64 &&
          'eventId' in raw &&
          typeof raw.eventId === 'string' &&
          raw.eventId.length <= 64
        )
          this.send(socket, paintResult(raw.requestId, raw.eventId, 'invalid'))
      }
      return
    }
    switch (event.type) {
      case 'paint-part':
        return this.handlePaintPart(socket, attachment, event)
      case 'paint-report':
        return this.handlePaintReport(socket, attachment, event)
      case 'tile-offer':
        return this.handleTileOffer(socket, attachment, event)
      case 'tile-offer-cache':
        return this.handleTileOfferCache(socket, attachment, event, startedAt)
      case 'dashboard-subscribe':
        return this.handleDashboardSubscription(socket, attachment, event)
      case 'dashboard-unsubscribe':
        if (attachment?.protocol !== 2) return
        socket.serializeAttachment({
          ...attachment,
          dashboardSubscriptions: (attachment.dashboardSubscriptions ?? []).filter(
            (subscription) => subscription.subscriptionId !== event.subscriptionId,
          ),
        } satisfies LiveSubscriberAttachment)
        return
      case 'state-vector': {
        if (attachment === null) {
          socket.close(1008, 'invalid live state scope')
          return
        }
        if (attachment.stateVectorReceived === true) {
          socket.close(1008, 'state vector already received')
          return
        }
        const updated = { ...attachment, stateVectorReceived: true, projections: event.projections }
        socket.serializeAttachment(updated satisfies LiveSubscriberAttachment)
        await this.reconcileLiveState(socket, updated, event)
        return
      }
    }
  }

  webSocketClose(socket: LiveSocket, code: number, reason: string, wasClean: boolean): void {
    this.paints.discard(socket)
    try {
      socket.close(code, reason)
    } catch {
      if (!wasClean) console.error('live sync socket closed uncleanly')
    }
  }
}
