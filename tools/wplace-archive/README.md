# wplace-archive

Activity-aware incremental snapshot/archive of the Wplace tile canvas. Polite
by design: conditional GETs, respects `Retry-After`, caps its own rate, and
prototypes against a local mock so no test traffic reaches production.

> Status: **runs against the local mock.** The `archived` orchestrator keeps a
> fixed number of requests in flight, asks the scheduler which tiles are due,
> and reports live throughput. `state-index` is built but not yet wired in, so a
> restart re-learns every tile's cadence. Not yet deployed.

## Layout

| Crate | Job | Model |
| --- | --- | --- |
| `crates/contracts` | shared types + traits (the seam) | opus-5.5 |
| `crates/config` | load/validate TOML, incl. `base_url` | gpt-6.2-sol |
| `crates/classify` | `(status,headers,body) -> Outcome` | gpt-6.2-sol |
| `crates/ratelimit` | per-lane token bucket, 429 backoff | gpt-6.2-sol |
| `crates/state-index` | tile state, checkpoint/resume | gpt-6.2-sol |
| `crates/metrics` | counters / rates / percentiles | gpt-6.2-sol |
| `crates/lanes` | derive + bind IPv6 source addresses | opus-5.5 |
| `crates/fetch` | conditional-GET hot path | opus-5.5 |
| `crates/store` | content-addressed, deduplicated blobs + pointer journal | opus-5.5 |
| `crates/schedule` | per-tile change-rate EWMA, tiles ordered by due time | opus-5.5 |
| `crates/temporal` | per-region activity model (bonus dataset) | opus-5.5 |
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

A loopback `source.base_url` sends from loopback and ignores `[egress]`.
