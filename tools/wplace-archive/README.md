# wplace-archive

Activity-aware incremental snapshot/archive of the Wplace tile canvas. Polite
by design: conditional GETs, respects `Retry-After`, caps its own rate, and
prototypes against a local mock so no test traffic reaches production.

> Status: **runs against the local mock.** The `archived` orchestrator keeps a
> fixed number of requests in flight over paced IPv6 lanes, backs a lane off on
> 429, and reports live throughput. What it learns about each tile's cadence is
> saved to `storage.path/learned.bin` every 5 minutes and on Ctrl-C or SIGTERM, and a
> restart resumes from it. Not yet deployed.

## Layout

| Crate | Job | Model |
| --- | --- | --- |
| `crates/contracts` | shared types + traits (the seam) | opus-5.5 |
| `crates/config` | load/validate TOML, incl. `base_url` | gpt-6.2-sol |
| `crates/ratelimit` | per-lane token bucket, 429 backoff | gpt-6.2-sol |
| `crates/metrics` | counters / rates / percentiles | gpt-6.2-sol |
| `crates/lanes` | derive + bind IPv6 source addresses | opus-5.5 |
| `crates/fetch` | conditional-GET hot path, each response classified as an `Outcome` | opus-5.5 |
| `crates/store` | content-addressed, deduplicated tile PNGs + timestamped revision journal | opus-5.5 |
| `crates/schedule` | per-tile change-rate EWMA, tiles ordered by due time | opus-5.5 |
| `crates/temporal` | per-region activity model (bonus dataset) | opus-5.5 |
| `crates/activity` | per-tile hourly change counts on disk, ranked predictors, hourly rates, trend rollups (`wpa-activity-backtest <store>` ranks the predictors on a journal; `wpa-activity-trends <dir>` prints the trends) | opus-5.5 |
| `crates/publish` | encode the timelapse, roll up the trends, upload what changed to R2 | opus-5.5 |
| `bins/archived` | orchestrator (`wplace-archive`): captures, and frees captures once encoded | opus-5.5 |
| `bins/encoder` | encodes and uploads every store's timelapse (`wpa-encoder`) | opus-5.5 |
| `bins/leaderboards` | records Wplace's leaderboards and alliances over time (`wpa-leaderboards`) | opus-5.6 |
| `bins/rankings` | publishes the recorded leaderboards and alliances (`wpa-rankings`) | opus-5.6 |
| `bins/mock-server` | local tile server (`wpa-mock`), serves from memory | gpt-6.2-sol |
| `bins/bench` | load-ramp driver (`wpa-bench`) | gpt-6.2-sol |
| `bins/backfill` | timelapse from Wplace Daily Archives' weekly snapshots (`wpa-backfill`), alliance records from its daily databases (`wpa-backfill-alliances`) | opus-5.5 |

## Run against the mock

```sh
cargo run --release -p wpa-mock -- --root <dir of x/y.png tiles>
cp config.example.toml config.toml
cargo run --release -p wplace-archive            # Ctrl-C to stop
cargo run --release -p wpa-bench -- --base-url http://127.0.0.1:8787
```

Without `[egress]`, requests go out as one lane paced by `global_max_rate`: from the loopback
address in `source.base_url`, or for a real server from whichever address the system routes
from. `source.region = { x = [first, last], y = [first, last] }` limits the archive to a
rectangle of tiles, for example a small busy area for a first live run.

A fresh store starts in two passes. Pass 1 asks every tile with a HEAD, which Wplace answers
with 200 and `Last-Modified` for a painted tile and 404 for an empty one, and stores nothing.
Pass 2, a capture, GETs only the painted tiles, most recently changed first, so the first
keyframe is as close to one moment as it can be; the timelapse starts there. A restart
during pass 1 runs it again; one during pass 2 finishes it. Then the adaptive loop takes
over, with the empty tiles on the frontier at their re-probe cadence.

