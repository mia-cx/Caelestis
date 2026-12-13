# Place search

The timelapse's place search reads a static prefix index of GeoNames places, ranked by Wikidata
popularity (QRank), straight from the bucket: no Worker or database sits between the browser and
the files. The choice and its alternatives are in
[the research](https://github.com/mia-cx/Caelestis/blob/research/self-hosted-place-index/docs/research/self-hosted-place-index.md)
(issue #1302).

- `scripts/build-places.ts` builds the index.
- `src/lib/places/search.ts` searches it in the browser.
- `src/lib/places/normalize.ts` is the one normaliser both use, so a query's key and a name's
  key always agree.

## Rebuilding

GeoNames regenerates its dumps daily and QRank updates every few weeks; rebuild monthly, or
when a place is missing. From `apps/timelapse`:

```sh
pnpm places --sources ~/.cache/wplace-places/sources --out ~/.cache/wplace-places/index
```

It downloads what `--sources` lacks (about 750 MB: `allCountries.zip`, `alternateNamesV2.zip`,
`admin1CodesASCII.txt`, `qrank.csv.gz`), so delete the folder first to take new data. It
needs `unzip` on the path, a few GB of memory, and a few minutes. `--out` must be empty or
missing.

Upload the output to the bucket under `places/`: the packs first, then `index.json` and
`NOTICE.txt`. Pack names are their content's hash, so a rebuild's packs never overwrite the
packs the live `index.json` names; delete the old packs once the new `index.json` is up. Packs
can be cached for good; `index.json` only briefly.

The licence (CC BY 4.0) requires the credit in `index.json`'s `attribution` wherever results
are shown.

## What it keeps

From GeoNames `allCountries`: countries and territories (`PCLI`, `PCLD`, `PCLF`, `PCLS`, `PCL`,
`TERR`), first-level divisions (`ADM1`), and populated places (`P`) that have a population or a
QRank, without historical, abandoned or destroyed ones. Each place is searchable by its name,
its ASCII name, its `alternateNamesV2` names in every language and its abbreviations (not
historic or colloquial ones), and by each of those from a later word on ("york" finds New
York). A place's preferred English name becomes its name, since GeoNames gives countries their
official names ("Principality of Andorra"), unless it only drops diacritics ("Lodz" for Łódź).
Landmarks are left out for now.

A place scores `log10(population + 1) + log10(QRank + 1)`, plus 3 for an independent country,
2 for another country or a capital, 1.5 for a first-level division and 1 for a division's seat
or a territory. An entry scores its place's score, less:

- 4 for an alternate name in one of about 60 widely used languages, 7 in any other language or
  for an abbreviation, and 1 more for each word past the first. Without this, a country's
  hundreds of names crowd short queries: "den" found Iran's "Den Islamiske Republik Iran"
  before Denver.
- 6 for a match from a later word.

Entries are sorted by score; the index stores no scores, only the order.

`kind` is `country`, `region` (first-level division), `neighbourhood` (`PPLX`), `city` (a
capital or 100,000 people), `town` (5,000) or `village`.

## Layout

The index is `index.json`, a few packs of at most 32 MB in `packs/`, and `NOTICE.txt`. Every
other read is an HTTP Range request for one block of a pack: deflate-raw compressed JSON.

Names are keyed by `normalize`, and the keys form a trie by character. A node with more than
600 entries is **split**: its block lists its 20 best places (each place's best entry) and its
**buckets**, and `index.json` names every split node's block. A split node's children that
aren't split themselves are packed in character order into buckets of at most 600 entries,
each a block of its entries grouped by child, best first within each.

A query walks `index.json` to the deepest split node its key starts with. If the key is that
node, its 20 best answer it. Otherwise the bucket holding the key's next character does: the
first entries starting with the key, one per place. A query reads at most two blocks, and a
keystroke typed on from the last at most one: the split node was read for the previous
keystroke, and once a bucket is read it answers every longer query under it.

The 600-entry cap trades bucket size against `index.json`: buckets stay under about 20 KB, and
`index.json` is about 40 KB (17 KB gzipped). Halving the cap halves the buckets and doubles
`index.json`.

Blocks are written after their children, so every prefix's blocks form one run of the packs,
and packs are cut between blocks. The types are in `src/lib/places/format.ts`.
