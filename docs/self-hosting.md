# Self-hosting Caelestis

Separate Node containers serve the backend and SvelteKit frontend.
The frontend forwards backend HTTP and WebSocket requests.
It supports these independent adapter choices:

| Data | Cloudflare | Self-hosted |
| --- | --- | --- |
| Relational records | D1 | SQLite, or PostgreSQL including CNPG |
| Blobs and social images | R2 | Filesystem or S3-compatible storage |
| Live state, counters, and jobs | Durable Objects | Persistent coordinator tables in the selected database |

Use exactly one active backend replica. PostgreSQL itself may have replicas and failover through CNPG.
The application connects to the writable primary and holds an ownership lock on its database connection.
Losing that connection stops the server. Kubernetes can then restart it against the new primary.
Use a direct connection or session pooling. Transaction-pooling proxies cannot retain this ownership lock.

SQLite holds a kernel-managed lock in a sibling `.owner` file. Process exit releases the lock, including a crash.
Use a local filesystem or block-backed persistent volume with working POSIX locks. Network filesystems are unsupported for SQLite.
The chart rejects multiple replicas and uses `Recreate` updates. Horizontal application scaling requires a future coordination adapter.
Durable jobs already claim a fenced, renewable lease in `runtime_alarms` before they run, so processes that later share one database run each job once. A crashed owner's claim expires after 30 seconds.

## Images

Each server release publishes backend and frontend images for `linux/amd64` and `linux/arm64`. Both run Node 24.24.0.
Each app publishes `latest`, major, minor, and patch tags for its own version, such as `latest`, `1`, `1.2`, and `1.2.3`.
Patch tags stay immutable. Latest, major, and minor aliases move only when that app receives a release.
Each server release also has a paired tag for both images, for example `backend-1.2.3-frontend-4.5.6`.
Release `versions.json` and image labels record the Node version; the Dockerfile pins the base image by digest.

Each release publishes the same tested tags to both registries:

| Registry | Backend | Frontend |
| --- | --- | --- |
| Docker Hub | `docker.io/miacx/caelestis-backend` | `docker.io/miacx/caelestis-frontend` |
| GHCR | `ghcr.io/mia-cx/caelestis-backend` | `ghcr.io/mia-cx/caelestis-frontend` |

Cloudflare Workers remain a separate deployment target. Miniflare is development and test tooling.
On Cloudflare, the backend Worker refreshes share GIFs itself. A daily cron queues each published template,
and its Queue consumer renders one per invocation. Create the queue named in
`apps/backend/wrangler.self-hosted.example.toml` before the first deploy. Renders need up to five minutes of CPU,
so this requires the Workers Paid plan.

Compose runs the `latest` images by default. To pin a server release instead, set these references in `.env`:

```dotenv
CAELESTIS_BACKEND_IMAGE=miacx/caelestis-backend:backend-1.2.3-frontend-4.5.6
CAELESTIS_FRONTEND_IMAGE=miacx/caelestis-frontend:backend-1.2.3-frontend-4.5.6
```

Run `docker compose pull`, then `docker compose up -d --wait` with your usual stack files.

Published Helm charts pin both image digests from Docker Hub. To use GHCR, override `image.repository` and
`frontend.image.repository`, and set their matching digests from the release's `backend-ghcr-image.txt` and
`frontend-ghcr-image.txt` files.

## Run with Docker

The repository includes [`Dockerfile`](../Dockerfile), [`compose.yaml`](../compose.yaml), and the [Helm chart](../deploy/helm/caelestis).
For Compose, copy the example environment. Set different private `ADMIN_TOKEN` and `CAELESTIS_READ_TOKEN` values, and the current `SEASON`:

```sh
cp .env.example .env
# Edit .env. Generate each token separately with: openssl rand -hex 32
docker compose up -d --wait
```

Compose pulls the `latest` backend and frontend images. To update, run `docker compose pull`, then `docker compose up -d --wait`.

