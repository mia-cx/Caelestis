# Backend test map

This is a fresh map for issue #76. It was made from backend production code, public ports, package scripts, runtime configuration, and migrations only. Existing tests, helpers, and prior test plans are intentionally out of scope.

## Suite shape

`pnpm --filter @caelestis/backend test` runs application and persistence contracts on the production
stores over a private in-memory SQLite database (`openMemoryStores` in `src/node/memory-stores.ts`),
with `MemoryBlobStore` for object bytes. It needs no network service or Worker emulator.

Add small named contract suites which every adapter opts into:

1. **Port laws:** `BlobStore`, `CounterStore`, `SqlStore` validation/folding and the status-read-model port. Run against the production stores on in-memory SQLite in the default suite.
2. **Relational contract:** persistence/order/race cases against in-memory SQLite. This is the default database proof because SQLite is already a supported runtime and needs no service.
3. **Service adapter contract:** PostgreSQL migrations plus the relational cases against disposable services. Keep these behind an explicit script such as `test:integration`; do not make credentials or containers a prerequisite for `test`.
4. **Worker binding smoke contract:** Miniflare/Wrangler or a deployed preview only when Worker bindings, Durable Object hibernation, R2, D1, or WebSocket upgrade wiring changes. This is separate from the fast suite.

Coverage is diagnostic only. Each proposed case below names an observable failure rather than a percentage target.

## Implementation evidence

Fresh backend contracts are implemented in `apps/backend/tests/`:

- **Covered by the fast suite:** application mounting/health, public versus protected server routes, scope refusal and revoked credentials, idempotent paint reporting, memory blob copy/pagination, paint history across folds, late reports and template updates, canvas images from older servers surviving the periodic cleanup, tile-generation commit fencing, SQLite migrations/token ordering/rollback, the SQLite node/template/tag/token/observation/paint/claim contract, SQLite work-item create/claim/stale-revision/completion lifecycles, and SQLite HTTP template upload → publish → manifest/ETag. The template contract includes root placement, cross-season destination refusal, metadata/version guards, and guarded deletion.
- **Covered by separate host checks:** shared configuration, the job table and the composed Worker over local D1, R2 and Durable Objects in `test:worker`; `test:runtime` opens a migrated temporary SQLite runtime, then verifies HTTP authentication, authenticated presence upgrade, revocation closure, live event delivery, and shutdown cleanup on real ephemeral listeners.
- **Covered by the D1 contract:** `tests/worker/d1.test.ts` bundles the real `relationalSqlStore` into a module Worker, migrates the local D1 binding through Worker requests, and verifies stable token ordering, sparse server-setting writes, node path rewrites, and cycle refusal through the adapter. This is selected by `test:d1`.
- **Covered by disposable services:** `test:integration:docker` creates a task-owned PostgreSQL 17 container with the pinned CI image digest, a dynamic loopback port, a unique database, and `finally` cleanup. Each integration case owns and drops a fresh PostgreSQL schema, so the token, hierarchy, template scope, and region ownership contracts share one service endpoint without collisions. `test:integration` remains available for one explicitly selected disposable service URL and fails clearly when none is selected.
- **Ingest stream:** `tests/ingest-stream.test.ts` plays an hour of offers, uploads, paints and an artwork change through the API and compares every history row, status, credit, repair, mask and progress sample with `tests/fixtures/ingest-stream.json`, recorded on a backend that stored canvas images. Regenerate it only for an intended change to those numbers.
- **Ingest and alarm evidence:** real PNG upload and persisted artwork produce correct/wrong/blank counts and matching classification bytes. A false content hash cannot change those counts. Alarm episodes retain their high-water mark through partial recovery, ignore stale follow-ups, and clear on recovery.
- **Archive and blob lifecycle:** archive import resumes persisted work without reading or crediting completed tiles again. It records unavailable tiles as incomplete, tries unanswered reads again later, and respects cancellation.

The inherited-suite audit retained template placement, stale deletion, and manifest publication risks.
The Worker request now passes `url.href`, which matches the Cloudflare request type after removal of
ambient test DOM types. See [final evidence](evidence.md) for validation and deliberate exclusions.

