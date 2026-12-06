---
title: Self-host a Wplace template server
description: Run a Caelestis server for your Wplace alliance with Docker Compose (SQLite or PostgreSQL) or Cloudflare Workers. You get a dashboard and tokens for painters.
---

For a first Wplace template server, I'd run Caelestis with Docker Compose and SQLite. You can also use PostgreSQL with Compose, run Caelestis on Cloudflare Workers, or use the Helm chart on Kubernetes with PostgreSQL (a CNPG cluster, for example) and S3 storage.

Your alliance's templates live together on that server. Painters connect from the Caelestis extension to share the templates and report their progress, and you can see that progress outside Wplace on the web dashboard.

## Choose how to run it

| Setup | Database | Artwork storage | Guide |
| --- | --- | --- | --- |
| Docker Compose | SQLite | A Docker volume | [Run with Docker](/docs/run-a-server/run-with-docker/) |
| Docker Compose with PostgreSQL | A PostgreSQL container or an existing CNPG database | A Docker volume or S3 | [Docker Compose stacks](/docs/run-a-server/docker-reference/docker-compose-stacks/) |
| Cloudflare Workers | D1 and Durable Objects | R2 | [Deploy on Cloudflare](/docs/run-a-server/deploy-on-cloudflare/) |
| Kubernetes | PostgreSQL, such as CNPG | An S3-compatible bucket | [Kubernetes with Helm](/docs/run-a-server/kubernetes-with-helm/) |

For the Docker Compose and SQLite setup you need one machine. Clone the repository and put your administrator token, dashboard token, server name and Wplace season in `.env`, then run `docker compose up -d --wait`. You can open the dashboard at `http://localhost:3000`.

Pick your database and storage before adding artwork. If you change either one later, your data stays where it is until you move it with a server archive.

The [self-hosting guide](/docs/run-a-server/self-hosting/) compares all the setups and lists what you need for each.

## What you need

- For **Docker Compose** you need a machine with Docker, the Compose plugin and Git, plus disk space for the database, artwork and tile history.
- For **Cloudflare** you need an account with Workers, D1, R2 and Analytics Engine, plus Git, Node.js and pnpm. The daily share GIFs for Discord previews need the Workers Paid plan.
- For **Kubernetes** you need an existing cluster, kubectl and Helm, a PostgreSQL database and an S3-compatible bucket.
- To reach a Docker or Kubernetes server **from another machine**, you need an HTTPS address behind a reverse proxy or ingress that forwards WebSockets.

## What runs on your server

The self-hosted server runs on Node in two containers. The backend stores your data, and the frontend serves the dashboard and forwards requests from the extension to the backend. Both images go to Docker Hub and GitHub's container registry with each release, for `linux/amd64` and `linux/arm64`.

Run one backend per database. You can still have replicas and failover in PostgreSQL, and Caelestis connects to the writable primary.

I don't ship a Bun image or a MariaDB adapter, cause each extra platform is more code to maintain and test before every release. If your server's on MariaDB, you can move it to SQLite or PostgreSQL with a server archive.

## Tokens for every painter

A token gives someone access to one server. You pick one of three scopes when you make it.

| Scope | Allows |
| --- | --- |
| Read | Published templates and progress. The dashboard uses one. |
| Report | Read access, plus painting reports, presence, favourites and the painter's own claims. Give one to each painter. |
| Admin | Report access, plus managing templates, unpublished artwork and tokens. |

Open the Caelestis panel on Wplace to make a token and label it with the name of the person you're giving it to. You can send them the token itself or an invite link that connects Caelestis for them. If you revoke the token, it stops working and you keep the reports it already made.

![The Access tokens list for a server, with each token's label, scope and creation date, and the form for a new token.](images/self-host/access-tokens.webp)

[Authentication and tokens](/docs/run-a-server/authentication-and-tokens/) covers each scope, the administrator token your deployment sets, and the dashboard's token.

## Folders and publishing

You can group templates in folders and subfolders. If you're an administrator you can publish or unpublish a single template or a whole folder, and painters and the dashboard only see the artwork you've published. See [Templates](https://caelest.is/docs/use-caelestis/templates/).

## Your own dashboard

Open a folder or template on the dashboard to see its progress, pace, colours left to paint, contributors and timelapse. You can set your server's name, description, home page copy, logo and link preview image, and if you add your Discord invite you get a join button in the header.

![A self-hosted dashboard named Berry Camp demo, with its home page copy above the template folders.](images/self-host/dashboard-result.webp)

Anyone who can reach the dashboard's address can see it, so if you want to keep it private, restrict access at your reverse proxy. See [Dashboard](/docs/use-caelestis/dashboard/).

## Move or back up with server archives

A server archive puts your templates, folders, artwork, history and progress in one file. Keep it as a backup or use it to move the whole server between Cloudflare, Docker and Kubernetes, even across databases and object stores. The access tokens stay on the old server, so you'll need to issue new ones after a move.

You can see what's in the file in the [server archive reference](https://github.com/mia-cx/Caelestis/blob/main/docs/server-archives.md). For a backup or a move, see [Storage and backups](/docs/run-a-server/storage-and-backups/), and for updates and rollback, see [Deployment and upgrades](/docs/run-a-server/deployment-and-upgrades/).

## Get started

1. Get Caelestis from the [Chrome Web Store](https://chromewebstore.google.com/detail/caelestis/jmbohgmekgjlfdkoffmlmmcmbibhcdfb) or [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/caelestis/), or use [the userscript](https://github.com/mia-cx/Caelestis/releases/latest/download/caelestis.user.js) in other browsers. The [install guide](/docs/start-here/install/) covers all three.
2. Pick your setup in [Run a server](/docs/run-a-server/) and follow the guide to start it.
3. In Caelestis on Wplace, add your server's address, connect with your administrator token, and create a Report token for each painter.