Compose stores SQLite in its `data` volume and files in its `objects` volume, binding the frontend to localhost:3000.
The frontend shares only the object volume. It receives no database or administrator credentials.
`docker compose down` preserves that volume. The `--volumes` option removes its data.
Set `CAELESTIS_HTTP_PORT` or `CAELESTIS_BIND_ADDRESS` in `.env` to change the host binding.
Put any other change only your server needs, such as a published backend port, in `compose.override.yaml`. Compose merges it whenever you run without `-f`, and git ignores it.
The container listens on port 3000 regardless of the host port.
Set `CAELESTIS_BACKEND_IMAGE` and `CAELESTIS_FRONTEND_IMAGE` to pin other published references.
Other adapter settings in `.env` follow the configuration table below. Mount certificate files separately when using a private PostgreSQL CA.

Build from a checkout with Docker, then point `.env` at the local tags:

```sh
docker build --target backend --build-arg CAELESTIS_BUILD_ID="$(git rev-parse HEAD)" -t miacx/caelestis-backend:local .
docker build --target frontend --build-arg CAELESTIS_BUILD_ID="$(git rev-parse HEAD)" -t miacx/caelestis-frontend:local .
```

```dotenv
CAELESTIS_BACKEND_IMAGE=miacx/caelestis-backend:local
CAELESTIS_FRONTEND_IMAGE=miacx/caelestis-frontend:local
```

Then run `docker compose up -d --wait`.

Create `.env` with a private `ADMIN_TOKEN`, `SERVER_NAME`, and the current `SEASON`.
Generate the admin token with `openssl rand -hex 32`. Keep the file private and outside Git.
Open `http://localhost:3000` for the frontend. Configure userscripts with `http://localhost:3000/backend`.
The backend registers the configured frontend token as read-only on first startup. Both containers receive the same token.
On an existing database, use an active read-only token. Revoked tokens remain revoked and fail startup.
That token stays on the server. The frontend never receives the bootstrap admin token.
Admin API calls use `Authorization: Bearer <ADMIN_TOKEN>`. Existing token-management APIs still apply.

