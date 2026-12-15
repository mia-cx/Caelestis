---
title: Event servers
aliases:
  - run-a-server/event-servers
---

> [!NOTE]
> This page describes Wplace's Territory Weekend, which ran from 27 November 2026 at 16:00 UTC to 30 November 2026 at 16:00 UTC. Caelestis shows capture lobbies only while that event runs. A backend in event mode still starts and advertises lobbies, but no painter can open one today. The page stays here in case the event returns. For ordinary group painting, run a regular server with claims on.

An event server gives each Wplace team its own [capture lobbies](Territory-event-capture-lobbies) during Territory Weekend. Region claims are off in event mode.

## Enable event mode

1. Set `EVENT_SERVER=true` in the backend environment, or set `server.eventServer: true` in your [Helm values](Kubernetes-with-Helm). Leave it off for a regular server.
2. Restart the backend with that configuration. Open `/v1/server` under the backend address to check it. The response lists `capture: 1`, `capturePrivate: 1` and `capturePainters: 64`, the largest lobby a plan is sized for.
3. Invite painters. Each painter's lobby list follows the team Wplace reports for them, and that holds for administrators too. On the map, every painter sees every team's viewports and drafts. Only the members of a private lobby are hidden from everyone else.

## Invite painters

1. In Caelestis, open **Settings → Servers** and click the event server's name. Under **Access tokens**, enter a label, select **Report** and choose **Create**.

   <!-- capture: The event server's page under Settings → Servers, showing the Access tokens list and the new-token row with a full label typed, Report selected and Create. Current pixel UI, demo server, token values masked. Crop to the server page. -->

2. Choose **Copy invite link** and send it privately to the group. One report token works across teams. See [Invite painters](Invite-painters) to copy or revoke a credential.
3. Give painters the [capture lobby guide](Territory-event-capture-lobbies). Anyone with report access can open a lobby.

## Read the logs

Each recipe below filters the backend's logs for one event. Use the Kubernetes or the Docker line, whichever runs your backend. On Kubernetes, put your namespace in place of `caelestis-event`.

## Read the countdown log

```sh
# Kubernetes
kubectl -n caelestis-event logs -l app.kubernetes.io/name=caelestis,app.kubernetes.io/component=server \
  -c backend --since=6h --tail=-1 | grep '"event":"capture-countdown"' | jq -c .
# Docker
docker compose logs --no-log-prefix --since 6h backend | grep '"event":"capture-countdown"' | jq -c .
```

Each `capture-countdown` line gives one lobby's planned order:

- `startsAt` is the first slot, on the server's clock.
- `staggerMs` is the time between successive steps.
- Members on the same step paint together. Reserves have no step.

## Read usage

The server counts each painter who connects, once. It counts them under a hash of their Wplace ID, salted with a value only this server holds, so the usage count keeps no Wplace ID. The server's [linked-account records](Moderate-painters#find-linked-accounts) are separate, and they do keep each account's Wplace ID. Each time the count changes, the server logs the totals:

```sh
# Kubernetes
kubectl -n caelestis-event logs -l app.kubernetes.io/name=caelestis,app.kubernetes.io/component=server \
  -c backend --since=6h --tail=-1 | grep '"event":"caelestis-usage"' | tail -1 | jq -c .
# Docker
docker compose logs --no-log-prefix --since 6h backend | grep '"event":"caelestis-usage"' | tail -1 | jq -c .
```

`painters` is how many painters this server has seen. The server keeps the totals with the lobbies, so they survive restarts. The newest line is the current count.

## Read painters' latency to Wplace

Every painter's browser reports its latency to Wplace, with or without a capture: once just after its first paint, then every five minutes while it has something new.

```sh
# Kubernetes
kubectl -n caelestis-event logs -l app.kubernetes.io/name=caelestis,app.kubernetes.io/component=server \
  -c backend --since=6h --tail=-1 | grep '"event":"wplace-latency"' | jq -c .
# Docker
docker compose logs --no-log-prefix --since 6h backend | grep '"event":"wplace-latency"' | jq -c .
```

- `wplaceRttMs` is the median of the browser's `rttSamples`, its round trips to Wplace in the last five minutes. It is null when the browser made none.
- `paints` lists each Paint click since the previous report. `clickToSendMs` runs from the click to Wplace's request, and `sendToResponseMs` from the request to Wplace's reply. A null `sendToResponseMs` means Caelestis didn't see the reply.
- `status` is Wplace's answer. During the territory event, paints go over Wplace's territory connection instead of its `/paint` request, and Caelestis reports the reply as the matching `/paint` status:

| `status` | Meaning |
| --- | --- |
| `200` | Wplace accepted the paint. |
| `429` | Wplace rate-limited the paint. |
| `403` | Wplace refused the paint for any other reason. |
| `no-response` | No reply came. |
| `failed` | The request failed. |

[Order by latency](Territory-event-capture-lobbies#order-painters-and-switch-places) uses a separate reading that the server doesn't log. The server accepts at most one per session every ten seconds and treats it as fresh for six minutes.
