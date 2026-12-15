---
title: PostgreSQL Docker stack
---

Run the backend, the dashboard and a PostgreSQL 17 database on one Docker host. Artwork and tile history stay in the `objects` volume.

## Setup

1. Download Caelestis and fill in the common settings, as in [Run with Docker](Run-with-Docker#1-download-caelestis) steps 1 and 2.
2. Generate a database password:

   ~~~sh
   openssl rand -hex 32
   ~~~

3. Add the password and the file list to `.env`:

   ~~~dotenv
   POSTGRES_PASSWORD=paste-the-generated-password
   COMPOSE_FILE=compose.yaml:deploy/compose/postgres.yaml
   ~~~

   On Windows, use a semicolon instead of the colon. To store artwork in RustFS as well, add `:deploy/compose/s3.yaml` and the [RustFS password](S3-object-storage#local-rustfs).

4. Start the server and check that every container is healthy:

   ~~~sh
   docker compose up -d --wait
   docker compose ps
   ~~~

5. Open the dashboard and continue from [Run with Docker](Run-with-Docker#4-open-the-dashboard) step 4.

## Parameters

| Setting | Required | Purpose |
| --- | --- | --- |
| `ADMIN_TOKEN` | Yes | The administrator token. |
| `CAELESTIS_READ_TOKEN` | Yes | The dashboard's read token, different from `ADMIN_TOKEN`. |
| `SEASON` | No. Defaults to `0`. | The Wplace canvas season. `0` is the season Wplace runs today. |
| `POSTGRES_PASSWORD` | Yes | The password for the `caelestis` database user. |

`postgres.yaml` sets the database host, user, database name and adapter for the backend. It replaces the SQLite setting in `.env.example`.

PostgreSQL listens on port 5432 inside the Docker network only. The file doesn't publish that port on the host.

## Volumes

| Volume | Holds |
| --- | --- |
| `postgres` | The database: templates, progress, tokens and scheduled work. |
| `objects` | Artwork, tile history and share images. |
| `data` | The backend's local cache and state. |

Back up `postgres` and `objects` together, as in [Back up Docker with PostgreSQL](Back-up-restore-and-move#back-up-docker-with-postgresql).

## Operations

With `COMPOSE_FILE` set, the usual commands cover the database too.

Read recent logs:

~~~sh
docker compose logs --tail=100 backend postgres
~~~

Stop the server, keeping all volumes:

~~~sh
docker compose down
~~~

To update, follow [Update safely](Update-safely#docker). For a PostgreSQL database you already run with CloudNativePG, use the [CNPG Docker stack](Docker-Compose-with-CNPG) instead.