The adaptive loop polls a tile once per its expected gap between changes, from the tile's own
change rate or the activity forecast. New paint sets that gap to at most its age at the poll:
a tile painted 30 seconds before a poll is asked again about 30 seconds later, so a burst of
painting is followed every few seconds, and each quiet poll after it doubles the wait. A
change also hastens the eight tiles around it, down to a minute after the poll, so growing
art is followed into tiles that were empty or long quiet. The
loop sends only those polls, however much more the lanes allow. Every 10 seconds the status
line shows how many answered requests each captured change cost over that interval:

```text
212 req/s, 4.3 req/change, 1.8 MB/s painted, p50 41.2 ms, p99 180.5 ms | painted 51200, unchanged 160311, empty 2201, throttled 0, errors 3
```

A **watch** checks a whole area at least so often between two times, empty tiles included, for
something known in advance. Each is a `[[watch]]` in the config (`archive.watch` in the chart):

```toml
[[watch]]
name   = "Christmas"             # optional, for the log
region = { x = [400, 535], y = [0, 100] }
every  = "2m"
from   = "2026-12-24T18:00:00Z"  # optional; at once without it
until  = "2027-01-01T00:00:00Z"
```

It begins and ends by itself, so one can be planned well ahead; an archiver that starts in the
middle of one joins it. Its tiles come due spread over one `every`, never in a burst. Where
watches overlap the fastest counts, and a tile that changes faster keeps its own pace. When one
ends, its tiles go straight back to the pace learned for them. That pace keeps learning from
their changes meanwhile, but not from how fast they were polled.

The archiver runs until Ctrl-C or SIGTERM unless `runtime.stop_after` says otherwise. `"capture"` asks
every tile once (on a fresh store, both passes) and stops when all have answered; a duration
such as `"24h"` stops after that long. Either way it saves what it learned before exiting. A
capture cut short leaves `capture-started` in the store, and the next start finishes it,
asking only the tiles that haven't answered since; once complete, the file goes and the next
capture asks the whole canvas again.

Everything the archiver derives from the store rebuilds itself when missing or behind: the
activity counts and forecast from the journal, as far back as it reaches. `wpa-encoder` does
the same for the timelapse (pages, mip levels, trends), which it encodes and uploads at start
and then on its schedule. Ctrl-C or SIGTERM stops the encoder immediately. Its next
run recovers any interrupted encode or upload.

A restart after a kill loses the polls since the last save of learned state (every 5
minutes). The archiver notes in `polled-until` every 10 seconds that requests are still being answered, and a
restart takes each tile due before then as polled when due, so it asks only what came due
after the killed run stopped.

To run the real IPv6 lanes against the mock, `scripts/lanes-sandbox.sh` gives a command a
private network namespace with a /56 on loopback (no root, the host is untouched). Inside it,
start the mock on `[::1]` with `--limit-rate` to answer 429s, and point a config with
`[egress] prefix = "fd77:a4c::/56"` at `http://[::1]:8787`:

```sh
scripts/lanes-sandbox.sh -- bash -c '
  target/release/wpa-mock --listen "[::1]:8787" --root tiles --limit-rate 24 &
  trap "kill $!" EXIT   # the mock goes when the archiver does, however it exits
  target/release/wplace-archive lanes.toml'
```

## Publish the timelapse

The archiver only captures. `wpa-encoder <encoder.toml>` (see `encoder.example.toml`)
publishes every store it names, reading each without its lock while its archiver runs. Every
`encode_every` (5 minutes by default) it encodes each store's journal since the last encode
into that store's timelapse directory, at most `max_revisions` lines at a time, so a backlog
such as a fresh snapshot goes in batches and a store with more left encodes again at once.
Every `every` (5m to 24h) it uploads the files that changed to the bucket at `endpoint`,
manifest last. Stores take turns, one encode or upload at a time; one that fails is retried
next round while the others go on. The bucket's keys come from `R2_ACCESS_KEY_ID` and
`R2_SECRET_ACCESS_KEY`, never the config file. An encode or upload that fails part-way is
finished by the next one. Each upload prints a line for the encodes since the last one:

