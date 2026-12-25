---
title: Back up, restore and move
order: 8
aliases:
  - run-a-server/storage-and-backups
---

Keep a copy of your server you can bring back after a failure or a bad update, and move the server to another machine or deployment type.

## What to keep

A server keeps its data in two stores, and a backup needs both from the same moment.

| Store | Holds |
| --- | --- |
| Database | Templates, folders, progress, access tokens and scheduled work. |
| Objects | Artwork, mismatch markers, share images, and any map images an older release stored. |

Also keep your deployment settings, such as `.env`, the Helm values and Secrets, or the Wrangler configs, somewhere private and out of Git. A restore needs the same tokens.

## Choose a backup method

| Your server | Back up with |
| --- | --- |
| Docker, default stack | [A copy of both Docker volumes](#back-up-the-default-docker-stack) |
| Docker with PostgreSQL and filesystem objects | [A database dump and the objects volume](#back-up-docker-with-postgresql) |
| Any server, including S3 storage, CNPG, Kubernetes and Cloudflare | [A server archive](#back-up-with-a-server-archive) |

On Cloudflare, use a server archive. A D1 export and a copy of the R2 bucket miss the state Cloudflare keeps in Durable Objects.

## Back up the default Docker stack

This copies the SQLite database and the artwork while the server is stopped, and records the exact images it ran.

1. In the `Caelestis` folder, stop the applications:

   ~~~sh
   docker compose stop backend frontend
   ~~~

2. Copy both volumes and record the images:

   ~~~sh
   umask 077
   backup_dir="backups/$(date -u +%Y%m%dT%H%M%SZ)"
   mkdir -p "$backup_dir"
   docker compose run --rm --no-deps -T --entrypoint tar backend \
     -C /data -cf - . > "$backup_dir/data.tar" &&
   docker compose run --rm --no-deps -T --entrypoint tar backend \
     -C /objects -cf - . > "$backup_dir/objects.tar" &&
   git rev-parse HEAD > "$backup_dir/source-commit.txt" &&
   backend_image=$(docker image inspect --format '{{if .RepoDigests}}{{index .RepoDigests 0}}{{else}}{{.Id}}{{end}}' \
     "$(docker compose images -q backend)") &&
   frontend_image=$(docker image inspect --format '{{if .RepoDigests}}{{index .RepoDigests 0}}{{else}}{{.Id}}{{end}}' \
     "$(docker compose images -q frontend)") &&
   printf 'CAELESTIS_BACKEND_IMAGE=%s\nCAELESTIS_FRONTEND_IMAGE=%s\n' \
     "$backend_image" "$frontend_image" > "$backup_dir/images.env" &&
   case "$backend_image $frontend_image" in
     sha256:*|*" sha256:"*)
       docker image save -o "$backup_dir/images.tar" "$backend_image" "$frontend_image" ;;
   esac &&
   echo "Backup complete: $backup_dir"
   ~~~

   Go on only if it printed **Backup complete**. Otherwise a copy failed and the backup may be partial.

3. Check that both archives list files:

   ~~~sh
   tar -tf "$backup_dir/data.tar"
   tar -tf "$backup_dir/objects.tar"
   ~~~

4. If you're [updating](Update-safely), leave the server stopped and go back to the update. Otherwise start it again:

   ~~~sh
   docker compose start backend frontend
   ~~~

5. Copy the `backups` folder off the machine, and keep it with a copy of `.env`.

`images.env` names the exact images the server ran, ready to paste into `.env` on a restore. If you built your own images, they exist only on this machine, so the backup also saves them to `images.tar`.

## Back up Docker with PostgreSQL

Use this with the [PostgreSQL Docker stack](Docker-Compose-with-PostgreSQL) and filesystem objects. Add the stack's `-f` files to every command, or set `COMPOSE_FILE` as [Docker Compose stacks](Docker-Compose-stacks#keep-the-same-file-list) shows.

1. Stop the applications. The database keeps running.

   ~~~sh
   docker compose stop backend frontend
   ~~~

2. Dump the database, copy the objects volume and record the images:

   ~~~sh
   umask 077
   backup_dir="backups/$(date -u +%Y%m%dT%H%M%SZ)"
   mkdir -p "$backup_dir"
   docker compose exec -T postgres pg_dump -U caelestis -d caelestis -Fc > "$backup_dir/postgres.dump" &&
   docker compose run --rm --no-deps -T --entrypoint tar backend \
     -C /objects -cf - . > "$backup_dir/objects.tar" &&
   git rev-parse HEAD > "$backup_dir/source-commit.txt" &&
   backend_image=$(docker image inspect --format '{{if .RepoDigests}}{{index .RepoDigests 0}}{{else}}{{.Id}}{{end}}' \
     "$(docker compose images -q backend)") &&
   frontend_image=$(docker image inspect --format '{{if .RepoDigests}}{{index .RepoDigests 0}}{{else}}{{.Id}}{{end}}' \
     "$(docker compose images -q frontend)") &&
   printf 'CAELESTIS_BACKEND_IMAGE=%s\nCAELESTIS_FRONTEND_IMAGE=%s\n' \
     "$backend_image" "$frontend_image" > "$backup_dir/images.env" &&
   case "$backend_image $frontend_image" in
     sha256:*|*" sha256:"*)
       docker image save -o "$backup_dir/images.tar" "$backend_image" "$frontend_image" ;;
   esac &&
   echo "Backup complete: $backup_dir"
   ~~~

   Go on only if it printed **Backup complete**.

3. If you're [updating](Update-safely), leave the server stopped and go back to the update. Otherwise run `docker compose start backend frontend`.
4. Copy the `backups` folder off the machine, and keep it with a copy of `.env`.

[Restore Docker with PostgreSQL](#restore-docker-with-postgresql) brings it back.

## Back up with a server archive

A server archive is one file that holds the whole server: records, progress history and every object. It works on every deployment and storage type. It doesn't hold access tokens, so after restoring one you issue new invites.

From the start of an export until you finish it, the server is paused: Caelestis on Wplace can't load templates from it or report painting to it. Painters can still paint on Wplace, but the server records none of it, so export during a quiet period.

The archive client runs on your computer. It needs Git and [Node.js 24](https://nodejs.org/), which includes Corepack to install the right pnpm. On Windows, run the commands in Git Bash.

1. Build the client in a copy of the repository. The `Caelestis` folder from a Docker install works.

   ~~~sh
   corepack enable
   pnpm install --frozen-lockfile
   pnpm --filter @caelestis/backend... build
   ~~~

2. Set the server's administrator token and its archive address in your shell. The address is where the backend answers, followed by `/backend/v1`:

   ~~~sh
   export ADMIN_TOKEN=paste-the-administrator-token
   server=https://caelestis.example.com/backend/v1
   ~~~

   | Your server | Archive address |
   | --- | --- |
   | Docker | `http://localhost:3000/backend/v1` on the server machine, with your port if you changed it, or your public address followed by `/backend/v1` |
   | Kubernetes | `http://127.0.0.1:13001/backend/v1`, through the port forward below |
   | Cloudflare | The backend Worker's `workers.dev` address followed by `/backend/v1`, such as `https://my-caelestis-backend.example.workers.dev/backend/v1` |

   On Kubernetes, the server reports itself not ready while an archive operation runs, so the cluster stops sending it traffic, including the archive commands. Reach the backend directly instead. In a second terminal, start this and leave it running until you've finished:

   ~~~sh
   kubectl -n caelestis port-forward deployment/caelestis-caelestis 13001:3001
   ~~~

3. Export. The file name is set once, so a rerun after an interruption uses the same one:

   ~~~sh
   archive="server-$(date -u +%Y%m%dT%H%M%SZ).ndjson"
   node apps/backend/dist/archive/cli.js export "$server" "$archive"
   ~~~

   It ends with **Archive written to**, followed by the file name. The server stays paused.

4. Reopen the server:

   ~~~sh
   node apps/backend/dist/archive/cli.js finish-export "$server"
   ~~~

If an export stops partway, run only the `node` line again. It resumes from the `.cursor` file beside the archive, so keep the two together. In a new shell, set `server` again, and set `archive` to the existing file's name: `ls *.ndjson.cursor` shows it, with `.cursor` added. Every new export gets a new file name. To see what the server is doing, run `node apps/backend/dist/archive/cli.js status "$server"`.

On Kubernetes with SQLite and a volume, you can also copy the volume instead. Scale the server down and wait for its Pod to stop, then snapshot or copy the volume, then scale back to `1`:

~~~sh
kubectl -n caelestis scale deployment/caelestis-caelestis --replicas=0
kubectl -n caelestis wait --for=delete pod -l 'app.kubernetes.io/instance=caelestis,!job-name' --timeout=2m
~~~

## Restore

Restore into an empty server, never over a running one. Test a restore somewhere isolated first, and never point a test server at the live database or bucket.

### Restore Docker volumes

1. Clone Caelestis into a new folder, as in [Run with Docker](Run-with-Docker#1-download-caelestis), and copy in the backed-up `.env`. The restored database accepts only the tokens it had.
2. Give the copy its own Compose project and port. The project name decides which volumes Docker uses, so pick one no other project on this machine has used, or the restore lands in that project's volumes. Add to its `.env`:

   ~~~dotenv
   COMPOSE_PROJECT_NAME=caelestis-restore-20261215
   CAELESTIS_HTTP_PORT=3001
   ~~~

   Every restore that extracts a backup needs a new name, including a second attempt. `docker volume ls` shows the names already taken: each volume starts with its project's name.

   For the real restore, take a final backup of the old server, as in [Back up the default Docker stack](#back-up-the-default-docker-stack) or [Back up Docker with PostgreSQL](#back-up-docker-with-postgresql), but skip the step that starts it again. Then run `docker compose down` in its folder, so nothing changes after that backup, and restore it into a new project on your normal port. A test copy misses everything the server recorded after its backup, so don't put it into service.
3. Pin the images the backup ran: paste the two lines from `images.env` into `.env`, replacing any `CAELESTIS_*_IMAGE` lines already there. If the backup has `images.tar`, load it first with `docker image load -i /path/to/backup/images.tar`.
4. Extract both archives into the new, empty volumes, then start the server:

   ~~~sh
   docker compose run --rm --no-deps -T --entrypoint tar backend \
     -C /data -xf - < /path/to/backup/data.tar
   docker compose run --rm --no-deps -T --entrypoint tar backend \
     -C /objects -xf - < /path/to/backup/objects.tar
   docker compose up -d --wait
   ~~~

5. Open the dashboard on the new port and open a known template. Check that its artwork, progress and history load.

### Restore Docker with PostgreSQL

1. Clone Caelestis into a new folder and copy in the backed-up `.env`, as in [Restore Docker volumes](#restore-docker-volumes) step 1. Use the same Compose files as the backed-up server: the same `-f` files on every command, or the same `COMPOSE_FILE` line in `.env`.
2. Give the copy its own project name and port, and pin the backed-up images, as in [Restore Docker volumes](#restore-docker-volumes) steps 2 and 3.
3. Start the empty database, restore the dump into it, extract the objects, then start the server:

   ~~~sh
   docker compose up -d --wait postgres
   docker compose exec -T postgres pg_restore -U caelestis -d caelestis --exit-on-error < /path/to/backup/postgres.dump
   docker compose run --rm --no-deps -T --entrypoint tar backend \
     -C /objects -xf - < /path/to/backup/objects.tar
   docker compose up -d --wait
   ~~~

   If `pg_restore` reports an error, the database wasn't empty. Remove this project with `docker compose down -v`, give the copy a new project name, and start again from step 3.

4. Open the dashboard on the new port and open a known template. Check that its artwork, progress and history load.

### Restore a server archive

1. Install a new server of the same or a newer release, with an empty database and object store. On Docker, that's a fresh Compose project.
2. Set `ADMIN_TOKEN` in your shell to the **new** server's administrator token, and `server` to its archive address, as in [Back up with a server archive](#back-up-with-a-server-archive) step 2. On Kubernetes, start the port forward from that step first. Then import:

   ~~~sh
   node apps/backend/dist/archive/cli.js import "$server" server-20261215T090000Z.ndjson
   ~~~

   The new server stays paused until the import finishes.

3. Open a known template and check its artwork and history.
4. Create new **Report** tokens and send painters new invites. The archive holds no tokens.

## Move to another deployment

A server archive moves a server between Docker, Kubernetes and Cloudflare, and between storage types, such as SQLite to PostgreSQL.

1. Install the destination server and leave it empty. [Set it up](Set-up-your-server-for-a-group) only after the import.
2. Build the archive client and export the old server, as in [Back up with a server archive](#back-up-with-a-server-archive) steps 1 to 3. Don't run `finish-export`: the old server stays paused, so it takes in nothing the archive lacks. Until painters connect to the destination, Caelestis records none of their painting, so move during a quiet period.
3. Import into the destination, as in [Restore a server archive](#restore-a-server-archive).
4. Check a template and its history, then issue new tokens and invites on the destination. Painters connect to the new address.

The [server archive reference](https://github.com/mia-cx/Caelestis/blob/main/docs/server-archives.md) covers interrupted transfers and what an archive holds.

## Back up templates from the panel

Without access to the server machine, an administrator can still save every template on a server from Caelestis on Wplace: open the server's menu in the template list and choose **Back up**. The file holds each template's artwork, placement and settings, and **Restore backup** or **Import template** brings it back on any server or browser. It doesn't hold progress history or tokens, so keep a full backup as well. [Export, back up or move](Export-back-up-or-move) covers the file.

## Storage constraints

SQLite needs a filesystem with working POSIX file locks. Use local or block storage, not a network filesystem.

Give each server its own database and its own object directory or bucket. Let Caelestis manage the files in them.

Changing `DB_ADAPTER` or `OBJECT_STORAGE` points the server at a different, empty store. It doesn't copy anything. To change stores, [move the server](#move-to-another-deployment).
