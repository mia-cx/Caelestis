---
title: Choose a deployment
order: 1
aliases:
  - run-a-server/self-hosting
---

<!-- story: As a self-hoster, I want to compare the ways to run a Caelestis server, so that I pick the one that fits my group and my hardware. -->
<!-- findings: F-SH1, F-SH3, N65, A56 -->

Run your own Caelestis server to share templates and progress with a group. The backend stores the data. The frontend serves the dashboard and forwards client requests.

## Choose a deployment

| Setup | Database and artwork storage | Guide |
| --- | --- | --- |
| Docker, default | SQLite and files in Docker volumes | [Run with Docker](Run-with-Docker) |
| Docker with PostgreSQL | PostgreSQL container and filesystem objects | [PostgreSQL](Docker-Compose-with-PostgreSQL) |
| Docker with an existing CNPG database | External PostgreSQL primary and filesystem or S3 objects | [CNPG](Docker-Compose-with-CNPG) |
| Docker with S3 | Any supported database, with RustFS or an external bucket | [S3 storage](S3-object-storage) |
| Kubernetes | Helm chart with PostgreSQL, such as CNPG, and S3, or SQLite and files on a persistent volume | [Kubernetes with Helm](Kubernetes-with-Helm) |
| Cloudflare | Workers, D1, R2, Durable Objects and Queues | [Deploy on Cloudflare](Deploy-on-Cloudflare) |

For a first local installation, start with Docker's default stack. You can choose another database or object store before creating data.

Changing a storage setting does not move existing data to another provider.

## What you need

For Docker, you need Docker Compose and disk space for the database, template images, and retained tile history. The supplied stack runs the published backend and frontend images.

## Backend replicas

Run one active backend per database. The backend holds an ownership lock and stops if it loses the database connection.

PostgreSQL can have replicas and failover, including through CNPG. Caelestis connects to the writable primary. Use a direct connection or session pooling, not transaction pooling.

SQLite needs local or block-backed storage with working POSIX locks. Do not put its database on a network filesystem.

The [source configuration reference](https://github.com/mia-cx/Caelestis/blob/main/docs/self-hosting.md) lists all runtime variables.
