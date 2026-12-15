---
title: CNPG Docker stack
---

Connect a Docker server to a PostgreSQL database you already run in Kubernetes with the CloudNativePG (CNPG) operator. Caelestis runs in Docker and uses the cluster's writable primary.

If Caelestis will run inside Kubernetes too, use [Kubernetes with Helm](Kubernetes-with-Helm) instead.

## Requirements

- The cluster's writable primary, reachable from the Docker host on a hostname its certificate covers. A Kubernetes-only `.svc` address usually doesn't resolve outside the cluster.
- A database and user for Caelestis that can create and migrate tables.
- The cluster's CA certificate, saved as a file on the Docker host.

CNPG keeps the credentials in the `<cluster>-app` Secret and the CA in the `<cluster>-ca` Secret. To read them, with `kubectl` pointed at the cluster's namespace:

~~~sh
kubectl get secret <cluster>-app -o jsonpath='{.data.dbname}' | base64 -d; echo
kubectl get secret <cluster>-app -o jsonpath='{.data.username}' | base64 -d; echo
kubectl get secret <cluster>-app -o jsonpath='{.data.password}' | base64 -d; echo
kubectl get secret <cluster>-ca -o jsonpath='{.data.ca\.crt}' | base64 -d > cnpg-ca.crt
~~~

## Setup

1. Download Caelestis and fill in the common settings, as in [Run with Docker](Run-with-Docker#1-download-caelestis) steps 1 and 2.
2. Put the CA file somewhere on the Docker host and make it readable by user ID `1000`, which the backend runs as. A CA certificate isn't secret, so `chmod 644 cnpg-ca.crt` is fine. Docker won't start the backend if the file is missing.
3. Add the connection and the file list to `.env`:

   ~~~dotenv
   PGHOST=postgres.example.com
   PGPORT=5432
   PGDATABASE=caelestis
   PGUSER=caelestis
   PGPASSWORD=paste-the-application-password
   PG_TLS_CA_FILE=/absolute/path/to/cnpg-ca.crt
   COMPOSE_FILE=compose.yaml:deploy/compose/cnpg.yaml
   ~~~

   On Windows, use a semicolon instead of the colon in `COMPOSE_FILE`.

4. Start the server and check that it's healthy:

   ~~~sh
   docker compose up -d --wait
   docker compose ps
   ~~~

5. Open the dashboard and continue from [Run with Docker](Run-with-Docker#4-open-the-dashboard) step 4.

## Parameters

| Setting | Purpose |
| --- | --- |
| `PGHOST` | The writable primary's hostname. The backend checks the certificate against it. |
| `PGPORT` | The database port. Defaults to `5432`. |
| `PGDATABASE`, `PGUSER`, `PGPASSWORD` | The application database and its credentials, from `<cluster>-app`. |
| `PG_TLS_CA_FILE` | The CA file on the Docker host. Docker mounts it read-only into the backend. |

Keep the common `ADMIN_TOKEN`, `CAELESTIS_READ_TOKEN` and `SEASON` settings. `cnpg.yaml` selects PostgreSQL and verifies the server's certificate and hostname.

## Storage

The database lives in CNPG. Artwork stays in the Docker `objects` volume, unless you [use S3 instead](S3-object-storage).

CNPG's own backups cover the database only, not Caelestis artwork or tile history. Back up both, or take a [server archive](Back-up-restore-and-move#back-up-with-a-server-archive), which holds everything.

## Failover and operations

Connect directly or through session pooling. Transaction pooling can't keep the backend's lock on the database.

Run one backend. If it loses the database connection, it stops, and Docker restarts it until the writable primary is reachable again, for example after a failover.

Read recent backend logs:

~~~sh
docker compose logs --tail=100 backend
~~~

Stop the server:

~~~sh
docker compose down
~~~

To update, follow [Update safely](Update-safely#docker).