```text
shard 0: published 1200 changes: encoded in 2.1s, uploaded 40 files (3.2 MB) in 4.0s; freed 30 segments; sustains 98 changes/s
```

The upload record holds a line per file still in the timelapse directory, sorted, and each
upload walks it beside the directory, so neither is held in memory whole.

The last figure is the capture rate this cycle's cost per change can keep up with, while
publishing takes at most half the time. Every timelapse uses Wplace's 64-colour palette in
Wplace's order; one encoded before that is refused, and has to be encoded again into an empty
directory. `wpa-encode <store> <timelapse dir>` still encodes by hand.

Each publish also rolls the activity counts the archiver syncs every hour up into a trend
dataset under `trends/` in the same directory: changes and watched time per UTC day, ISO week,
month and year, for every tile and every area of the pyramid up to the whole canvas. Beside
the changes it rolls up the pixel changes and overpaints each encode counts (pixels changed
again the same UTC day), from the day the encoder began counting them; the player's heatmaps
read both. `wpa_codec::trends` documents the format. Only the periods that gained counts are
rewritten.
`wpa-activity-trends <timelapse or store dir> [day|week|month|year] [level]` prints it.

### What stays on the hot volume

Level 0 of the timelapse records every change losslessly, so the archiver keeps no capture
once it is encoded, and only as much history as something still reads:

1. With `storage.timelapse` set to the directory the encoder writes, the archiver checks the
   timelapse's manifest every minute and, once its journal offset has moved, deletes the
   captures no journal line from that offset on names. Only the archiver, which holds the
   store's lock, deletes. Captures wait on this one shard of objects at a time, so none can
   name an object as it goes.
2. It then drops the journal lines that both the encoder and the activity counts have
   consumed, once they outweigh what the rewrite copies. The journal keeps each tile's current
   revision in its header, and offsets into it stay valid across a drop.
3. The activity counts keep the last 393 days (`wpa_activity::RETAIN_HOURS`): as far back as
   the forecast reads. Older weeks are deleted; the trend dataset in the timelapse keeps them.
4. Each upload deletes each timelapse segment the bucket already holds as it is now, except
   every page's last, which the next encode resumes.

So `storage.path` holds minutes of captures, an hour or two of journal and a year of hourly
counts, and `storage.timelapse` each page's last segment plus the indexes, manifest and
trends, and the segments encoded since the last upload.
`watched.jsonl` records each run through its last answered poll. A full checkpoint
interval without answers starts a new span when polling resumes. The cluster uploads every 6 hours.

## Run as shards

`[shard] count = N` (a power of two, 1 to 1024) makes the archiver one of N shards, each run
with its own store and its index in `WPA_SHARD_INDEX`. The canvas splits into its 1024 level-6
pyramid pages (64×64 tiles each) in Morton order, and shard *k* owns the *k*th of N equal runs
of them (`wpa_pyramid::shard_of`), within `source.region` when that is set too. Each shard
sends from the *k*th of N equal parts of `egress.prefix`, counting up from its first address.
`WPA_EGRESS_PREFIX`, when set, is the shard's own prefix and replaces its part, so a real
prefix stays out of committed configs.