The backend stores SQLite and coordinator state in `/data`. Compose mounts shared objects at `/objects`.
The image runs as UID/GID 1000. Bind-mounted directories must be writable by that user.
Put an HTTPS reverse proxy in front for remote access. Forward WebSocket upgrades and allow long-lived connections.
Set `ORIGIN` to the public HTTPS origin so SvelteKit generates the correct public URLs.
Both containers expose `/health/live` and `/health/ready`. Backend Prometheus metrics are at `/metrics` on its internal port.
See [Capacity metrics](#capacity-metrics) for the per-pod connection gauges.
Backend readiness checks database access; frontend readiness checks an authenticated backend read.
Backend request logs use JSON and omit authorization values and query strings.
SIGTERM stops admission, closes WebSockets, and drains active work. The process allows 30 seconds before forced exit.

## Capacity metrics

`/metrics` reports what one backend process holds. A healthy empty process reports zero for every gauge.
A missing scrape means the telemetry is unavailable, not that the pod is empty.
No series uses a user ID, token, client hash, or painter as a label.

| Series | Meaning |
| --- | --- |
| `caelestis_connected_users` | People connected to this process, counted once across presence, live sync, and extra tabs. Authenticated sockets count per credential; anonymous frontend sockets count per browser client. |
| `caelestis_live_sync_connections` | Occupied live-sync slots. Every socket counts, so multi-tab users can exhaust the 256-slot coordinator limit before unique users show pressure. |
| `caelestis_presence_connections` | Open presence sockets. |
| `caelestis_coordinator_connections{kind,coordinator}` | Sockets on the season's live-sync host (`kind="live-sync"`) or on the fullest presence room in that season (`kind="presence"`). `coordinator` is the season; rooms are keyed by caller-chosen surfaces, so they never become labels. |
| `caelestis_coordinator_connection_limit{kind,coordinator}` | The admission limit for that coordinator, so saturation is `connections / limit`. |
| `caelestis_admissions_total{channel}` | Accepted WebSocket upgrades per channel (`live-sync`, `presence`). Counter deltas over 15 and 60 second windows give the gross influx. |
| `caelestis_admission_rejections_total{channel}` | Upgrades refused because a limit was reached. Sustained growth means users are being turned away. |
| `caelestis_live_pending_work` | Socket messages and background work not yet finished by any live host. |
| `caelestis_event_loop_lag_seconds{stat}` | Event-loop delay since the previous scrape, `p99` and `max`. |

These series are the per-shard input for the peer-sharding roadmap in issue #386. Today the application still runs one active replica.
In Kubernetes, scrape each pod directly instead of the Service. With the Prometheus Operator installed, set
`metrics.podMonitor.enabled=true` to render a `PodMonitor` for the `backend` port. Configure the operator's
pod monitor selectors to include the release namespace and, if needed, `metrics.podMonitor.labels`.

## Compose stacks

Run these commands from the repository root. Set the required passwords in `.env`; database and S3 ports stay private.

| Stack | Compose files after `docker compose` | Additional settings |
| --- | --- | --- |
| SQLite + filesystem | `-f compose.yaml` | None |
| PostgreSQL + filesystem | `-f compose.yaml -f deploy/compose/postgres.yaml` | `POSTGRES_PASSWORD` |
| SQLite + local S3 | `-f compose.yaml -f deploy/compose/s3.yaml` | `MINIO_ROOT_PASSWORD` |
| PostgreSQL + local S3 | `-f compose.yaml -f deploy/compose/postgres.yaml -f deploy/compose/s3.yaml` | Both passwords |
| Existing CNPG + filesystem | `-f compose.yaml -f deploy/compose/cnpg.yaml` | `PGHOST`, `PGUSER`, `PGPASSWORD`, `PGDATABASE`, `PG_TLS_CA_FILE` |

Append `up -d --wait` to start. Use the same `-f` options for subsequent commands, including `down`.
For example:

```sh
docker compose -f compose.yaml -f deploy/compose/postgres.yaml -f deploy/compose/s3.yaml up -d --wait
```

The S3 example provisions a dedicated local [RustFS](https://github.com/rustfs/rustfs) bucket. It uses its root credentials for convenience in this local stack.
The credential variables keep their MinIO names, `MINIO_ROOT_USER` and `MINIO_ROOT_PASSWORD`, so older `.env` files work unchanged.
For an existing S3 service, omit `s3.yaml`. Set `OBJECT_STORAGE=s3`, `S3_BUCKET`, endpoint, and credentials in `.env`.
This works with every database override, including CNPG. Both application containers must use the same object provider and bucket.

### Moving from MinIO to RustFS

Older releases ran MinIO in `s3.yaml`. MinIO no longer publishes its images, so the S3 example now runs RustFS.
An existing stack moves over on its first start with the new files. Nothing needs to be done by hand:

1. `s3-migrate` copies the MinIO volume, `<project>_s3`, into a new RustFS volume, `<project>_rustfs`.
   It mounts the MinIO volume read-only and checks every copied file against the original.
2. RustFS starts on the copy and converts MinIO's format.
3. `s3-init` checks that RustFS lists exactly the keys MinIO held in each bucket.
   It then reads every object back and compares it with the MD5 ETag MinIO recorded. The backend only starts after that passes.

The result is recorded in `<project>_s3-migration`, so later starts skip the copy. `docker compose logs s3-init` shows
`MinIO migration: verified` when the check passes. Later starts log `verified` from `s3-migrate` instead, or `none` when there was no MinIO data.
The copy needs as much free disk as the MinIO volume, and reading every object back takes a while on a large store.

The commands below use your stack's `-f` options, or `COMPOSE_FILE` in `.env`, the same as every other command.

The MinIO volume is left exactly as it was. Once the migration is verified and the server works, delete it.
The finished `s3-migrate` container still references the volume, so remove that container first:

```sh
docker compose rm -f s3-migrate
docker volume rm <project>_s3
```

Compose recreates an empty `<project>_s3` volume on the next start, because `s3.yaml` still declares it. It stays empty and unused.

If a check fails, the backend does not start and the MinIO volume is still intact.
To copy again, remove the RustFS volume and the migration record, then start the stack:

```sh
docker compose down
docker volume rm <project>_rustfs <project>_s3-migration
docker compose up -d --wait
```

### Temporary HTTPS tunnel for Docker testing

Add `-f deploy/compose/cloudflared.yaml` to any Compose stack to expose its frontend through a Cloudflare Quick Tunnel.
The official `cloudflare/cloudflared` container connects to `http://frontend:3000` on the Compose network.
It needs no account, tunnel token, host networking, or router port forwarding. Backend HTTP and WebSockets use the same public origin.

For PostgreSQL and local S3, add these lines to your private `.env` so subsequent commands use the same stack:

```dotenv
COMPOSE_PROJECT_NAME=caelestis-local
COMPOSE_FILE=compose.yaml:deploy/compose/postgres.yaml:deploy/compose/s3.yaml:deploy/compose/cloudflared.yaml
```

1. Run `docker compose up -d --wait`.
2. Run `docker compose logs cloudflared` and copy the `https://….trycloudflare.com` URL.
3. Set `ORIGIN` to that URL in `.env`, then run `docker compose up -d --no-deps --pull never frontend`, which restarts it on the image it already has.
4. Open that URL. Connect the userscript to the same URL with `/backend` appended, using a token from this test server.

The URL changes when the tunnel restarts. Repeat steps 2 and 3 after that happens.
Run `docker compose stop cloudflared` to close public access while keeping the stack available at localhost.
Run `docker compose down` to stop the stack and preserve its data.

To validate all four database/storage combinations with disposable Docker stacks:

```sh
CAELESTIS_TEST_EXTENDED=true node scripts/test-portable-image.mjs miacx/caelestis-backend:local miacx/caelestis-frontend:local
```

These checks use separate project names and volumes. They cover acceptance, ownership, crash recovery, migrations,
and PostgreSQL connection-loss recovery. They leave the manual test stack running.

To include a real native `.wplace` import in every combination, set `CAELESTIS_TEST_WPLACE` to its local path:

```sh
CAELESTIS_TEST_WPLACE="$HOME/Downloads/Box art.wplace" CAELESTIS_TEST_EXTENDED=true \
  node scripts/test-portable-image.mjs miacx/caelestis-backend:local miacx/caelestis-frontend:local
```

Each stack imports and publishes the embedded PNG at its geographic coordinates through the normal admin API.
Checks compare its manifest geometry and every stored chunk hash after startup, crash recovery, and migration.
The source file stays local. Test results record the imported template name and chunk count.

CNPG runs in Kubernetes. The Compose example connects to an existing primary reachable from the Docker network.
A cluster-only `.svc` hostname usually cannot resolve outside Kubernetes. Use a reachable hostname covered by the database certificate.
`PG_TLS_CA_FILE` names a local certificate file mounted read-only into the backend; the example keeps hostname verification enabled.
For an application running inside the cluster, use the CNPG Helm example instead.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `HOST`, `PORT` | `0.0.0.0`, `3000` | Listener in each container; Helm uses port 3001 for the backend |
| `CAELESTIS_SERVER` | `http://backend:3000/backend` | Frontend's internal backend URL, including its mount path |
| `ORIGIN` | request origin | Public frontend origin, for example `https://caelestis.example.com` |
| `DATA_DIRECTORY` | `/data` in the image; `./data` from source | Persistent local directory |
| `OBJECT_DIRECTORY` | `$DATA_DIRECTORY/objects`; `/objects` in Compose | Shared filesystem object directory, mounted into both containers |
| `DB_ADAPTER` | `sqlite` | `sqlite` or `postgres` |
| `SQLITE_FILE` | `$DATA_DIRECTORY/caelestis.sqlite` | Database file; keep its WAL and owner files beside it |
| `DATABASE_URL` | unset | PostgreSQL URL without SSL query parameters |
| `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD` | Driver defaults | Alternative PostgreSQL connection fields |
| `PG_TLS_MODE` | `verify-full` | `verify-full`, `require` (encryption without certificate verification), or `disable` |
| `PG_TLS_CA_FILE` | system roots | CA certificate bundle for PostgreSQL |
| `PG_TLS_CERT_FILE`, `PG_TLS_KEY_FILE` | unset | Optional PostgreSQL client certificate and key |
| `OBJECT_STORAGE` | `filesystem` | `filesystem` or `s3` |
| `OBJECT_DIRECTORY` | `$DATA_DIRECTORY/objects` | Filesystem object root |
| `S3_BUCKET` | required for S3 | Existing application bucket |
| `S3_ENDPOINT` | AWS endpoint | Generic S3 endpoint, including scheme |
| `S3_REGION` | `AWS_REGION` or `us-east-1` | Signing region |
| `S3_FORCE_PATH_STYLE` | `false` | Enable path addressing for providers that require it |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN` | standard AWS credential chain | S3 credentials; workload credentials also work |
| `SERVER_ID` | generated and persisted | Optional stable server identity override |
| `SERVER_NAME`, `SERVER_DESCRIPTION` | `Caelestis`, unset | Public server details |
| `SEASON` | `0` | Current canvas season |
| `ADMIN_TOKEN` | unset | Bootstrap administrator credential |
| `OPEN_ACCESS` | `false` | Existing open-access mode; booleans must be `true` or `false` |
| `EVENT_SERVER` | `false` | Set `true` to serve Wplace event tools, such as capture runs for Territory Weekend |
| `CLIENT_IP_HEADER` | unset on Node, `cf-connecting-ip` on Workers | Header your trusted proxy sets to the client's IP, for [linked accounts](#linked-accounts). For `x-forwarded-for`, the server reads the last entry |
| `CAELESTIS_READ_TOKEN` | required for separate containers | Shared private read-only credential, distinct from `ADMIN_TOKEN` |
| `BASE_PATH` | `/backend` | Backend mount; `/backend` remains a compatibility alias |
| `ARCHIVE_SETTLE_SECONDS` | `2` | How long a [server archive](server-archives.md) restore waits for cached gate reads |
| `MUSEUM_ARCHIVE_URL` | `https://cdn.wplace.museum` | Where [backfill](../apps/docs/vault/Lead%20a%20group/Manage-a-templates-history.md) and link previews read Wplace Museum's archive, without a trailing slash. A mirror needs the same files and byte ranges |
| `REPLICAS`, `SHARD_STRATEGY` | `1`, `single` | Other values fail startup |

Keep databases and buckets dedicated to one server. Sharing a bucket across unrelated database instances is unsupported.
S3 credentials need object get, put, delete, and bucket listing. Conditional creation must support `If-None-Match: *`.
The server does not create buckets. Configure bucket encryption and transport through the provider.
Filesystem objects keep bytes and metadata together in atomic `.object` files. Treat that directory as adapter-owned storage.

## What is stored, and what is not

The server compares each canvas tile it sees with the artwork on it, keeps the counts and drops the
tile's image. The object store holds:

| Objects | Growth |
| --- | --- |
| Artwork and its source images | With each template or new version |
| Comparison masks, which place the mismatch markers and tell repairs from other paint | Once per change seen on a template's tile: about 14 KB for artwork of 320 × 180 pixels, at most 250 KB for one that fills a tile |
| Link previews and the street map behind them | With each published template |
| Canvas images from before servers stopped storing them | None |

The server never deletes those older images. They are the only detailed record of the canvas from
before 10 December 2026, and progress is recounted from them. Keep the `tiles/` and `archives/`
prefixes in your backups.

## Outgoing connections

The backend needs HTTPS access to these hosts. Everything else keeps working while one is down.

| Host | Used for |
| --- | --- |
| `backend.wplace.live` | Template tiles every 6 hours, tiles under new or replaced artwork as it is published and hourly after that, and the live canvas pictures |
| `cdn.wplace.museum`, or your `MUSEUM_ARCHIVE_URL` | Backfill, link previews, and recounts of older progress. Season 0 only |
| `tile.openstreetmap.org` | The street map behind link previews |

The dashboard plays its timelapse from Wplace Museum in the viewer's own browser, so it needs
nothing from the server.

### Upgrading from a server that stored canvas images

- The object store nearly stops growing. It doesn't shrink: the images already there stay.
- `TILE_BLOB_GC_MODE` no longer does anything. Remove it.
- Progress, pace, contributions, repairs, mismatch markers and warnings carry on as before.
- Publishing or replacing artwork makes the server read up to 100 tiles from Wplace at once.
- `GET /tiles/:hash` answers 404 for a canvas seen since the upgrade. A dashboard older than the
  backend shows gaps there, so update both together.
- A server archive or volume copy still carries the older images, and restores them.

## Public server branding

Send an admin bearer token to `PATCH /v1/admin/server` to update `name`, `description`,
`discordInviteUrl`, `homeCopy`, or `logoText`. Omitted fields stay unchanged.
Use `null` to clear an optional override; `name` cannot be cleared.
Names allow 1–256 characters and descriptions allow 1–4096 characters.
Discord invite URLs allow 128 characters and are stored as `https://discord.gg/<code>`.
Logo text allows 1–64 characters.

Home copy allows 4000 characters and 20 HTTP or HTTPS links. Blank lines separate paragraphs;
`## ` starts a heading and `- ` starts a bullet. Inline `**bold**`, `*italic*`, and
`[label](https://example.com)` are supported. Everything else renders as text.
Control characters are rejected. Copy is normalized and trimmed; empty copy clears the override.

Upload raw image bytes to `PUT /v1/admin/server/assets/logo` or
`PUT /v1/admin/server/assets/preview`. PNG, JPEG, WebP, and GIF containers are accepted;
the server detects the type from the bytes. Logos allow 512 KiB and previews allow 2 MiB.
Each upload returns `{ etag, contentType }`. `DELETE` on either admin asset route clears that image.

Public `GET` and `HEAD` requests use `/v1/server/assets/logo` and `/v1/server/assets/preview`.
Append `?v=<etag>` from `/v1/server` or `/v1/manifest` for immutable caching of the current image.
Without a matching version, clients revalidate using the response ETag.
Branding settings and images persist in the configured database and blob store.

## Linked accounts

Each presence connection records, per Wplace account and per browser and network: the display name,
the browser's hashed client id, an HMAC-SHA256 of the client IP, `User-Agent`, `Accept-Language`,
`Sec-CH-UA`, `Sec-CH-UA-Platform`, `Sec-CH-UA-Mobile`, first and last seen, and a connection count.
The HMAC key is a random secret the server creates on first use and keeps in its database, so the
stored hash can't be turned back into an IP without it. The raw IP is never stored.
Rows unseen for 30 days are deleted by the periodic `gc` job. Neither table is included in
[server archives](server-archives.md).

`GET /v1/admin/accounts` with an admin token returns every account's devices and the browsers,
networks and machine descriptions two or more accounts share. The dashboard shows it at
`/admin/accounts`.

Workers read the client IP from `CF-Connecting-IP`, which Cloudflare's edge sets. Node records no IP
until `CLIENT_IP_HEADER` names a header your reverse proxy sets and overwrites, such as
`x-forwarded-for` behind Traefik or nginx, or `cf-connecting-ip` behind a Cloudflare proxy. Never name
a header the proxy passes through from the client unchanged: the client could then choose its IP.
If every account shows the same network, the proxy itself sees one address, for example a Kubernetes
load balancer with `externalTrafficPolicy: Cluster`.

## Template sources

A template version can keep the original PNG and processing recipe it was made from.
The recipe is stored with the version in the database. The PNG is stored once per content hash under `sources/` in the blob store, next to `chunks/`, up to 32 MiB each.
Back up and migrate `sources/` with the rest of the blob store. Losing it leaves template artwork intact but drops the inputs needed to re-edit it.

## Kubernetes and CNPG

The chart defaults to PostgreSQL and S3-compatible object storage. Start from
[`deploy/helm/cnpg-s3.example.yaml`](../deploy/helm/cnpg-s3.example.yaml).
For a single-volume server, set `database.adapter: sqlite`, `storage.adapter: filesystem` and
`persistence.enabled: true`, with your storage class or an existing claim. Either adapter can use the volume on its own.
Charts before 2.0.0 defaulted to SQLite, filesystem storage and an enabled volume. Values from those charts that relied on
the defaults must set all three explicitly; keep the same `persistence` size and storage class, or set `existingClaim`,
so the server keeps its volume. The chart includes the S3 credentials Secret and the PostgreSQL CA only for the adapter that uses them.
Set `database.host` to your CNPG cluster's `-rw` service.
Set `database.existingSecret` to its application secret with `username`, `password`, and `dbname` keys.
Use the application database owner, which needs permission to create and migrate tables. Do not use the PostgreSQL superuser.
Set `database.tls.existingSecret` to the cluster CA secret containing `ca.crt`.
Keep `database.tls.mode: verify-full` and use a service hostname covered by the certificate.
See [CNPG application connections](https://cloudnative-pg.io/docs/devel/applications/) for its service and secret conventions.

CNPG's object-store backup integration stores PostgreSQL backups. It does not serve application blobs.
Configure a separate application bucket and S3 endpoint, even when the same object service holds both.
See [Barman Cloud backup concepts](https://cloudnative-pg.io/plugin-barman-cloud/docs/concepts/).

Create `server.existingSecret` with different `ADMIN_TOKEN` and `CAELESTIS_READ_TOKEN` values.
Create `storage.s3.existingSecret` with the standard AWS credential variable names.
Secret contents belong in Kubernetes Secrets or your external secret manager, outside Helm values.
The chart also supports `extraEnv` entries with `secretKeyRef` for other credentials.
With PostgreSQL and S3, `/data` only caches rendered images and map tiles, so persistence may stay disabled.

```sh
helm upgrade --install caelestis deploy/helm/caelestis \
  -f deploy/helm/cnpg-s3.example.yaml \
  --set image.tag=YOUR_IMAGE_TAG,frontend.image.tag=YOUR_IMAGE_TAG --wait --timeout 10m
```

The chart creates a pod containing separate backend and frontend images, a Service, optional Ingress, and optional PVC.
It does not provision a database or S3. The frontend mounts only the volume's object directory.
Ingress TLS uses an existing TLS Secret. Add ingress-controller annotations for your WebSocket timeout policy.
Set `server.origin` to the public HTTPS origin in your Helm values.
Service-account token mounting is disabled. If you use workload identity, adapt the chart's pod configuration to that provider.

## Migrations, upgrades, and rollback

Startup acquires ownership before applying migrations or accepting traffic.
SQLite uses the existing D1 migration sequence. PostgreSQL has an equivalent baseline and ordered migrations.
All adapters record migration checksums and reject modified migration files.
Coordinator format 1 includes durable JSON state, scheduled wakeups, counters, and retry/idempotency records.
Counter acceptance and flush acknowledgements retain the existing retry semantics.
Backfills, alarm verification, tile mirroring, cleanup, and daily social rendering resume from durable wakeups.
The social renderer runs in a backend worker thread and reads the backend directly using its private read token.
It caches OpenStreetMap tiles in object storage beside the GIFs.
It keeps working when the frontend is stopped. Other jobs run in the main process with bounded concurrency.

For an upgrade, stop the old application and take a consistent database-and-object backup first.
With the chart, an explicit migration phase is available:

```sh
helm upgrade caelestis CHART --version CHART_VERSION -f my-values.yaml \
  --set replicaCount=0,migration.enabled=true --wait --wait-for-jobs --timeout 15m
helm upgrade caelestis CHART --version CHART_VERSION -f my-values.yaml \
  --set replicaCount=1,migration.enabled=false --wait --timeout 10m
```

The migration Job retries while the previous owner shuts down. It uses the same image, storage, secrets, and ownership checks.
For Docker, stop the old container and run the new image with the same environment and volumes:

```sh
docker run --rm --env-file .env -v caelestis-data:/data IMAGE \
  node apps/backend/dist/node/main.js migrate
```

Migrations have no automatic down direction. An older binary may not understand a newer schema.
Rollback requires restoring the pre-upgrade database and matching object backup, then starting the previous pinned image.
A Helm rollback alone does not reverse database changes. PVCs carry Helm's keep policy and survive uninstall.
Stop the application before copying SQLite and filesystem data. For PostgreSQL/S3, back up both while writes are stopped.
Include coordinator tables and tokens when backing up PostgreSQL. A CNPG database backup alone does not include application objects.
To move a server between Cloudflare, Docker, Kubernetes, databases, or object stores, use a
[server archive](server-archives.md). It works without access to the source provider afterwards.

## Versions and development checks

Approved app releases publish `linux/amd64` and `linux/arm64` images to Docker Hub and GHCR.
They use immutable patch and tested app-version pair tags, for example `1.2.3` and `backend-1.2.3-frontend-4.5.6`.
Latest, major, and minor aliases move when the corresponding app version changes.
Its Helm version is `1.2.3+frontend.4.5.6`. Install from the chart archive, `caelestis-<version>.tgz`,
attached to the newest **Caelestis server** release on [GitHub releases](https://github.com/mia-cx/Caelestis/releases).
Published charts pin both image digests. Pin chart versions when upgrading.
Server GitHub Releases contain the chart, registry-specific backend and frontend digests, runtime and app versions,
migration checksums, image configurations, SBOMs, commit, and `SHA256SUMS`.
The `*-dockerhub-image.txt` and `*-ghcr-image.txt` assets contain immutable references for each registry.
The legacy `*-image.txt` assets continue to identify the Docker Hub images.
The workflow refuses to replace an existing artifact with different content.
Before the first release, create the public `miacx/caelestis-backend` and `miacx/caelestis-frontend` repositories on Docker Hub.
Add a personal Docker Hub access token with write access to both repositories as the GitHub repository
secret `DOCKERHUB_TOKEN`, and its owner's Docker Hub username as the repository variable `DOCKERHUB_USERNAME`.
The token's owner also needs Read & Write access to both repositories through the `miacx` organization or one of its teams.
The images still publish under `miacx`. The workflow publishes the linked GHCR packages and Helm chart with the workflow's GitHub token.
GitHub creates new personal GHCR packages as private. The first image release pushes both packages, then stops if anonymous pulls fail.
Open each package's settings, change its visibility to Public, and rerun the release workflow.
The retry verifies the existing images before publishing the GitHub Release.
Chart or shared-package changes that affect the server need a Changeset for the affected backend/frontend app.

From source, use Node 24.24.0 and the repository's pinned pnpm:

```sh
pnpm install --frozen-lockfile
CAELESTIS_TARGET=node pnpm --filter @caelestis/backend... --filter @caelestis/frontend... build
# Run each in its own terminal with the corresponding environment configuration:
node apps/backend/dist/node/main.js
node apps/frontend/node/main.mjs
node scripts/test-portable-image.mjs miacx/caelestis-backend:local miacx/caelestis-frontend:local
```

`pnpm --filter @caelestis/backend start:node` provides the same backend startup command from the backend package.

See [stack testing](stack-testing.md) for the CI matrix, isolated CNPG tests, upgrade checks, and one-time account setup.

The image test creates and removes its own PostgreSQL, S3, network, containers, and volumes.
CI runs database contracts, restart tests, both deployment builds, image checks, vulnerability scans, and Helm schema validation.
Cloudflare remains the default frontend build target. Existing Wrangler configuration and deployment commands still apply.
