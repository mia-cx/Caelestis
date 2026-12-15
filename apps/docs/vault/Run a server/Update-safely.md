---
title: Update safely
order: 7
aliases:
  - run-a-server/deployment-and-upgrades
---

<!-- story: As a self-hoster, I want to update the server without losing data, so that my group gets new features with no risk to its history. -->
<!-- findings: F-DU1, F-DU2, N86, N87, A61 -->

Update the backend and frontend together. Compose runs the `latest` images unless `.env` pins one server release's pair or images built from a checkout.

## Before an update

If your server runs on MariaDB, don't update yet. Backend 2.0.0 removed MariaDB support, and the old version is the only one that can export your data. On the version you run now, [export a server archive](Back-up-restore-and-move#move-between-deployments) and import it into a new SQLite or PostgreSQL server. Then update that server.

Stop application writes and take a matching database-and-object backup. The Docker backup records the images the stack runs in `images.env`, since `latest` moves on, and saves images built on this host.

[Storage and backups](Back-up-restore-and-move) explains what each stack needs.

## Docker

In the checkout, stop the applications. Add the `-f` files your stack uses, such as a database or S3 overlay, to every `docker compose` command below. Without them, the applications restart with the default stores.

~~~sh
docker compose stop backend frontend
~~~

Take the backup, then update the checkout so its Compose files run the published images. A checkout from before this change builds from source and names `:local` images, which a pull cannot fetch.

~~~sh
git pull
~~~

If `.env` pins a release, put the target release's image references there; see [Container images](Container-images) for finding them. Then pull the images and start the stack.

~~~sh
docker compose pull backend frontend
docker compose up -d --wait --no-deps backend frontend
docker compose ps
docker compose logs --tail=100 backend frontend
~~~

`--no-deps` leaves the database, object store and any tunnel running as they are, even when `git pull` changed their Compose files. A recreated Quick Tunnel would get a new URL. If a release note asks you to update those services too, run `docker compose up -d --wait` without the service names. `docker compose pull` is the update step. Depending on the Compose version, a plain `docker compose up` can also fetch a newer `latest`, so starting the stack may update it. To restart after a configuration change without updating, add `--pull never`, or pin both images in `.env`.

Do not change database or object-storage adapters as part of a normal version update.

The backend acquires ownership and applies migrations before accepting traffic.

## Docker from a checkout

When `.env` names locally built images, rebuild both from the source version you intend to run, then start the stack as above without `docker compose pull`.

~~~sh
docker build --target backend -t miacx/caelestis-backend:local .
docker build --target frontend -t miacx/caelestis-frontend:local .
~~~

## Helm

Update `my-values.yaml` with the target image pair. Run the migration Job first, then start the backend with the same chart values.

~~~sh
helm upgrade caelestis deploy/helm/caelestis \
  --namespace caelestis -f my-values.yaml \
  --set replicaCount=0,migration.enabled=true \
  --wait --wait-for-jobs --timeout 15m

helm upgrade caelestis deploy/helm/caelestis \
  --namespace caelestis -f my-values.yaml \
  --set replicaCount=1,migration.enabled=false \
  --wait --timeout 10m
~~~

Use the same chart version, namespace, values, storage, and Secrets in both commands. For a published chart, replace the local path with its pinned chart reference.

## Cloudflare

Keep your self-hosted configuration and secrets. Build the target release, apply backend D1 migrations, and deploy the backend before the frontend.

For frontend configs created with Cloudflare adapter v8, remove `main` and `assets.directory` from `apps/frontend/wrangler.self-hosted.toml`. The build supplies both paths.

~~~sh
pnpm install --frozen-lockfile
pnpm --filter @caelestis/backend... build
pnpm --dir apps/backend exec wrangler d1 migrations apply DB --remote --config wrangler.self-hosted.toml
pnpm --dir apps/backend exec wrangler deploy --config wrangler.self-hosted.toml
CAELESTIS_FRONTEND_WRANGLER_CONFIG=wrangler.self-hosted.toml pnpm --filter @caelestis/frontend... build && \
  pnpm --dir apps/frontend exec wrangler deploy
~~~

Review release-specific migration instructions before running these commands. A Worker rollback does not restore D1 or R2 data.

## Check the result

Open the dashboard and a known template. Confirm its artwork and progress load. Open the connected server in the Wplace panel and check that shared updates arrive.

On Docker, check the readiness endpoint.

~~~sh
curl --fail http://localhost:3000/health/ready
~~~

Use your configured port if it differs.

## Rollback

Restore the matching backup if a migration prevents the previous version from starting.

Stop the application, restore the pre-update database and matching objects, then start the previous version: for Docker, copy the two lines from the backup's `images.env` into `.env` first, loading its `images.tar` if it has one. A Helm rollback alone does not restore the database.
