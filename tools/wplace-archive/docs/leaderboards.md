# Leaderboard records

`wpa-leaderboards <leaderboards.toml>` records Wplace's leaderboards over time. Wplace shows only
the current ones, so a ranking nobody recorded is gone at the next reset. Nothing here is
published: the records stay on the recorder's own volume.

## What is recorded, and when

All times are UTC. The daily boards reset at 00:00: sampled over the reset of December 25, 2026,
they still showed the day before 0.3 seconds after it and the new day by 0.6. Nothing is asked from
2 seconds before a reset to 5 seconds after, so every answer belongs to the day its file is named
for. The weekly and monthly boards did not reset that Friday. The week's totals fit a start on
Monday 00:00; neither reset has been seen yet.

| Boards | When |
| --- | --- |
| The 16 worldwide top 50s: players, alliances, countries and regions, over `today`, `week`, `month` and `all-time` | Every quarter hour, the first at 00:00:05, and at 23:59:00 and 23:59:50 |
| `today`'s players and alliances of each region painted since its last record | Every hour |
| The same two boards of every region painted that day | Once in the closing sweep, which starts at 23:45, or earlier when the day's regions need longer. Regions painted again are then recorded again every 30 seconds until 23:59:58 |

`watch` in the config names areas of tiles whose regions are recorded in every one of those
sweeps, painted or not.

Which regions were painted comes from the shards' stores, read-only: the journal, which names a
changed tile about a second after the archiver sees it, and the hourly activity counts. The
archiver asks a quiet tile again only after up to 6 hours, so it learns of some paint after the
reset. From December 11 to 23, 2026, 4 to 6% of a day's regions were learned of too late for that
day's closing sweep. An hourly record may still have caught them.

Requests go out from the pod's own /64, at most 4.5 a second from each address. Two addresses
serve only the worldwide boards. A 429 holds its address for at least a minute, and the board
goes to another.

## Files

```text
days/2026-12-26.jsonl.zst   what was recorded that UTC day
pictures.jsonl.zst          every player picture, once
*.torn                      bytes a crash left unfinished, set aside at the next start
lock                        held by the running recorder
```

Each file is JSON lines in zstd frames, one after the other, which any zstd reader takes as one
stream: `zstdcat days/2026-12-26.jsonl.zst | jq -c 'select(.board == "player/today")'`. Files only
grow. While the recorder is writing, the last frame may be incomplete, so a reader should keep the
lines before the error.

A line of a day's file is one of three things. Times are Unix milliseconds.

```jsonc
// A board's answer. `board` is its API path below /leaderboard/. The request left at `at` and
// was answered in full `ms` later. `rows` are Wplace's own, in rank order, with every field it
// sent, except that `picture` holds the picture's hash.
{"board":"player/today","at":1798243200012,"ms":47,"rows":[{"id":269586,"name":"…","pixelsPainted":13759,"picture":"0f3c…"}]}
// A gap: the board was due and has no answer, and why. See below.
{"board":"region/players/4212/today","at":1798243200012,"error":"HTTP 503"}
// A finished sweep: `worldwide`, `hourly` or `closing`, with the boards due and answered.
// `unread_stores` is there when a shard's store couldn't be read, so painted regions may be missing.
{"sweep":"closing","at":1798242300000,"ms":593000,"boards":34852,"answered":34852}
```

A line sits in the file of the day its `at` falls in. Every answer arrived before that day's reset,
so its rows are that day's: one that comes later could show the new day, so it is dropped and
recorded as a gap instead. Lines come in the order they were answered, not strictly by `at`. A
pictures line is `{"hash":"0f3c…","picture":"data:image/png;base64,…"}`, the hash being the first
32 hex digits of the data URL's blake3.

A gap's `at` is when the failed request left, or when the recorder stopped asking. Its `error` is
one of:

- `HTTP 503` and the like: the requests failed. The board stays due, so an answer may follow.
- `no answer in time`: its round, or the day, ended without an answer. The board was never asked, or
  its answer didn't arrive before the reset.
- `painted since its last answer`: the region was painted again after its last closing answer, too
  late to ask again. That answer still stands as of its own `at`, but isn't the day's final board.

So a region's last answer of a day is its final board, as far as the archiver knew, when no gap
follows it and the recorder ran until the reset: the day then has a `worldwide` sweep from 23:59:50.

Region `r` covers the 4×4 tiles from `x = r % 512 * 4`, `y = floor(r / 512) * 4`. An empty `rows`
is an answer: nobody, or no alliance, painted there. Missing sweeps mean the recorder wasn't
running.

Rows hold what Wplace shows publicly, which for some players includes a Discord name and ID.
Decide what to leave out before publishing any of it.

## Size

About 90 bytes a region board and 25 KB a worldwide round, compressed, plus 400 bytes a new
picture: 20 to 35 MB a day at December 2026's activity.

## Is it working?

A status line prints every 10 seconds:

```text
58.8 req/s, p50 33 ms, p99 48 ms | last complete: worldwide 2026-12-26T13:15:00Z, regions 2026-12-26T13:02:10Z, hourly 1762/3800 boards | answered 3544, throttled 0, failed 0, gaps 0, unread stores 0
```

`worldwide` should never be more than 15 minutes old, and `throttled`, `gaps` and `unread stores`
should stay at 0. The exception is `gaps` at a reset, which counts the regions painted in the day's
last half minute or so. A restart needs no care: what is due follows from the records themselves.
