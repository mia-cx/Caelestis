---
title: Event servers
---

> [!WARNING] Temporary
> Event servers are only for Wplace's Territory Weekend. This support will be removed after the event ends on Monday, 30 November 2026 at 16:00 UTC.

## Enable event mode

Set `EVENT_SERVER=true` on the backend, or set `server.eventServer: true` in your [Helm values](Kubernetes-with-Helm). Leave it off for a regular server. An event server advertises `capture: 1` for capture lobbies.

Presence follows the Wplace team each session reports. Painters see only their team's painters; administrators see painters from every team. [Capture lobbies](Territory-event-capture-lobbies) stay within a team, even for administrators. Region claims are off.

## Invite painters

[Create a **Report** token](Authentication-and-tokens#create-a-token) in **Settings → Access tokens** under the event server and share it with your painters. You can share one report token across teams; no token is bound to a team.

Anyone with a report token can open a lobby and host it. The host runs their lobby: its settings, order, wall and countdown. If the host leaves, the member who has been in the lobby longest takes over. Administrators can run any lobby they join.

## Read the countdown log

For Kubernetes, substitute your namespace for `caelestis-event`:

```sh
kubectl -n caelestis-event logs -l app.kubernetes.io/name=caelestis,app.kubernetes.io/component=server \
  -c backend --since=6h --tail=-1 | grep '"event":"capture-countdown"' | jq -c .
```

Each `capture-countdown` line gives a lobby's planned order. `startsAt` is the first slot on the server's clock. `staggerMs` separates successive steps. Members on the same step paint together; reserves have no step.

## Read usage

The server counts each painter who connects once, under a hash of their Wplace ID salted with a value only this server holds, so no Wplace ID is stored. Each time the count changes, it logs the totals:

```sh
kubectl -n caelestis-event logs -l app.kubernetes.io/name=caelestis,app.kubernetes.io/component=server \
  -c backend --since=6h --tail=-1 | grep '"event":"caelestis-usage"' | tail -1 | jq -c .
```

`painters` is how many painters this server has seen. The totals are kept with the lobbies, so they survive restarts; the newest line is the current count.

## Read painters' latency to Wplace

Every painter's browser reports its latency to Wplace without a capture: once just after its first paint, then every five minutes while it has something new.

A browser in a lobby also sends its round trip on its own, for **Order by latency**. It sends one as soon as it has a measurement, then again when that changes or every five minutes. The server takes at most one every ten seconds per session and never logs it. A reading counts for sorting for six minutes after it arrives. When someone sorts the lobby, the readings that sort used are stored on each member and sent with the lobby, so everyone in it sees them beside each name. A server on an older Caelestis ignores these and the order choice.

```sh
kubectl -n caelestis-event logs -l app.kubernetes.io/name=caelestis,app.kubernetes.io/component=server \
  -c backend --since=6h --tail=-1 | grep '"event":"wplace-latency"' | jq -c .
```

`wplaceRttMs` is the median of the browser's `rttSamples` round trips to Wplace in the last five minutes, null when it made none. `paints` lists each Paint click since the previous report: `clickToSendMs` from the click to Wplace's request and `sendToResponseMs` from the request to its reply.

`status` is Wplace's HTTP status if it replied. The territory event paints over Wplace's territory socket instead: its reply reads as `/paint` would answer: `200` accepted, `429` rate-limited and `403` any other refusal. The timings run from the paint message to its reply. Otherwise look for `no-response` or `failed`. A null `sendToResponseMs` means the reply wasn't observed.
