---
title: Docker Compose stacks
---

Pick the Compose files that give your Docker server the database and artwork storage you chose. `compose.yaml` runs the backend and frontend with SQLite and filesystem storage. Each extra file swaps in another store.

Choose before the first start. Switching later starts an empty store and doesn't copy your data. To change stores on a running server, [move it with a server archive](Back-up-restore-and-move#move-to-another-deployment).

## Stack files

| Database | Artwork on the filesystem | Artwork in local RustFS (S3) |
| --- | --- | --- |
| SQLite | `compose.yaml` | `compose.yaml` + `deploy/compose/s3.yaml` |
| PostgreSQL in a container | `compose.yaml` + `deploy/compose/postgres.yaml` | `compose.yaml` + `deploy/compose/postgres.yaml` + `deploy/compose/s3.yaml` |
| Existing CloudNativePG (CNPG) | `compose.yaml` + `deploy/compose/cnpg.yaml` | `compose.yaml` + `deploy/compose/cnpg.yaml` + `deploy/compose/s3.yaml` |

For a bucket at an external S3 provider, leave out `s3.yaml` and set the bucket in `.env` instead.

## Set up once

1. Download Caelestis and fill in the common settings, as in [Run with Docker](Run-with-Docker#1-download-caelestis) steps 1 and 2.
2. Add the settings for your stores from their guide:
   - [PostgreSQL Docker stack](Docker-Compose-with-PostgreSQL)
   - [CNPG Docker stack](Docker-Compose-with-CNPG)
   - [S3 object storage](S3-object-storage)
3. Save your file list in `.env`, as below, then continue with [Run with Docker](Run-with-Docker#3-start-the-server) step 3.

## Keep the same file list

Every `docker compose` command for this server must use the same files. If one runs without them, the server starts on the default stores, which are empty.

Save the list once in `.env`, and every command picks it up. On Linux and macOS, separate the files with colons. For PostgreSQL with RustFS:

~~~dotenv
COMPOSE_FILE=compose.yaml:deploy/compose/postgres.yaml:deploy/compose/s3.yaml
~~~

On Windows, separate them with semicolons instead.

Without `COMPOSE_FILE`, pass the same files with `-f` on every command:

~~~sh
docker compose -f compose.yaml -f deploy/compose/postgres.yaml -f deploy/compose/s3.yaml up -d --wait
~~~

## Common operations

The commands in [Run with Docker](Run-with-Docker) work for every stack once `COMPOSE_FILE` is set. To update, always follow [Update safely](Update-safely#docker): it backs up first and restarts only the backend and frontend.

To try the stack from another device over HTTPS, add `deploy/compose/cloudflared.yaml` as in [Test a stack over HTTPS](Let-your-group-reach-it#test-a-stack-over-https).