In Kubernetes, each shard pod sends from its own routed /64. `scripts/pod-egress.sh` runs as
its sidecar: it reads the LAN /64 from the router's adverts, keeps the pod's /64 (the
delegated /56 with the pod's subnet ID) routed to the pod's loopback, and writes it to a file
the archiver starts from. When the delegated prefix changes, the sidecar follows it and the
archiver restarts on the new /64.

Shards only spread the downloading: the archive is one timelapse in one destination, the
bucket's root, in format 4 ([docs/format-4.md](docs/format-4.md)): packs of up to 32 MiB,
small enough that a read into one Cloudflare's CDN hasn't cached stays quick, and one
manifest, so an upload costs a write per pack and one for the manifest. `wpa-encoder`
encodes every shard (`index` in its `[[shards]]` entry) at once, each into its own
directory, pages up to level 6; every `every` it publishes the archive from its own
directory (`timelapse`): the levels above, built from the shards' level-6 pages, one
manifest whose end is the earliest shard's, the summed trends, and every shard's pages, cut
at that end. In the chart, the encoder pod mounts every shard's volume and its own, so the
shards and the encoder all run on the node holding the volumes (`nodeSelector`).

The canvas from before the archive started comes from Wplace Daily Archives: `wpa-backfill`
converts Hugi-R's weekly snapshots into a timelapse under `eralyon/` in the same bucket,
which the player plays first and credits. See [docs/backfill-eralyon.md](docs/backfill-eralyon.md).

## Record the leaderboards

`wpa-leaderboards <leaderboards.toml>` records Wplace's worldwide top 50s every 15 minutes, and the
boards of each painted region every hour and before each daily reset. It is a pod of its own in
the chart, off by default (`leaderboards.enabled`), with its own /64, volume and image digest.
[docs/leaderboards.md](docs/leaderboards.md) has the schedule, the file format and how to check on
it. Without `[egress]`, all requests leave from this machine's own address:

```toml
base_url         = "https://backend.wplace.live"
user_agent       = "Mozilla/5.0"
path             = "leaderboards"
per_address_rate = 4.5
stores           = ["shard-0/store"]                    # which regions were painted
watch            = [{ x = [464, 471], y = [32, 35] }]   # always recorded

[alliances]                                             # records alliances too
addresses        = 2                                    # with [egress], beside its own
per_address_rate = 2.0
```

## Publish the rankings

`wpa-rankings <records> --bucket <name> --endpoint <url>` uploads what the recorder has recorded
under `rankings/` in the bucket, every 5 minutes, for Wplace Museum. It is a pod of its own in the
chart, off by default (`rankings.enabled`), and only reads the records.
[docs/rankings.md](docs/rankings.md) has what is published and how a page reads it. With `--once`
and a `file://` endpoint it publishes to a directory and ends.

## Museum CDN

`cdn.wplace.museum` and `cdn.caelest.is` are custom domains on the same R2 bucket,
`wplace-timelapse`. Each has its own cache. The encoder publishes once.

Enable Smart Tiered Cache in the museum zone. Scope both Cache Rules to
`http.host eq "cdn.wplace.museum"` so they leave the player and its link previews alone.

| Path ends in | Edge cache | Browser cache |
| --- | --- | --- |
| `.json` | 60 seconds | 60 seconds for manifests and the place index |
| `.pack` | One year | Respect the immutable headers on the packs |

Keep HTTP errors out of the cache. A missing pack can become available on the next upload.
Keep the default cache key so requests from different origins get their own CORS headers.

Before switching the [player](../../apps/museum/src/lib/startup.ts), check the CDN certificate
and test both `https://wplace.museum` and `https://staging.wplace.museum` as the request's
`Origin`. The bucket allows `GET`, `HEAD` and the `Range` header. Fetch `/manifest.json`,
`/eralyon/manifest.json` and `/places/index.json`, then request a byte range from a pack
each one names. Check for the matching `Access-Control-Allow-Origin` on both fresh and cached
responses, a `206` with the requested `Content-Range` and a cache hit on a repeated read.

## Release

`scripts/build-image.sh [--push]` builds the container image,
`ghcr.io/mia-cx/wplace-archive:<short git sha>`, with every binary but the player in
`/usr/local/bin`. It reads its config from `/config/archive.toml` and keeps its store in `/data`.

The archiver releases with Wplace Museum on its own Changesets pull request
(`chore(release): version the archiver`). `@caelestis/wplace-museum` carries the version and
changelog for both. Merging that pull request deploys wplace.museum, tags the image as
`ghcr.io/mia-cx/wplace-archive:v<version>`, and prints its digest in the run summary for the
cluster to pin. Each push to `main` deploys the site to staging.wplace.museum.
