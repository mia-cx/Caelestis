---
title: Event servers
aliases:
  - run-a-server/event-servers
---

<!-- story: As a self-hoster, I want to read how event servers were set up for Territory Weekend, so that I can run one if the event returns. -->
<!-- findings: F-ES1, F-ES3, F-ES4, N80, N81, N82, A62 -->

> [!NOTE]
> This page describes Wplace's Territory Weekend, which ran from 27 November 2026 at 16:00 UTC to 30 November 2026 at 16:00 UTC. The capture lobbies an event server hosts only appear while that event runs, so you can't use them today. The page stays here in case the features return for a later event.

Run an event server to give each team its own capture lobbies during Wplace’s Territory Weekend. Region claims are off in event mode.

## Enable event mode

1. Set `EVENT_SERVER=true` in the backend environment, or set `server.eventServer: true` in your [Helm values](Kubernetes-with-Helm). Leave it off for a regular server.
2. Restart the backend with that configuration. Check its `/v1/server` endpoint under the backend URL: the capabilities include `capture: 1`.
3. Invite painters. Each session follows the team Wplace reports. Administrators can see painters from every team, but their lobby list still belongs to their own team.

## Invite painters

1. In Caelestis, open **Settings → Servers** and click the event server's name. Under **Access tokens**, enter a label, select **Report** and choose **Create**.

   ![Report selected beside the token label and Create button on the local event server.](images/capture/create-report.png)

2. Choose **Copy invite link** and send it privately to the group. One report token works across teams. See [Authentication and tokens](Invite-painters) to copy or revoke a credential.
3. Give painters the [capture lobby guide](Territory-event-capture-lobbies). Anyone with report access can open a lobby.

## Read the countdown log

For Kubernetes, substitute your namespace for `caelestis-event`:

```sh
kubectl -n caelestis-event logs -l app.kubernetes.io/name=caelestis,app.kubernetes.io/component=server \
  -c backend --since=6h --tail=-1 | grep '"event":"capture-countdown"' | jq -c .
```

Each `capture-countdown` line gives a lobby's planned order. `startsAt` is the first slot on the server's clock. `staggerMs` separates successive steps. Members on the same step paint together; reserves have no step.

## Read usage

The server counts each painter who connects once, under a hash of their Wplace ID salted with a value only this server holds, so the usage count itself keeps no Wplace ID. The server's [linked-account records](Moderate-painters#find-linked-accounts) do keep each account's Wplace ID. Each time the count changes, it logs the totals:

```sh
kubectl -n caelestis-event logs -l app.kubernetes.io/name=caelestis,app.kubernetes.io/component=server \
  -c backend --since=6h --tail=-1 | grep '"event":"caelestis-usage"' | tail -1 | jq -c .
```

`painters` is how many painters this server has seen. The totals are kept with the lobbies, so they survive restarts; the newest line is the current count.

## Read painters' latency to Wplace

Every painter's browser reports its latency to Wplace without a capture: once just after its first paint, then every five minutes while it has something new.

[Order by latency](Territory-event-capture-lobbies#order-painters-and-switch-places) uses a separate, unlogged reading. The server accepts at most one per session every ten seconds and considers it fresh for six minutes.

```sh
kubectl -n caelestis-event logs -l app.kubernetes.io/name=caelestis,app.kubernetes.io/component=server \
  -c backend --since=6h --tail=-1 | grep '"event":"wplace-latency"' | jq -c .
```

`wplaceRttMs` is the median of the browser's `rttSamples` round trips to Wplace in the last five minutes, null when it made none. `paints` lists each Paint click since the previous report: `clickToSendMs` from the click to Wplace's request and `sendToResponseMs` from the request to its reply.

`status` is Wplace's HTTP status if it replied. The territory event paints over Wplace's territory socket instead: its reply reads as `/paint` would answer: `200` accepted, `429` rate-limited and `403` any other refusal. The timings run from the paint message to its reply. Otherwise look for `no-response` or `failed`. A null `sendToResponseMs` means the reply wasn't observed.