## Behavior matrix

| Production module path | Observable contract | Coverage boundary |
| --- | --- | --- |
| `src/app.ts` | Builds `/health`; mounts equivalent root and `/v1` APIs; emits CORS/ETag policy; validates server configuration; advertises optional presence/live capabilities. | Fast app request contract: aliases, health, invalid config, CORS preflight, optional capability flags. |
| `src/runtime/backend-runtime.ts`, `src/runtime/hono.ts`, `src/runtime/errors.ts` | Provides Effect services and maps typed failures to 400/401/403/404/409/428/500 without exposing storage causes. | Unit/route boundary cases for each error mapping and successful dependency injection. |
| `src/auth/tokens.ts`, `src/auth/middleware.ts`, `src/auth/use-cases.ts` | Mints/hash tokens; recognizes only Bearer credentials; supports bootstrap/open access; enforces scope hierarchy; revocation closes live credentials. | Fast auth contract: malformed/missing/revoked token, scope refusal, bootstrap, anonymous read, mint/list cursor/revoke. |
| `src/routes/server.ts`, `src/server/info.ts` | Serves server metadata and allows admin settings updates with validation. | Route contract: public read; admin-only patch; malformed settings; persisted response. |
| `src/routes/manifest.ts`, `src/manifest/assemble.ts`, `src/manifest/source.ts`, `src/manifest/use-cases.ts` | Serves deterministic, scoped season manifests with ETag/304; caps manifest size and does not expose unpublished data to read scope. | Fast app/assembly cases with shuffled store results, public/admin visibility, `If-None-Match`, empty/oversized limits. |
| `src/manifest/read-model.ts` | Caches bounded scoped projections; serializes refreshes; invalidates tile coverage when requested; preserves cache when metadata-only changes allow it. | Unit state-machine cases with fake source/persistence/clock: hit, stale refresh, size/count eviction, concurrent reads and invalidation ordering. |
| `src/routes/tokens.ts` | Admin token CRUD validates cursor/labels/scopes and never returns raw credential after mint response. | Route contract and auth reuse. |
| `src/routes/nodes.ts`, `src/nodes/use-cases.ts` | Admin node tree CRUD validates IDs and paths, reports subtree counts, and distinguishes empty deletion from cascade. | Route + SQLite contract: root/child creation, cross-surface scope, path/parent conflict, subtree race and both delete modes. |
| `src/routes/templates.ts`, `src/templates/store.ts`, `src/templates/use-cases.ts` | Admin creates/replaces/patches/deletes template versions; quantises/stores chunks; reads chunks; protects destructive version changes with revision preconditions; updates manifest/live projection. | Fast app cases on in-memory SQLite for validation and public blob visibility; SQLite contract for revision conflict, delete ordering, blob references, and notification failure after authoritative commit. |
| `src/routes/tags.ts`, `src/tags/store.ts`, `src/tags/use-cases.ts` | Admin tag CRUD and template/folder assignments enforce current-season ownership and conflict semantics. | Route + SQLite cases: exclusive query selector, invalid UUID/name, duplicate assignments, detach/delete cleanup. |
| `src/routes/work.ts`, `src/work/store.ts`, `src/work/use-cases.ts`, `src/work/regions.ts` | Read work/history and report mutations; region claims bind token and painter ownership, validate bounded body/shapes, and publish presence after mutation. | Fast route/use-case validation; SQLite shared region/store contract for ownership refusal, expiration, activity ordering, write conflict, and publish only after commit. |
| `src/work/relational-store.ts`, `src/work/relational-region-store.ts` | Implements durable work and region ownership on relational/D1 SQL. | SQLite relational contract, including transaction rollback and concurrent owner attempts. |
| `src/routes/backfill.ts`, `src/backfill/port.ts` | Gates admin archive job control and read archive retrieval; converts importer failures into stable replies. | Route contract with typed fake backfill client: absent client, invalid IDs/body, success/error mapping. |
| `src/server/social.ts` | Renders share GIFs from the archive and the live canvas, and retries reads that fail for a moment. | `tests/share-previews.test.ts` publishes one through the real API and renderer, over a made-up archive and mocked Wplace and OpenStreetMap. |
| `src/museum/` | Reads single tiles of Wplace Museum's archive: finds the segment for a snapshot, bounds and decodes it, recovers from replaced packs, and tells outages from damaged data. | Reader over a made-up archive (`tests/support/museum.ts`) with mocked Fetch; lossless WebP against libwebp on real and drawn images. |
| `src/backfill/import.ts`, `src/template-backfill-object.ts` | Serializes one import; starts, cancels and resumes alarm-driven steps, each reading one archive tile's next snapshots; keeps counts and no image; takes over imports an earlier release was running. | `tests/backfill-contract.test.ts`: deterministic importer over in-memory storage and SQL; `tests/worker/folder-backfill.test.ts` for the Worker object. |
| `src/routes/telemetry.ts` | Validates bounded JSON/binary requests and query ranges; provides reads, tile offers/upload, paint reporting, presence, and live upgrade protocol/scope handling. | Route contract with real use cases and faked external live connectors: boundary sizes, bad schemas/ranges, scopes, season/surface, v1/v2 credential negotiation, HTTP refusal statuses. |
| `src/telemetry/ingest.ts` | Decodes/quantises canvas tiles, classifies template chunks, commits observations/events idempotently, updates status projection and mismatch masks, and offers current tile generations. | Focused tests on in-memory SQLite and blobs: correct/wrong/blank classification including world-wrap, hash/body mismatch, out-of-order observations, idempotent paint delivery, projection repair failure does not roll back DB commit. |
| `src/telemetry/museum-recount.ts` | Counts observations without a stored image from the museum's archive, only where it knows, and keeps the counts. | Progress reads through the app over a made-up archive: recorded, unpublished, daily snapshots that agree or differ, and an outage. |
| `src/telemetry/queries.ts`, `src/telemetry/progress-history.ts` | Selects retained history resolution, coalesces/folds buckets, reads scoped status/alarms/canvas/leaderboards/contributions. | Pure time-boundary selection and query contract with fake clock/SQL rows: cutoffs, gap filling, deterministic ordering, public filtering. |
| `src/telemetry/alarm-policy.ts`, `src/telemetry/alarm-watcher-cycle.ts`, `src/alarm-watcher.ts` | Chooses due probe/batch retry schedule and persists alarm evaluation transitions, while object lifecycle schedules future work. | Deterministic policy/cycle tests; fake coordinator storage for retry, empty queue, failure and next-alarm selection. Worker wrapper smoke only. |
| `src/telemetry/fetcher.ts` (`fetchNewArtwork`), `src/templates/use-cases.ts` (`observeArtwork`) | Reads the canvas under artwork without progress: 100 tiles as it is published, the rest hourly. | `tests/new-artwork.test.ts` through the API with a mocked Wplace: new and changed artwork, more tiles than one run takes, unpainted tiles, and Wplace down. Tests reach no real Wplace: the host supplies the connection. |
| `src/telemetry/fetcher.ts` | Fetches scheduled canvas targets, bounds network/content failures, and submits observations. | Mocked Fetch integration: target expansion/deduplication, partial failures, continuation after one tile failure. |
| `src/telemetry/tile-blobs.ts` | Finds a canvas image an older server stored, registered or under its bare hash. | `tests/stored-images.test.ts`: such images are still used, served and never deleted, and no new one is stored; which offers need an upload. `tests/archive.test.ts` moves them to another server. |
| `src/telemetry/derived-artifacts.ts` | Stores each observation's mismatch masks before it is recorded, and reads them back for repairs and mismatch markers. | `tests/paint-repairs.test.ts` for repairs with and without stored images, drafts and crowded tiles; `tests/upload-recovery.test.ts` for failed writes. |
| `src/ports/blob-store.ts`, `src/ports/index.ts` | Defines blob namespaces and paging. | Shared port contracts for adapter behavior. |
| `src/telemetry/history/relational.ts`, `src/telemetry/paint.ts`, `src/telemetry/rescore.ts` | Painter buckets supply every read from the UTC cutover. Earlier days retain the original sources. | SQLite upgrades across every tier and archive restores. Shared SQLite, D1 and PostgreSQL contracts for reporter overlap and atomic credit. Route tests compare days, ranks, totals and both histories. |
| `src/coordination/telemetry.ts`, `src/telemetry-shard.ts` | Preserves old counter rows for server archives. | Archive tests cover interrupted imports and stale operations. |
| `src/adapters/node/scheduler.ts`, `src/coordination/database.ts`, `src/adapters/cloudflare/coordinator-database.ts`, `src/adapters/node/coordinator-database.ts`, `src/adapters/node/coordinator-storage.ts` | Serializes durable jobs/state, schedules/retries alarms, and persists coordinator key/value state across hosts. | Fake-clock coordinator contract; SQLite persistence/transaction contract. |
| `src/status-read-model/model.ts`, `src/status-read-model/port.ts`, `src/status-read-model/tile-generation-cache.ts` | Maintains revisioned public/admin snapshots; serializes reconciliation; publishes deltas; prepares/finishes tile-generation commits; uses TTL coverage offers. | High-priority deterministic state-machine suite: stale reconciliation cannot overwrite newer commit, scope filtering, revision conflict/reconcile, subscriber attachment, pending commit expiry/loser cleanup/cache token. |
| `src/status-read-model/coordinator.ts`, `src/status-read-model-object.ts`, `src/status-read-model/shard.ts`, `src/adapters/cloudflare/forwarding-object.ts`, `src/adapters/cloudflare/do-status-read-model.ts` | Coordinates status live sockets, snapshot/manifest cache, backpressure and credential fences; measures delegated D1/cache outcomes. | Fake LiveHost socket protocol suite: admission/auth attachment, revision delivery ordering, close/revoke, slow client handling, reconnect snapshot. Worker object binding smoke separately. |
| `src/presence/geometry.ts`, `src/presence/port.ts`, `src/presence/coordinator.ts`, `src/presence-object.ts` | Validates presence rectangles; upgrades authenticated sessions; scopes nearby peers; quantises draft masks; rate-limits messages; renews/expires owned region claims. | Fake-clock LiveHost+SQLite contract: invalid/out-of-surface rectangles, peer interest/order, mask repacking, rate refusal, stale expiry, anonymous claim refusal, credential close. Worker wrapper smoke separately. |
| `src/adapters/memory/memory-blob-store.ts` | In-process blob port for tests. | Blob port law: copy on write, cursor pagination. |
| `src/node/memory-stores.ts` | Opens the production SQL stores over a migrated in-memory SQLite database for the backend, frontend and userscript test backends; seeds tile observations through reserve-then-commit. | Exercised by every suite that builds a test backend. |
| `src/adapters/object-blob-store.ts` | Maps namespace/key operations to object storage, including R2 through `R2ObjectStorage`, with paged lists and batched delete. | Shared blob adapter contract with in-process object fake; Worker R2 emulator smoke on binding changes. |
| `src/*/store.ts` and `src/*/relational.ts` per feature, `src/adapters/relational-sql-store.ts`, `src/adapters/relational-store.ts`, `src/adapters/relational-database.ts`, `src/adapters/sql-connection.ts`, `src/adapters/sql-dialect.ts`, `src/db/schema.ts` | Defines and implements authoritative relational persistence: templates/nodes/tags/tokens, telemetry folds, observations, blob states, alarms, work and region claims. | SQLite contract suite organized by the feature store methods: validation, ordering, pagination, transactional rollback, unique/conflict mapping, fold boundaries, revision preconditions, and blob lifecycle fences. |
| `src/adapters/node/sqlite-connection.ts`, `src/adapters/node/sqlite-ownership.ts` | Opens SQLite, enforces WAL/foreign keys/serialized transactions and single-process database ownership. | SQLite contract: rollback, serialized async transaction, foreign key behavior, ownership release. |
| `src/adapters/node/postgres-connection.ts` | Converts placeholders/values, migrates, claims a single active owner, and retries PostgreSQL serialization failures. | Disposable PostgreSQL integration: migrations, placeholder conversion, ownership loss, retry/rollback. Exclude from default. |
| `src/metrics/request-metrics.ts` | Normalizes route/client identity, accumulates D1/cache/tile offer measurements, and writes analytics records without affecting response behavior. | Unit tests for normalization and measured aggregation; fake Analytics Engine for emitted shape. |
| `src/server/config.ts`, `src/node/config.ts` | Parses the settings both hosts share once, then the Node extras: storage adapter choice, TLS settings, replica policy and bounds. | Pure environment table: the shipped wrangler `[vars]`, empty-means-unset, and every rejected configuration family. |
| `src/server/compose.ts`, `src/server/jobs.ts`, `src/server/backfill.ts` | Composes stores, context ports, app and periodic jobs over one host's bindings; names each job's cron and Node interval. | Worker emulator and Node runtime tests through the composed app; wrangler crons equal the job table. |
| `src/node/http.ts`, `src/node/live.ts`, `src/node/server.ts`, `src/node/runtime.ts`, `src/node/main.ts`, `src/node/social-worker.ts` | Opens/migrates the portable runtime, owns database process lock, creates adapters/DO-like coordinators, bridges HTTP/WebSocket hosts, starts schedules and closes safely. | Node integration with temp SQLite/object fake: bootstrap token, migration/open/close and HTTP/live upgrade bridge. Main/social worker process launch excluded from default. |
| `src/worker.ts`, `src/adapters/cloudflare/bindings.ts`, `src/worker-configuration.d.ts`, `src/env.d.ts`, `wrangler.toml` | Cloudflare entry binds D1/R2/DO stubs into the shared composition, caches it per env, routes the base path and root host, and runs each cron's jobs through `waitUntil`. | `test:worker` Miniflare suite: the self-hosted example's vars, base-path routing, presence and status ports through Durable Objects. Keep external Cloudflare deployment check separate. |

