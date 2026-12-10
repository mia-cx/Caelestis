# wplace-archive

Activity-aware incremental snapshot/archive of the Wplace tile canvas. Polite
by design: conditional GETs, respects `Retry-After`, caps its own rate, and
prototypes against a local mock so no test traffic reaches production.

> Status: **runs against the local mock.** The `archived` orchestrator keeps a
> fixed number of requests in flight over paced IPv6 lanes, backs a lane off on
> 429, and reports live throughput. What it learns about each tile's cadence is
> saved to `storage.path/learned.bin` every 5 minutes and on Ctrl-C, and a
> restart resumes from it. Not yet deployed.

## Layout

| Crate | Job | Model |
| --- | --- | --- |
| `crates/contracts` | shared types + traits (the seam) | opus-5.5 |
| `crates/config` | load/validate TOML, incl. `base_url` | gpt-6.2-sol |
| `crates/classify` | `(status,headers,body) -> Outcome` | gpt-6.2-sol |
| `crates/ratelimit` | per-lane token bucket, 429 backoff | gpt-6.2-sol |
| `crates/metrics` | counters / rates / percentiles | gpt-6.2-sol |
| `crates/lanes` | derive + bind IPv6 source addresses | opus-5.5 |
| `crates/fetch` | conditional-GET hot path | opus-5.5 |
| `crates/store` | content-addressed, deduplicated lossless WebP blobs + timestamped revision journal | opus-5.5 |
| `crates/schedule` | per-tile change-rate EWMA, tiles ordered by due time | opus-5.5 |
| `crates/temporal` | per-region activity model (bonus dataset) | opus-5.5 |
| `crates/activity` | per-tile hourly change counts on disk, ranked predictors, hourly rates, trend rollups (`wpa-activity-backtest <store>` ranks the predictors on a journal; `wpa-activity-trends <dir>` prints the trends) | opus-5.5 |
| `crates/publish` | encode the timelapse, roll up the trends, upload what changed to R2, pack captures onto long-term storage | opus-5.5 |
| `bins/archived` | orchestrator (`wplace-archive`) | opus-5.5 |
| `bins/mock-server` | local tile server (`wpa-mock`), serves from memory | gpt-6.2-sol |
| `bins/bench` | load-ramp driver (`wpa-bench`) | gpt-6.2-sol |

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
rectangle of tiles, for example a small busy area for a first live run. The archiver runs
until Ctrl-C unless `runtime.stop_after` says otherwise: `"capture"` asks every tile once and
stops when all have answered; a duration such as `"24h"` stops after that long. Either way it
saves what it learned before exiting. A capture cut short leaves `capture-started` in the
store, and the next capture asks only the tiles that haven't answered since; once complete,
the file goes and the next capture asks the whole canvas again.

Everything the archiver derives from the store rebuilds itself when missing or behind: the
activity counts and forecast from the journal, and the timelapse (pages, mip levels, trends),
which it publishes at start and then every `publish.every`.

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

With a `[publish]` section, the archiver publishes on its own every `publish.every` (1h to
24h): it encodes the journal since the last publish into `publish.dir`, then uploads the files
that changed to the bucket at `publish.endpoint`, manifest last. The bucket's keys come from
`R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`, never the config file. A publish that fails
part-way is finished by the next one. Each prints a line like:

```text
published 1200 changes: encoded in 2.1s, uploaded 40 files (3.2 MB) in 4.0s; sustains 98 changes/s
```

The last figure is the capture rate this publish's cost per change can keep up with, while a
publish takes at most half its interval. Every timelapse uses Wplace's 64-colour palette in
Wplace's order; one encoded before that is refused, and has to be encoded again into an empty
directory. `wpa-encode <store> <timelapse dir>` still encodes by hand.

Each publish also rolls the activity counts the archiver syncs every hour up into a trend
dataset under `trends/` in the same directory: changes and watched time per UTC day, ISO week,
month and year, for every tile and every area of the pyramid up to the whole canvas.
`wpa_codec::trends` documents the format. Only the periods that gained changes are rewritten.
`wpa-activity-trends <timelapse or store dir> [day|week|month|year] [level]` prints it.

### Pack captures onto long-term storage

The store keeps each captured tile as lossless WebP, under the blake3 hash of the PNG the
server sent. With `publish.pack`, an absolute directory such as one on an HDD pool, each
publish then frees the hot volume (`storage.path` and `publish.dir`) once its upload succeeds:

1. It packs the journal lines its encode consumed into
   `<publish.pack>/<shard index or "all">/<first seen_ms>-<last seen_ms>.tar`: the lines as
   `revisions.jsonl`, and each object they name as `objects/<hash>.webp`. The pack is synced
   and renamed into place before the store records how far it has packed.
2. It deletes each packed object no later journal line names. Captures wait on this one
   shard of objects at a time, so none can name an object as it goes.
3. It deletes each timelapse segment the bucket already holds as it is now, except every
   page's last, which the next encode resumes.

A step that fails deletes nothing it hasn't packed, and the next publish runs it again. The
journal, learned state, activity counts and the timelapse's indexes and manifest stay on the
hot volume. The cluster publishes every 6 hours. The publish line then ends with what packing
did, for example `packed 1200 revisions and 800 objects (41.0 MB); freed 790 objects and 30
segments in 1.2s`.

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

A shard publishes its pages up to level 6 at their usual keys, and its manifest and trends
under `shards/<k>/`. `wpa-merge <config.toml>` builds the levels above and the root manifest
and trends, then exits; run it every `publish.every`. It reads only the config's `[publish]`
section, keeps its own state in `publish.dir` (give it a directory no archiver uses), and
downloads only what the shards changed since its last run.

`scripts/build-image.sh [--push]` builds the container image,
`ghcr.io/mia-cx/wplace-archive:<short git sha>`, with every binary but the player in
`/usr/local/bin`. It reads its config from `/config/archive.toml` and keeps its store in `/data`.
