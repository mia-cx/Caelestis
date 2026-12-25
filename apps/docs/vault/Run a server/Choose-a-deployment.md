---
title: Choose a deployment
order: 1
aliases:
  - run-a-server/self-hosting
---

A Caelestis server gives your group one shared template library, shared progress and a web dashboard. Pick where it runs, follow that guide, then [set it up for your group](Set-up-your-server-for-a-group).

Each deployment runs two parts. The backend stores templates, progress and access tokens. The frontend serves the dashboard and passes painters' requests on to the backend.

| Where it runs | What you maintain | Records and artwork | Guide |
| --- | --- | --- | --- |
| One machine with Docker | A computer or VPS that stays on | SQLite and files in Docker volumes | [Run with Docker](Run-with-Docker) |
| Cloudflare | No machine. You need a Workers Paid plan. | Cloudflare's own storage: D1, R2, Durable Objects and a Queue | [Deploy on Cloudflare](Deploy-on-Cloudflare) |
| A Kubernetes cluster you already run | The cluster | SQLite and files on a persistent volume, or PostgreSQL and an S3 bucket | [Kubernetes with Helm](Kubernetes-with-Helm) |

If you have never run a server before, start with Docker and its default storage. It needs one machine and no database to manage.

## Other storage on Docker

The default Docker stack keeps everything in two Docker volumes. You can swap in other stores instead. Choose before you import any artwork, because changing a storage setting later starts an empty store and does not move your data. To move an existing server, use a [server archive](Back-up-restore-and-move#move-to-another-deployment).

| Store | When to choose it | Guide |
| --- | --- | --- |
| PostgreSQL in a container | You want standard database backups with `pg_dump` | [PostgreSQL Docker stack](Docker-Compose-with-PostgreSQL) |
| An existing CloudNativePG (CNPG) cluster | You already run PostgreSQL in Kubernetes with the CloudNativePG operator | [CNPG Docker stack](Docker-Compose-with-CNPG) |
| An S3-compatible bucket | You want artwork in object storage, local or with a provider | [S3 object storage](S3-object-storage) |

[Docker Compose stacks](Docker-Compose-stacks) shows which files to combine for each choice.

## What you need

- **Docker:** Docker with the Compose plugin, and disk space for the database and artwork. The database grows as your group paints. Map images aren't stored.
- **Cloudflare:** a Cloudflare account on the Workers Paid plan, plus Git and Node.js on your computer for the deploy.
- **Kubernetes:** a cluster, `kubectl` and Helm.

To let painters connect from their own devices, a Docker or Kubernetes server also needs an HTTPS address. [Let your group reach it](Let-your-group-reach-it) covers that. A Cloudflare server gets HTTPS addresses automatically.

## Backend replicas

Skip this section on a first install. It matters only if you run your own PostgreSQL or plan for failover.

Run one backend per database. The backend holds a lock on its database and stops if it loses the connection, so a restart policy brings it back once the database is reachable again.

PostgreSQL itself can have replicas and failover, for example through CNPG. Point Caelestis at the writable primary. Use a direct connection or session pooling, not transaction pooling, because transaction pooling cannot keep the backend's lock.

SQLite needs local or block storage with working POSIX file locks. Do not put its database on a network filesystem such as NFS or SMB.

The [source configuration reference](https://github.com/mia-cx/Caelestis/blob/main/docs/self-hosting.md#configuration) lists every server setting.
