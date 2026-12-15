---
title: Update safely
order: 7
aliases:
  - run-a-server/deployment-and-upgrades
---

Update your server to a new release without risking your group's history. Every update follows the same order: stop the server, back it up, update, check, and only then let painters back in. If something goes wrong, the backup lets you [roll back](#rollback).

Update the backend and frontend together, to the same release. A new backend changes the database on first start, and an older backend may not understand the changed database.

## Before an update

Read the release notes on [GitHub releases](https://github.com/mia-cx/Caelestis/releases) for every **Caelestis server** release between yours and the new one. Some ask for an extra step.

If your server runs on MariaDB, don't update yet. Backend 2.0.0 removed MariaDB, and only the version you run now can export your data. On that version, [export a server archive](Back-up-restore-and-move#back-up-with-a-server-archive), [import it](Back-up-restore-and-move#restore-a-server-archive) into a new SQLite or PostgreSQL server, and update that one.

Don't change the database or storage settings during an update. That points the server at a new, empty store.

## Docker

Run these from the `Caelestis` folder. If your stack uses extra Compose files, such as a database or S3 overlay, add the same `-f` files to every command, or set `COMPOSE_FILE` once as [Docker Compose stacks](Docker-Compose-stacks#keep-the-same-file-list) shows. Without them, the server starts on the default, empty stores.

1. Back up. For the default stack or PostgreSQL, follow [Back up, restore and move](Back-up-restore-and-move#choose-a-backup-method) and leave the server stopped at the end. For other stacks, take a [server archive](Back-up-restore-and-move#back-up-with-a-server-archive), then stop the server:

   ~~~sh
   docker compose stop backend frontend
   ~~~

2. Update the Compose files:

   ~~~sh
   git pull
   ~~~

   This comes before pulling images because the Compose files in older copies built the server from source, and `docker compose pull` can't fetch those images.

3. If `.env` pins a release with `CAELESTIS_BACKEND_IMAGE` and `CAELESTIS_FRONTEND_IMAGE`, replace both with the new release's references. [Container images](Container-images#find-a-release-pair) shows where to find them. Without those lines, the server runs the newest release.
4. Download the new images and start the server on them:

   ~~~sh
   docker compose pull backend frontend
   docker compose up -d --wait --no-deps backend frontend
   docker compose ps
   ~~~

   The backend updates the database before it accepts painters. `--no-deps` leaves the database, object store and any tunnel running as they are. A recreated Quick Tunnel would get a new address. If the release notes ask you to update those services too, run `docker compose up -d --wait` without the service names.

5. [Check the result](#check-the-result).

`docker compose pull` is the step that updates. To restart after a settings change without updating, use `docker compose up -d --wait --pull never`.

## Docker from a checkout

If `.env` names images you built yourself, rebuild both from the source version you want, instead of step 4's `docker compose pull`:

~~~sh
docker build --target backend -t miacx/caelestis-backend:local .
docker build --target frontend -t miacx/caelestis-frontend:local .
~~~

Then start them with step 4's `docker compose up` command.

## Helm

1. Download the new release's chart archive, as in [Kubernetes with Helm](Kubernetes-with-Helm#1-download-the-chart), and point `chart` at it:

   ~~~sh
   chart="$HOME/Downloads/caelestis-<new version>.tgz"
   ~~~

2. Stop the server:

   ~~~sh
   kubectl -n caelestis scale deployment/caelestis-caelestis --replicas=0
   ~~~

3. Back up. On SQLite and a volume, snapshot or copy the volume now. On PostgreSQL and S3, back up the database and bucket with your usual tools, or take a [server archive](Back-up-restore-and-move#back-up-with-a-server-archive) before step 2.
4. Run the database update as a one-off Job, then start the server:

   ~~~sh
   helm upgrade caelestis "$chart" \
     --namespace caelestis -f my-values.yaml \
     --set replicaCount=0,migration.enabled=true \
     --wait --wait-for-jobs --timeout 15m

   helm upgrade caelestis "$chart" \
     --namespace caelestis -f my-values.yaml \
     --set replicaCount=1,migration.enabled=false \
     --wait --timeout 10m
   ~~~

   The chart refuses to run the Job unless `replicaCount` is `0`, because the old backend must let go of the database first. On SQLite, its volume can only attach to one Pod at a time. Use the same values file and Secrets in both commands.

5. [Check the result](#check-the-result).

## Cloudflare

1. Back up with a [server archive](Back-up-restore-and-move#back-up-with-a-server-archive), including `finish-export`.
2. In your `Caelestis` folder, update the source and build it:

   ~~~sh
   git pull
   pnpm install --frozen-lockfile
   pnpm --filter @caelestis/backend... build
   ~~~

3. Compare your two `wrangler.self-hosted.toml` files with the updated `wrangler.self-hosted.example.toml` files beside them. Copy over anything new, such as a Durable Object binding with its `migrations` entry, or a queue. Create a new queue first with `wrangler queues create`, as in [Deploy on Cloudflare](Deploy-on-Cloudflare#2-sign-in-and-create-storage). If your frontend config has `main` or `assets.directory` lines, delete them. The build sets both.
4. Update the database, then deploy the backend before the dashboard:

   ~~~sh
   pnpm --dir apps/backend exec wrangler d1 migrations apply DB --remote --config wrangler.self-hosted.toml
   pnpm --dir apps/backend exec wrangler deploy --config wrangler.self-hosted.toml
   CAELESTIS_FRONTEND_WRANGLER_CONFIG=wrangler.self-hosted.toml pnpm --filter @caelestis/frontend... build && \
     pnpm --dir apps/frontend exec wrangler deploy
   ~~~

5. [Check the result](#check-the-result).

## Check the result

1. On Docker, check that the dashboard answers. Use your port if you changed it:

   ~~~sh
   curl --fail http://localhost:3000/health/ready
   ~~~

2. Open the dashboard and a template you know. Check that its artwork and progress load.
3. In Caelestis on Wplace, open **Settings → Servers**. Your server shows the new backend version beside its name.

If the server doesn't start, see [Server troubleshooting](Server-troubleshooting).

## Rollback

An older release may not start on a database the new one changed, and a Helm or Worker rollback doesn't undo those changes. To go back, restore the backup you took before the update:

- **Docker, default stack:** run `docker compose down`, which keeps the updated volumes in case you need them. Then follow [Restore Docker volumes](Back-up-restore-and-move#restore-docker-volumes) with a new project name and your normal port. The two lines from the backup's `images.env` start the release you had.
- **Docker with PostgreSQL:** stop the server, restore the dump with `pg_restore` into an emptied database, extract `objects.tar`, and pin the old images in `.env`.
- **Helm:** scale to `0`, restore the volume or the database and bucket, then run the second `helm upgrade` command with the old chart archive.
- **Server archive, on any deployment:** install the old release with an empty database and object store, then [restore the archive](Back-up-restore-and-move#restore-a-server-archive).
