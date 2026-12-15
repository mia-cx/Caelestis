---
title: Server troubleshooting
order: 9
---

<!-- story: As a self-hoster, I want to diagnose a server that won't start, update or serve the dashboard, so that I can get my group painting again. -->
<!-- findings: F-TR3, N59, A54 -->

## The dashboard says it cannot reach the server

On Docker, inspect container health and recent logs.

~~~sh
docker compose ps
docker compose logs --tail=100 backend frontend
curl --fail http://localhost:3000/health/ready
~~~

Use the stack's normal Compose files and configured host port.

## A container fails to start

Read its logs before changing configuration.

| Error area | Check |
| --- | --- |
| Database ownership | Only one active backend uses this database. |
| PostgreSQL connection | The host is reachable and writable. Check the credentials and TLS settings. |
| PostgreSQL pooling | Use a direct connection or session pooling, not transaction pooling. |
| SQLite lock or permissions | Storage supports POSIX locks and is writable by UID/GID 1000. |
| Object storage | The bucket exists and credentials permit the required operations. |
| Migration checksum or incomplete migration | Preserve the error and backup. Do not edit migration files to bypass it. |

See the appropriate [stack guide](Docker-Compose-stacks) for its parameters.

## An upgrade failed

If migrations changed the database, an older image alone may not recover it. Follow the [rollback procedure](Update-safely#rollback) using matching database and object backups.
