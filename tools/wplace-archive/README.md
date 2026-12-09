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
| `crates/store` | content-addressed, deduplicated blobs + timestamped revision journal | opus-5.5 |
| `crates/schedule` | per-tile change-rate EWMA, tiles ordered by due time | opus-5.5 |
| `crates/temporal` | per-region activity model (bonus dataset) | opus-5.5 |
| `crates/activity` | per-tile hourly change counts on disk, ranked predictors, hourly rates, trend rollups (`wpa-activity-backtest <store>` ranks the predictors on a journal; `wpa-activity-trends <dir>` prints the trends) | opus-5.5 |
| `crates/publish` | encode the timelapse, roll up the trends, upload what changed to R2 | opus-5.5 |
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
until Ctrl-C unless `runtime.stop_after` says otherwise: `"capture"` asks every tile once
(even right after a restart) and stops when all have answered; a duration such as `"24h"`
stops after that long. Either way it saves what it learned before exiting.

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
