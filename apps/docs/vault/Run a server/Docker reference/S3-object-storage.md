---
title: S3 object storage
---

Store your Docker server's artwork, mismatch markers and share images in an S3-compatible bucket: a local RustFS service on the same host, or a bucket at a provider. S3 works with SQLite, PostgreSQL and CNPG.

Choose before you import any artwork. Switching storage later starts an empty store and doesn't copy your objects.

## Local RustFS

`deploy/compose/s3.yaml` adds [RustFS](https://github.com/rustfs/rustfs), an S3-compatible store, and creates a `caelestis` bucket in it. Its data stays in a Docker volume on this host.

1. Download Caelestis and fill in the common settings, as in [Run with Docker](Run-with-Docker#1-download-caelestis) steps 1 and 2.
2. Generate a password for RustFS with `openssl rand -hex 32`.
3. Add the password and the file list to `.env`. For SQLite with RustFS:

   ~~~dotenv
   MINIO_ROOT_PASSWORD=paste-the-generated-password
   COMPOSE_FILE=compose.yaml:deploy/compose/s3.yaml
   ~~~

   For PostgreSQL, use `COMPOSE_FILE=compose.yaml:deploy/compose/postgres.yaml:deploy/compose/s3.yaml` and also set `POSTGRES_PASSWORD`. On Windows, separate the files with semicolons.

4. Start the server:

   ~~~sh
   docker compose up -d --wait
   ~~~

| Setting | Default or purpose |
| --- | --- |
| `MINIO_ROOT_USER` | `caelestis` |
| `MINIO_ROOT_PASSWORD` | Required. RustFS and both application containers use it. |
| `rustfs` volume | RustFS's data. |
| Address inside Docker | `http://s3:9000`. RustFS isn't published on the host. |

The settings keep their `MINIO_` names because this file ran MinIO before RustFS, and existing `.env` files keep working.

## External S3 provider

1. Create a bucket just for this server, and credentials that can read, write, delete and list its objects. The provider must support conditional writes with `If-None-Match: *`.
2. Add the bucket to `.env`. Use your provider's endpoint and signing region:

   ~~~dotenv
   OBJECT_STORAGE=s3
   S3_BUCKET=caelestis
   S3_ENDPOINT=https://s3.example.com
   S3_REGION=us-east-1
   S3_FORCE_PATH_STYLE=false
   AWS_ACCESS_KEY_ID=paste-your-access-key
   AWS_SECRET_ACCESS_KEY=paste-your-secret-key
   ~~~

   Set `S3_FORCE_PATH_STYLE=true` if your provider needs path-style addresses. For temporary credentials, also set `AWS_SESSION_TOKEN`.

3. Start the server with your database's usual files, without `s3.yaml`. `compose.yaml` passes these settings to both application containers.

## Backups

The database and the bucket belong together: back them up from the same moment. A [server archive](Back-up-restore-and-move#back-up-with-a-server-archive) holds both in one file and works with any provider.

Use one bucket per Caelestis server. If you run CNPG, keep its database backups in a different bucket.

On Kubernetes, the Helm chart configures S3 itself. See [Kubernetes with Helm](Kubernetes-with-Helm#postgresql-and-s3).

## Upgrading from MinIO

Older releases ran MinIO in `s3.yaml`. On the first start with the new files, Caelestis copies the MinIO volume into RustFS, checks every object and only then starts the backend. The MinIO volume stays untouched, so it remains a complete rollback copy.

1. Follow [Update safely](Update-safely#docker), with one change: in step 4, start with `docker compose up -d --wait`, without service names, so Compose also starts the new RustFS services. The copy needs as much free disk space as the MinIO volume, and checking a large store takes a while.
2. Confirm the copy was checked:

   ~~~sh
   docker compose logs s3-migrate s3-init
   ~~~

   Look for `MinIO migration: verified`.
3. Open the dashboard and a known template, and check its artwork and history.

If a check fails, the backend doesn't start and the MinIO volume is still intact. The log names the problem. The [source guide](https://github.com/mia-cx/Caelestis/blob/main/docs/self-hosting.md#moving-from-minio-to-rustfs) explains how to copy again, and how to delete the MinIO volume once everything works.