## Explicit exclusions

These are execution exclusions, not claims that the behavior is unimportant:

- **No production Cloudflare account, R2 bucket, D1 database, Analytics Engine dataset, or deployed Worker** in automated tests. The Worker emulator covers binding wiring where it changes; deployment verification belongs to release validation.
- **No real Wplace Museum or Wplace HTTP calls.** Archive/canvas protocols use recorded, bounded fixtures and mocked `fetch`, so failures are attributable and repeatable.
- **No PostgreSQL service in `pnpm --filter @caelestis/backend test`.** Their adapters require a disposable service and migration lifecycle; run this relational proof explicitly in `test:integration` when adapter/migration/SQL-dialect work changes.
- **No live long-running cron, WebSocket soak, browser, load, or multi-process replica test by default.** Fake clocks and LiveHosts prove ordering, backpressure, fences, and cleanup deterministically. Run a targeted Worker/Node smoke when host wiring changes.
- **No migration snapshot or generated-schema assertion tests.** Migrations are exercised by fresh-database integration; snapshot-format tests duplicate Drizzle rather than a backend contract.
- **No test of private helpers solely for branch coverage.** Extracted parsers/algorithms are tested only where their input/output is itself a meaningful protocol boundary.

## Commands

Each environment has a separate Vitest configuration:

```sh
pnpm --filter @caelestis/backend test
pnpm --filter @caelestis/backend test:integration
pnpm --filter @caelestis/backend test:integration:docker
pnpm --filter @caelestis/backend test:d1
pnpm --filter @caelestis/backend test:runtime
pnpm --filter @caelestis/backend test:worker
pnpm --filter @caelestis/backend check
```

`test:integration` fails when no disposable service is selected. `test:d1` owns its Miniflare runtime.
Root `test:worker` includes host configuration and D1 checks. Root `test:coverage` reports diagnostics.
