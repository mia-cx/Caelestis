---
title: Self-host a Wplace template server
description: Run your own Caelestis server for your Wplace alliance with Docker Compose on SQLite or PostgreSQL, or on Cloudflare Workers. Tokens and a dashboard included.
---

A Caelestis server keeps your alliance's Wplace templates in one place. Painters connect to it from the Caelestis extension, share its templates and report their progress, and its web dashboard shows that progress outside Wplace. Run one with Docker Compose, on SQLite or PostgreSQL, or on Cloudflare Workers. For Kubernetes, a Helm chart runs it on PostgreSQL, such as a CNPG cluster, with S3 storage.

## Choose how to run it

| Setup | Database | Artwork storage | Guide |
| --- | --- | --- | --- |
| Docker Compose | SQLite | A Docker volume | [Run with Docker](/docs/run-a-server/run-with-docker/) |
| Docker Compose with PostgreSQL | A PostgreSQL container or an existing CNPG database | A Docker volume or S3 | [Docker Compose stacks](/docs/run-a-server/docker-reference/docker-compose-stacks/) |
| Cloudflare Workers | D1 and Durable Objects | R2 | [Deploy on Cloudflare](/docs/run-a-server/deploy-on-cloudflare/) |
| Kubernetes | PostgreSQL, such as CNPG | An S3-compatible bucket | [Kubernetes with Helm](/docs/run-a-server/kubernetes-with-helm/) |

For a first server, start with Docker Compose and SQLite on one machine. You clone the repository, set an administrator token, a dashboard token, your server's name and the Wplace season in `.env`, and run `docker compose up -d --wait`. The dashboard opens at `http://localhost:3000`.

Choose the database and storage before you add artwork. Changing them later doesn't move your data; a server archive does.

[Self-hosting](/docs/run-a-server/self-hosting/) compares every setup and lists what each one needs.

## What you need

- **Docker Compose:** a machine with Docker and the Compose plugin, Git, and disk space for the database, artwork and tile history.
- **Cloudflare:** an account with Workers, D1, R2 and Analytics Engine, plus Git, Node.js and pnpm. The daily share GIFs for Discord previews need the Workers Paid plan.
- **Kubernetes:** an existing cluster, kubectl and Helm, a PostgreSQL database and an S3-compatible bucket.
- **Access from other machines** on Docker or Kubernetes: an HTTPS address, behind a reverse proxy or ingress that forwards WebSockets.

## What runs on your server

Self-hosted servers run on Node, as two containers: the backend, which stores the data, and the frontend, which serves the dashboard and forwards requests from the extension to the backend. Each release publishes both images for `linux/amd64` and `linux/arm64` to Docker Hub and GitHub's container registry.

Run one backend per database. PostgreSQL itself can have replicas and failover; Caelestis connects to the writable primary.

Caelestis ships no Bun image and no MariaDB adapter: every extra platform adds code to maintain and to test before each release. A server on MariaDB moves to SQLite or PostgreSQL with a server archive.

## Tokens for every painter

Each token grants access to one server, at one of three scopes:

| Scope | Allows |
| --- | --- |
| Read | Published templates and progress. The dashboard uses one. |
| Report | Read access, plus painting reports, presence, favourites and the painter's own claims. Give one to each painter. |
| Admin | Report access, plus managing templates, unpublished artwork and tokens. |

You create tokens in the Caelestis panel on Wplace, label each one with who has it, and send the token or an invite link that connects Caelestis for them. Revoking a token stops its access and keeps the reports it already made.

![The Access tokens list for a server, with each token's label, scope and creation date, and the form for a new token.](images/self-host/access-tokens.webp)

[Authentication and tokens](/docs/run-a-server/authentication-and-tokens/) covers each scope, the administrator token your deployment sets, and the dashboard's token.

## Folders and publishing

Group templates into folders and subfolders. Administrators publish or unpublish a template or a whole folder. Painters and the dashboard see published artwork only. See [Templates](https://caelest.is/docs/use-caelestis/templates/).

## Your own dashboard

The dashboard shows each folder and template with its progress, pace, colours left to paint, contributors and a timelapse. You give it your server's name, description, home page copy, logo, link preview image and Discord invite, which adds a join button to its header.

![A self-hosted dashboard named Berry Camp demo, with its home page copy above the template folders.](images/self-host/dashboard-result.webp)

Anyone who can reach the dashboard's address can view it. To keep it private, restrict access at your reverse proxy. See [Dashboard](/docs/use-caelestis/dashboard/).

## Move or back up with server archives

A server archive is one file that holds a whole server: templates, folders, artwork, history and progress. Use one to move between Cloudflare, Docker and Kubernetes, across databases and object stores, or to keep a backup. Access tokens stay with the old server, so you issue new ones after a move.

The [server archive reference](https://github.com/mia-cx/Caelestis/blob/main/docs/server-archives.md) lists what each archive holds. [Storage and backups](/docs/run-a-server/storage-and-backups/) covers backups and moves, and [Deployment and upgrades](/docs/run-a-server/deployment-and-upgrades/) covers updates and rollback.

## Get started

1. Install Caelestis in your browser: the [Chrome Web Store](https://chromewebstore.google.com/detail/caelestis/jmbohgmekgjlfdkoffmlmmcmbibhcdfb), [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/caelestis/), or [the userscript](https://github.com/mia-cx/Caelestis/releases/latest/download/caelestis.user.js) for other browsers. The [install guide](/docs/start-here/install/) walks through each.
2. Start your server with the [Run a server](/docs/run-a-server/) guide for your setup.
3. In Caelestis on Wplace, add your server's address, connect with your administrator token, and create a Report token for each painter.
