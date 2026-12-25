import { Context, Effect } from 'effect'
import { type BackfillClients, noBackfill } from '../backfill/port.js'
import { type LiveSyncPort, noLiveSync } from '../live/port.js'
import { type CanvasRecord, noCanvasRecord } from '../museum/archive.js'
import type { BlobStore, SqlStore } from '../ports/index.js'
import { noPresence, type PresenceRooms } from '../presence/port.js'
import { DirectStatusReadModel, type StatusReadModelPort } from '../status-read-model/port.js'

export class BlobStoreService extends Context.Service<BlobStoreService, BlobStore>()(
  '@caelestis/backend/BlobStore',
) {}

export class SqlStoreService extends Context.Service<SqlStoreService, SqlStore>()(
  '@caelestis/backend/SqlStore',
) {}

export class StatusReadModelService extends Context.Service<
  StatusReadModelService,
  StatusReadModelPort
>()('@caelestis/backend/StatusReadModel') {}

export class PresenceService extends Context.Service<PresenceService, PresenceRooms>()(
  '@caelestis/backend/Presence',
) {}

export class LiveSyncService extends Context.Service<LiveSyncService, LiveSyncPort>()(
  '@caelestis/backend/LiveSync',
) {}

export class BackfillService extends Context.Service<BackfillService, BackfillClients>()(
  '@caelestis/backend/Backfill',
) {}

export class MuseumService extends Context.Service<MuseumService, CanvasRecord>()(
  '@caelestis/backend/Museum',
) {}

/** How this host reaches Wplace for canvas tiles, or null where it must not, such as in tests. */
export class WplaceService extends Context.Service<
  WplaceService,
  { readonly fetch: typeof fetch | null }
>()('@caelestis/backend/Wplace') {}

export type BackendServices =
  | BlobStoreService
  | SqlStoreService
  | StatusReadModelService
  | PresenceService
  | LiveSyncService
  | BackfillService
  | WplaceService
  | MuseumService
export type BackendContext = Context.Context<BackendServices>

/** What a host with live sockets and import workers adds; hosts without them leave it out. */
export interface HostPorts {
  readonly presence?: PresenceRooms
  readonly liveSync?: LiveSyncPort
  readonly backfill?: BackfillClients
  readonly wplaceFetch?: typeof fetch
  readonly museum?: CanvasRecord
}

export const makeBackendContext = (
  blobs: BlobStore,
  sql: SqlStore,
  statusReadModel: StatusReadModelPort = new DirectStatusReadModel(sql),
  host: HostPorts = {},
): BackendContext =>
  Context.make(BlobStoreService, blobs).pipe(
    Context.add(SqlStoreService, sql),
    Context.add(StatusReadModelService, statusReadModel),
    Context.add(PresenceService, host.presence ?? noPresence),
    Context.add(LiveSyncService, host.liveSync ?? noLiveSync),
    Context.add(BackfillService, host.backfill ?? noBackfill),
    Context.add(WplaceService, { fetch: host.wplaceFetch ?? null }),
    Context.add(MuseumService, host.museum ?? noCanvasRecord),
  )

export interface BackendRuntime {
  readonly context: BackendContext
  readonly run: <A, E>(effect: Effect.Effect<A, E, BackendServices>) => Promise<A>
  readonly runHandled: <A, E, B>(
    effect: Effect.Effect<A, E, BackendServices>,
    onError: (error: E) => B,
  ) => Promise<A | B>
}

export const createBackendRuntime = (context: BackendContext): BackendRuntime => ({
  context,
  run: (effect) => Effect.runPromise(Effect.provideContext(effect, context)),
  runHandled: (effect, onError) =>
    Effect.runPromise(
      Effect.provideContext(
        Effect.catch(effect, (error) => Effect.succeed(onError(error))),
        context,
      ),
    ),
})
