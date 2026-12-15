---
title: Server troubleshooting
order: 9
---

Find out why your server won't start, won't update, or won't serve the dashboard. Start with the logs: almost every failure names its cause there.

On Docker, run these from the `Caelestis` folder, with the same `-f` files your stack uses:

~~~sh
docker compose ps
docker compose logs --tail=100 backend frontend
~~~

On Kubernetes, use `kubectl -n caelestis get pods` and `kubectl -n caelestis logs deployment/caelestis-caelestis -c backend`, or `-c frontend`. On Cloudflare, open the Worker's logs in the Cloudflare dashboard.

## The dashboard says it cannot reach the server

The dashboard reads from the backend with its own read token, so check both:

~~~sh
curl --fail http://localhost:3000/health/ready
~~~

Use your port if you changed it. A failure here means the frontend can't read from the backend.

- **The backend isn't running or is unhealthy.** See [A container fails to start](#a-container-fails-to-start).
- **The read token is wrong.** On Docker and Kubernetes, the backend refuses to start when `CAELESTIS_READ_TOKEN` names a revoked token. On Cloudflare, the backend keeps running and only the dashboard fails. Either way, [replace the dashboard read token](Set-up-your-server-for-a-group#dashboard-read-token) with an active **Read** token.
- **A server archive export is running or unfinished.** The server pauses reads while it exports, and the frontend reports itself not ready until the export finishes. On Kubernetes, that takes the Pod out of service. Finish it with `finish-export`, through the port forward on Kubernetes, as in [Back up with a server archive](Back-up-restore-and-move#back-up-with-a-server-archive).

## A container fails to start

Read its log before you change any settings. Find the area the error names:

| The error mentions | Check |
| --- | --- |
| Database ownership | Only one backend uses this database. Stop any other copy. |
| PostgreSQL connection | The host is reachable and is the writable primary. Check the user, password and TLS settings. |
| PostgreSQL pooling | The server connects directly or through session pooling, not transaction pooling. |
| SQLite lock or permissions | The storage supports POSIX file locks, and user ID `1000` can write to it. |
| Object storage | The bucket exists, and the credentials can read, write, delete and list objects. |
| `ADMIN_TOKEN and CAELESTIS_READ_TOKEN must be different` | The two tokens in your settings are different values. |
| `CAELESTIS_READ_TOKEN must identify an active read-only token` | [Replace the dashboard read token](Set-up-your-server-for-a-group#dashboard-read-token). |
| Migration checksum, or an incomplete migration | Keep the error message and your backup, and [report it](https://github.com/mia-cx/Caelestis/issues). Don't edit migration files to get past it. |

[Docker Compose stacks](Docker-Compose-stacks) lists the settings each storage choice needs.

## An update failed

If the new version doesn't start after it changed the database, starting the old image again may not work either. [Roll back](Update-safely#rollback) with the backup you took before the update.
