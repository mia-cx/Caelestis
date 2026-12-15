---
title: Let your group reach it
order: 5
---

Give your server one public HTTPS address, such as `https://caelestis.example.com`, so painters can open the dashboard and connect Caelestis from their own devices. A Docker or Kubernetes server needs this. A [Cloudflare server](Deploy-on-Cloudflare) already has HTTPS addresses, so skip to [Invite links need the public address](#invite-links-need-the-public-address).

The address points at the frontend. The frontend serves the dashboard and forwards everything under `/backend`, including live WebSocket connections, to the backend. Painters add the plain address, and Caelestis adds `/backend` itself.

<!-- capture: Diagram. A painter's browser and a second device on the left, both using https://caelestis.example.com. Arrow to an HTTPS reverse proxy (label: forwards WebSocket upgrades, long-lived connections). Arrow to the frontend container on port 3000 (label: ORIGIN=https://caelestis.example.com), which serves the dashboard pages and forwards /backend requests and WebSockets to the backend container. Mark http://localhost:3000 separately as reachable only on the server machine. A small inset for Cloudflare: painters use the backend Worker's workers.dev address, visitors use the frontend Worker's address. -->

## What you need

- A domain name, or a subdomain of one, that points at the machine running the server.
- An HTTPS reverse proxy on that machine. It must forward WebSocket upgrades and allow long-lived connections, because painters stay connected while they paint.

## Put Docker behind a reverse proxy

1. Point the proxy at `127.0.0.1:3000`, the address Docker publishes by default. With [Caddy](https://caddyserver.com/docs/quick-starts/reverse-proxy), which gets a certificate and forwards WebSockets on its own, the whole `Caddyfile` is:

   ~~~
   caelestis.example.com {
   	reverse_proxy 127.0.0.1:3000
   }
   ~~~

   With nginx or another proxy, add its WebSocket settings and raise its read timeout. If the proxy runs on a different machine, set `CAELESTIS_BIND_ADDRESS` in `.env` to an address that machine can reach, and firewall the port from everyone else.

2. In `.env`, set `ORIGIN` to the public address, without a trailing slash:

   ~~~dotenv
   ORIGIN=https://caelestis.example.com
   ~~~

   The dashboard builds its links and checks form submissions against this address.

3. Optional: set `CLIENT_IP_HEADER` in `.env`, as [Pass on visitor IP addresses](#pass-on-visitor-ip-addresses) explains.

4. Restart both applications with the new settings. Add any `-f` files your stack uses, such as a database overlay:

   ~~~sh
   docker compose up -d --wait --no-deps --pull never backend frontend
   ~~~

   `--pull never` restarts on the images you already have, so this doesn't update the server.

5. On a phone or another computer, open `https://caelestis.example.com`. The dashboard should load.

## Kubernetes

Set `server.origin` to the public address and enable the chart's Ingress, or route your own. [Kubernetes with Helm](Kubernetes-with-Helm#4-choose-how-people-reach-it) covers both.

## Pass on visitor IP addresses

[Linked accounts](Moderate-painters#find-linked-accounts) compares painters' networks, so the backend needs each painter's IP address. Behind a reverse proxy, the backend sees only the proxy, and every network shows as unknown. Tell the backend which header your proxy fills with the visitor's IP address. Caddy, nginx and Traefik use `x-forwarded-for`.

- **Docker:** add `CLIENT_IP_HEADER=x-forwarded-for` to `.env`, then restart the backend: `docker compose up -d --wait --no-deps --pull never backend`, adding any `-f` files your stack uses.
- **Kubernetes:** set `server.clientIpHeader: x-forwarded-for` in your Helm values, then run the install command from [Kubernetes with Helm](Kubernetes-with-Helm#5-install) again.

Name only a header your proxy overwrites. A header the proxy passes through unchanged lets painters pick their own IP address. A Cloudflare server gets the address on its own and needs neither setting.

## Invite links need the public address

An invite link carries the address you were connected with when you created it. An invite made while connected to `http://localhost:3000` points each painter at their own computer, where no server runs.

Before you invite anyone, connect Caelestis on Wplace with the public address and your `ADMIN_TOKEN`, then create the painters' **Report** tokens and invite links from that connection. [Invite painters](Invite-painters) walks through it.

## Keep the dashboard private

Anyone who can reach the address can view what the dashboard shows: published templates and their progress. The dashboard's read token is the frontend's own credential for the backend, not a login for visitors.

For a private dashboard, add access control at your proxy, such as a password or your single sign-on. Painters connecting Caelestis still need their own tokens either way.

## Test a stack over HTTPS

To try the server from another device before you set up a domain, use a temporary Cloudflare Quick Tunnel. It needs no Cloudflare account. Anyone who has the address can reach the dashboard while the tunnel runs.

1. Add `deploy/compose/cloudflared.yaml` to your stack's file list and start it. For the default stack:

   ~~~sh
   docker compose -f compose.yaml -f deploy/compose/cloudflared.yaml up -d --wait
   ~~~

2. Find the address, a `https://….trycloudflare.com` URL, in the tunnel's log:

   ~~~sh
   docker compose -f compose.yaml -f deploy/compose/cloudflared.yaml logs cloudflared
   ~~~

3. Set `ORIGIN` in `.env` to that URL, then restart the frontend:

   ~~~sh
   docker compose -f compose.yaml -f deploy/compose/cloudflared.yaml up -d --wait --no-deps --pull never frontend
   ~~~

4. Open the URL on another device. To test painting, add the same URL in Caelestis with a token from this server.

The address changes every time the tunnel restarts. Repeat steps 2 and 3 when it does.

To close the tunnel, stop it, remove the `ORIGIN` line from `.env` and restart the frontend:

~~~sh
docker compose -f compose.yaml -f deploy/compose/cloudflared.yaml stop cloudflared
docker compose up -d --wait --no-deps --pull never frontend
~~~
