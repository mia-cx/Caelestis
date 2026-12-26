# Published rankings

`wpa-rankings` publishes what `wpa-leaderboards` [records](leaderboards.md) for Wplace Museum:
leaderboards, headquarters and alliances over time. A page reads it straight from the CDN with
`apps/museum/src/lib/rankings/source.ts`.

## What is published

Only the fields named by the row types in `bins/rankings/src/boards.rs` and `alliances.rs`:

- of a player: id, name, picture, seed, alliance, flag and pixels
- of an alliance: id, name, picture, banner, seed, description as plain text, when it was made,
  pixels, members, its headquarters' place and canvas
- of a country or region: id, name, country and pixels

A field missing there stays private, so one Wplace adds later does too. Discord names, IDs and
invites, name cosmetics and picture frames are never read. A headquarters canvas is published as
recorded, pixel for pixel, unless every pixel is transparent: then nothing is painted on it. A
player's picture that Wplace gives as a link, or as anything but a PNG, is left out, and the row
keeps its seed.

## Files

Everything is under `rankings/` in the bucket:

```text
manifest.json          names everything else; the only file that changes
packs/<hash>.pack      chunks one after the other, named for their content
pictures/<hash>.png    players' and alliances' pictures, banners and headquarters canvases
```

A chunk is gzipped JSON, read by byte range. Times are Unix milliseconds, places are canvas
pixels, and a picture is its hash or `""`. An empty chunk has no bytes and means nothing was
recorded.

```jsonc
// manifest.json. A part is a pack and where its chunks begin and end: chunk n is at[n]..at[n+1].
{
  "format": 1,
  // The first moment each has something to show: when every worldwide board had been answered, and
  // the first sweep of the headquarters. Left out until then.
  "start": {"boards": 1798159653656, "alliances": 1788089271000},
  "end": 1798261200000,                              // the newest record
  "days": {"2026-12-26": {
    "world": {"pack": "…", "at": [0, 5180, …]},       // 16 chunks: player, alliance, country and
                                                     // region, each today, week, month, all-time
    "regions": {"pack": "…", "at": [324472, 329635]}  // 1 chunk: where each block is
  }},
  "months": {"2026-12": {"pack": "…", "at": [0, …]}}, // the headquarters, then 128 buckets of
                                                     // alliances, by id modulo 128
  "read": {"days/2026-12-26": 638162},               // the publisher's own: its progress, and
  "unusable": ["…"]                                  // images it left out
}
```

| Chunk | Holds |
| --- | --- |
| A worldwide board | Every answer of the day: `{"entrants": [[id, name, …]], "boards": {"player/today": [[at, …], [[entrant, pixels, entrant, pixels, …], 0, …]]}}`. 0 stands for the same rows as the answer before |
| Where the blocks are | `{"<block>": [from, to]}`. Block `b` is the 8×8 regions from column `b % 64 * 8`, row `floor(b / 64) * 8` |
| A block of regions | The same as a worldwide board, for `players/<region>` and `alliances/<region>` |
| The headquarters | `{"since": …, "headquarters": [[alliance, name, x, y, picture, seed, from, to, pixels, known]]}` for each that stood during the month, `from` when it was first recorded like this. `to` is 0 while it stands. `pixels` is what the alliance had painted at the start of the month or at `from`, the later of the two, so it changes once a month at most. Without a profile by then, it is from the first one after, recorded at `known`; else both are left out |
| A bucket of alliances | `{"<alliance>": [profiles, [[at, profile, pixels, members]]]}`, starting with the last record before the month. Profile -1 is an alliance that ended |

An entrant is `[id, name, picture, seed, alliance, allianceName, country]` for a player,
`[id, name, picture, seed]` for an alliance, `[id]` for a country and `[id, name, country]` for a
region. The seed is there only without a picture.

To find the last record at or before a moment: a worldwide board looks in that day, then in the
last day before it while the period goes on; a region looks in that day; headquarters and
alliances look in that month, or the last one before it.

## Publishing

Every 5 minutes, a minute after the clock's multiple, it reads what the records gained, then
uploads pictures, packs and last the manifest. A stop or failure anywhere leaves the last manifest
standing with all it names, and the next run carries on from there. A growing day or month is
written anew as a whole; the pack it replaces stays an hour for pages that hold the older
manifest. A page that finds a pack gone reads the manifest again.

A board can name an alliance's picture before the recorder has it, as in the closing sweep. The
board is then published with the version before it, or the seed, and the day's `lacks` in the
manifest notes the alliance and version. Once that is recorded, the day is published again, and so
is a month whose headquarters lacked it.

It has no state of its own. Delete `rankings/manifest.json` and restart it to publish everything
again, as after a change to the format.

Its pod only mounts the recorder's volume, read-only. A line it can't read is skipped with a
message that leaves out the content.

## Size

Measured on a made-up day of real rows' shapes, with 96 worldwide rounds, 23 hourly region sweeps
and a closing sweep of 35,000 boards:

| | |
| --- | --- |
| A worldwide board, whole day | 18 to 21 KB |
| A region, whole day | 13 KB for where the blocks are, then a block of 1 KB (median) to 23 KB |
| All regions, a day | 4 MB |
| Headquarters, a month | 200 KB |
| An alliance, a month | 6 to 11 KB with its bucket, from 3 days of records |
| The manifest after a year | 120 KB, 45 KB compressed |

So after the manifest, a first board takes one request, a region two, and moving through the day
none. Publishing a full day takes 2 seconds and 180 MB of memory.

Packs, manifests and listings come to about 20,000 writes a month, plus one per new picture. R2's
first million a month are free. A month adds about 0.8 GB: 0.6 GB of headquarters canvases, of
which about 560 change a day, 130 MB of boards, and players' pictures at about 400 bytes each.
