# Self-hosted place index

Research for [#1302](https://github.com/mia-cx/Caelestis/issues/1302), a follow-up to
[#1285](https://github.com/mia-cx/Caelestis/issues/1285). Researched 2026-12-11.

**Question.** Visitors type a place (country, city, town, neighbourhood or landmark, in any
language) and jump there, with results while typing. Which dataset and serving design give that for
free at a few thousand searches a day, worldwide, with no third-party rate limits, on Cloudflare?

**Recommendation.** Build the index from **GeoNames + QRank** (CC BY 4.0 and CC0), and serve it as
a **static prefix trie on R2** that the browser fetches directly, one small file per debounced
keystroke. No Worker and no database sit in the request path. Measured prototype: 598k places,
2.8M name entries, 82 MB gzipped, under 10 KB per keystroke on average. Add a Wikidata layer for
landmarks, because GeoNames misses famous ones (the Eiffel Tower is absent). Details in
[Recommendation](#recommendation).

## Assumptions

Same workload as #1285: 3,000 searches a day, about 4 debounced requests per search, so 12,000
requests a day and about 360,000 a month. The browser can also keep fetched files in memory, so
real traffic is lower.

Everything marked **measured** below comes from a prototype I ran on 2026-12-11 against the live
GeoNames dumps, QRank 2026-12-06 and a SQLite build of the same data. The scripts are not
committed; the [build outline](#build-outline) describes what they do. Latency from a real
Cloudflare edge was **not measured**; there is no account access in this environment.

## 1. Source data

| Dataset | Licence | Worldwide places | Multilingual names | Usable importance signal | Verdict |
| --- | --- | --- | --- | --- | --- |
| GeoNames | CC BY 4.0 | 13.5M features, 5.2M populated places | 19.3M alternate names, language-tagged | `population` (490k of 5.2M places have one) | **Base layer** |
| QRank | CC0 | 34.4M Wikidata items | none | Wikimedia page views, 52 weeks | **Ranking signal** |
| Wikidata | CC0 (structured data) | 12.6M items with coordinates | labels in hundreds of languages | `sitelinks` count, QRank | **Landmark layer** |
| Overture divisions | ODbL | 5.8M features | `names.common` per language | `population` (optional) | Avoid: share-alike |
| OSM `place=*` nodes | ODbL | over 7.5M nodes in the top 15 values | `name:xx` tags | none | Avoid: share-alike |
| Who's On First | unverified | unknown | unknown | unknown | Not evaluated |

Sources: [GeoNames readme](https://download.geonames.org/export/dump/readme.txt),
[GeoNames about](https://www.geonames.org/about.html),
[QRank](https://qrank.toolforge.org//) and its
[datapackage](https://qrank.toolforge.org/download/datapackage.json),
[Wikidata licensing](https://www.wikidata.org/wiki/Wikidata:Licensing),
[Overture divisions](https://docs.overturemaps.org/guides/divisions/) and
[schema](https://docs.overturemaps.org/schema/reference/divisions/division/),
[Overture attribution](https://docs.overturemaps.org/attribution/),
[taginfo `place`](https://taginfo.openstreetmap.org/api/4/key/values?key=place&filter=nodes&sortname=count_nodes&sortorder=desc&rp=15&page=1).
Who's On First: its licensing and distribution pages returned 403, 404 or a DNS failure from this
environment, so its licences and sizes are unverified and it is out of the comparison.

### What GeoNames gives us (measured)

The dumps are one file per country plus `allCountries.zip` (403 MB), `cities500.zip` (13 MB, now
237,779 rows, not the readme's "ca 185.000") and `alternateNamesV2.zip` (196 MB), regenerated daily.
The readme documents the columns, including `population`, the feature class and code, and the
alternate-name flags `isPreferredName`, `isShortName`, `isColloquial` and `isHistoric`.

- **Populated places.** 490,539 `P` features have a population above 0; 198,908 exceed 500 and
  34,229 exceed 15,000. The rest of the 5.2M `P` rows are unranked hamlets and farms.
- **Languages.** For the 495k places that have a population, or are countries or first-level
  divisions, there are 1.52M language-tagged alternate names (22.5 MB of text, historic and
  colloquial excluded) in 551 languages. 38% of those places have at least one alternate name; the
  rest carry only their local name. Top languages: Russian, English, Ukrainian, Spanish, Chinese,
  French, Persian, Serbian, Arabic, German.
- **Neighbourhoods.** 171,553 `PPLX` ("section of populated place") features exist, but only 14,084
  have a population. Neighbourhood coverage is patchy compared with OSM's 466k
  `place=neighbourhood`, 155k `quarter` and 143k `suburb` nodes, which are ODbL.
- **Landmarks.** GeoNames has airports (23,582), national parks (90,237), castles (5,695) and
  more, but no importance signal and many namesakes ("Mount Everest" appears in Australia, Nepal,
  South Africa and the Philippines). Only 1.1M of the 13.5M features carry a Wikidata id (the
  `wkdt` pseudo-language in the alternate names), which is the join key to QRank.

### The landmark gap

Famous landmarks need Wikidata. In the QRank-joined set, searching `eiffel` returns only Eiffelton
(NZ); GeoNames' "Tour Eiffel" record (6254976) has no Wikidata id, so it never gets a rank. `taj`
likewise does not find the Taj Mahal. A Wikidata layer fixes this and is CC0:

- A SPARQL count on [QLever's public Wikidata endpoint](https://qlever.dev/api/wikidata), run
  2026-12-11: 12,560,923 items have coordinates; 1,072,859 of those have at least 5 sitelinks;
  193,106 have at least 20.
- The full dump is too big to process casually: `latest-all.json.bz2` is 104.3 GB
  ([dump index](https://dumps.wikimedia.org/wikidatawiki/entities/), weekly per
  [Wikidata:Database download](https://www.wikidata.org/wiki/Wikidata:Database_download)). Use a
  QLever export (build-time, one query, TSV) filtered by sitelinks and coordinates instead.

I did not build or measure this layer; the 193k figure bounds its size (it includes settlements
that GeoNames already covers, so dedupe by Wikidata id).

### What each licence obliges us to do

- **GeoNames, CC BY 4.0.** Commercial use is allowed. We must give credit with a link to GeoNames
  and to the licence, and say that we changed the data (we do: filtered, normalised, re-ranked).
  The data is "as is". Sources:
  [GeoNames export](https://www.geonames.org/export/),
  [CC BY 4.0 deed](https://creativecommons.org/licenses/by/4.0/). A line in the app's about or
  credits panel is enough: "Place names from GeoNames (CC BY 4.0), modified." GeoNames' own
  upstream sources (NGA/GNIS, Ordnance Survey OpenData, GeoBase) are listed on its about page; we
  rely on GeoNames' stated licence.
- **QRank and Wikidata, CC0.** No obligation. Credit is courteous, not required.
- **OSM-derived data (Overture divisions, OSM nodes), ODbL.** A search index built from
  OSM is a Derivative Database when it is made from a modified OSM extract: the
  [OSMF geocoding guideline](https://osmfoundation.org/wiki/Licence/Community_Guidelines/Geocoding_-_Guideline)
  says a geocoder on a modified database "will trigger share-alike obligations on the Derivative
  Database". Our index is exactly that, and a static index fetched by browsers is also *conveyed*
  to the public, which triggers the [ODbL §4.2 notices](https://opendatacommons.org/licenses/odbl/1-0/)
  on top. So using OSM-derived names means publishing the index under ODbL with OSM credit and an
  offer of the build recipe. That is possible but is a real obligation, so this note avoids it.
  This is research, not legal advice.

The Wplace Pelias endpoint documented in `apps/docs/wplace/api/map/Search-places.md` is not ours to
use; its rate limit is unmeasured and it is not an agreed service.

## 2. Serving prefix search

I compared three designs on the same place set (597,864 places: 567,157 populated places, 4,111
countries and first-level divisions, 26,596 landmarks with QRank of at least 1,000).

### A. Static sharded prefix trie on R2 (recommended)

**Format (measured prototype).** Normalise every name (NFKD, casefold, strip diacritics, drop
punctuation). Each place yields one entry per distinct name, plus one per token-start of
multi-word names (so "york" finds "New York"): 4.75 entries per place, 2,841,880 in total. Entries
are sorted by effective score. A trie splits any prefix with more than a leaf cap of entries into
children by the next character. Each split node also stores a **top-30 summary** file. A tiny
manifest lists the split prefixes (903 prefixes, 1.8 KB gzipped). To answer a query the browser
walks its characters through the manifest to the deepest existing node, fetches exactly **one**
file, filters by prefix, dedupes and re-ranks.

| Leaf cap | Files | Raw | Gzip (level 6) | Per-keystroke fetch, mean / p50 / p95 | Largest fetch |
| --- | --- | --- | --- | --- | --- |
| 1,500 entries | 27,207 | 250 MB | 82.1 MB | 9.6 / 4.8 / 33.3 KB | 49.5 KB |
| 4,000 entries | 12,958 | 249 MB | 77.3 MB | 28.7 / 21.6 / 79.7 KB | 110.9 KB |
| 1,500, top-40 languages only | 21,590 | 210 MB | 69.5 MB | 10.6 / 4.4 / 35.5 KB | 46.0 KB |

Per-keystroke figures simulate 3,000 searches drawn by place popularity, typing the first 2 to 8
characters of the primary name. A search where every keystroke misses every cache averages about
60 KB (p95 about 195 KB). The 4,000-entry and top-40 rows ran with an earlier, importance-only
entry ordering; sizes differ by about 1% from the final ordering. Brotli would be smaller; the
Python environment had no brotli, so I did not measure it. Limiting to 40 languages saves only 15%,
so index every language.

**Why it fits.**

- **Cost.** R2 free tier per month: 10 GB storage, 1M Class A, 10M Class B, free egress
  ([R2 pricing](https://developers.cloudflare.com/r2/pricing/)). We store about 82 MB, issue
  about 27,000 PUTs per rebuild, and serve about 360,000 GETs a month even with no browser or edge
  caching: **$0**.
- **No third-party limits.** The R2 limits page lists no per-object read cap; only same-key
  writes (1 per second) and the `r2.dev` endpoint are limited, and `r2.dev` is "not for
  production" ([R2 limits](https://developers.cloudflare.com/r2/platform/limits/),
  [public buckets](https://developers.cloudflare.com/r2/buckets/public-buckets/)). Use a custom
  domain.
- **Edge caching.** A custom domain gets Cloudflare Cache; Cloudflare caches by file extension and
  JSON is not in the default list, but `.bin` and `.gz` are
  ([default cache behaviour](https://developers.cloudflare.com/cache/concepts/default-cache-behavior/)).
  Name shards `*.bin`, or add a Cache Rule. Version the path (`places/2026-12/…`) and send
  `Cache-Control: public, max-age=31536000, immutable`.
- **CORS.** The bucket's CORS policy applies to custom domains
  ([R2 CORS](https://developers.cloudflare.com/r2/buckets/cors/)); allow `GET` from the app's
  origin.
- **Not documented, so unverified:** whether edge-cache hits on a custom domain avoid Class B
  operations, and whether R2 serves objects with a stored `Content-Encoding: gzip` unchanged. The
  cost above assumes the worst case for the first; test the second with one object.
- **Latency (estimated, not measured).** One cached 5 to 30 KB file per keystroke from the edge;
  expect tens of milliseconds on a decent connection. Measure with a real bucket before
  committing to UI numbers.

**Limits to design around.** No typo tolerance (prefix only), no filters beyond what is baked in,
and multi-word queries match only by name prefix or token-start ("york new" finds nothing).
Qualifiers like "springfield il" return nothing, because admin names are not indexed; add the first
admin-level name as a secondary key if that matters.

### B. Static assets in the app's own Worker

The same files can ship as Worker static assets, which cost nothing:
"Requests to static assets are free and unlimited"
([Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/),
[billing and limitations](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)).
Limits: 20,000 files per Worker version on Free, 100,000 on Paid, 25 MiB each
([Workers limits](https://developers.cloudflare.com/workers/platform/limits/#static-assets)).
The 1,500-entry build (27,207 files) exceeds the Free limit; the 4,000-entry build (12,958 files)
fits it. This works, but ties an 80 MB index to every app deploy. R2 keeps the index separate and
the timelapse data is already there.

### C. D1 with FTS5 behind a Worker

**Measured.** A SQLite FTS5 build over the same places (`unicode61 remove_diacritics 2`, prefix
indexes on 2 and 3 characters, `rowid` ordered by importance so `ORDER BY rowid LIMIT 8` stops
early) is **79.2 MB**: 37.4 MB place table, 35.6 MB FTS data, 6.0 MB doc sizes. Native SQLite
answered 17 test prefixes in 0.01 to 3.7 ms (the 1-character query is the slowest; two-word
phrase prefixes like "new y" and "san j" took 0.7 to 1.0 ms).

**Platform facts.**

- D1 supports FTS5 including `fts5vocab`, and also JSON and math functions
  ([SQL statements](https://developers.cloudflare.com/d1/sql-api/sql-statements/)).
- Limits: 10 GB per database on Paid, 500 MB on Free; 50 queries per invocation on Free; 100 KB
  statements; 30 s query time ([D1 limits](https://developers.cloudflare.com/d1/platform/limits/)).
  The database fits the Free cap.
- Free plan: 5M rows read and 100,000 rows written per day; Paid includes 25 billion rows read a
  month ([D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/)).
- Import is awkward: no raw `.sqlite3` import, the dump must be SQL under 5 GiB, with no
  `BEGIN`/`COMMIT`, and statements under 100 KB; export of databases with virtual tables is
  unsupported ([import and export](https://developers.cloudflare.com/d1/best-practices/import-export-data/)).
- Reads go to the primary unless the Sessions API with read replication is used; replicas are
  regional and the docs give no latency figure
  ([read replication](https://developers.cloudflare.com/d1/best-practices/read-replication/)).

**The unknown that decides it.** `rows_read` is "the number of rows read (scanned) by this query"
([D1 return object](https://developers.cloudflare.com/d1/worker-api/return-object/)), and neither
the pricing page nor any Cloudflare page I found says how an FTS5 `MATCH` is counted (shadow-table
reads). At 12,000 queries a day the Free cap of 5M rows read allows about 400 rows per query. A
one-letter prefix over this index may scan far more than that. This needs a test on a real remote
D1 and a `meta.rows_read` reading; I could not run one.

**Quality problem (measured, applies to any design).** Ranking only by place importance lets a
country's hundreds of aliases flood short prefixes: `be*` returned Mexico, Italy and Belarus before
Berlin. The trie prototype fixes it with a match-quality penalty ([ranking](#3-ranking-and-rebuilds));
in FTS5 it needs a second pass or a custom `bm25` weighting.

### Comparison

| | A. R2 trie | B. Worker assets | C. D1 FTS5 |
| --- | --- | --- | --- |
| Cost at 12k requests/day | $0 | $0 | $0 if `rows_read` fits; unverified |
| Request path | browser to edge | browser to edge | browser to Worker to D1 |
| Third-party limits | none | none | none, but D1 daily row caps |
| Index size | 82 MB (measured) | 77 MB, under 13k files | 79 MB (measured) |
| Typo tolerance | no | no | no (FTS5 has none either) |
| Rebuild | upload new versioned prefix | redeploy app | SQL import, schema swap |
| Ranking control | full, per entry | full | rowid order, bm25 tweaks |
| Main risk | unverified edge latency | 20k-file limit on Free | unknown FTS `rows_read` |

The homelab k3s cluster is not needed: the entire index is 82 MB, and #1285 already ruled out
the 95 to 450 GB geocoders.

## 3. Ranking and rebuilds

### Ranking (measured)

Per place: `score = log10(population + 1) + log10(QRank + 1) + class bonus`, with bonuses of
+3 independent country, +2 other country-level entity and national capital, +1.5 first-level
division, +1 first-order seat or territory. Population and QRank complement each other: their log-log
correlation is 0.58 over the 127,007 places that have both, and 77,191 populated places have a
QRank but no population. Landmarks enter only with QRank of at least 1,000 (GeoNames) or at least
20 sitelinks (Wikidata layer, unbuilt).

Per entry: `effective = score - penalty`, penalty 0 for the primary name, 4 for another
name, 6 for a token-start match. Entries sort by effective score descending, so a leaf's first
entries are the answer.

Sample results from the prototype, top 3 or 4 of 6 shown:

| Typed | Results |
| --- | --- |
| `ber` | Berlin, Bermuda, Republic of Belarus (matched "Berarut"), Berat |
| `par` | Paris, Paraná, United Kingdom (matched "Paratāne"), Pará |
| `san j` | San José (CR), San Juan Province, San Juan (DO), San Juan/Laventille |
| `new y` | New York (state), New York City, New York metro area, New Yekepa |
| `cologne` | Köln (matched "Cologne"), Cologne (US), Cologne (IT), Cologne (US) |
| `мос` | Moscow (Москва), Moskva, Moscow Oblast, Mosul |
| `東京` | Tokyo, Tokyo Prefecture, Tokyo International Airport, Tokyo Tower |
| `mount ev` | Mount Evelyn, Mount Everest, Mount Evans, Mount Everett |
| `istanb` | Istanbul, İstanbul (province), Istanbul Airport |

Known weaknesses, all visible in the sample:

- Aliases still leak into short prefixes (`par` lists the UK via "Paratāne"). Raise the alias
  penalty, or index fewer aliases per country.
- `taj` and `eiffel` miss their landmarks (the landmark gap above); `springfield il` returns nothing.
  `statue of` surfaces an obscure Armenian monument first, for want of a ranked Statue of Liberty.
- Homonyms are common: 45,456 of 421,498 distinct populated-place names are shared by two or more
  places, and "San José" names 287. Show the first admin name and country with each result.
- The top-30 summary lets the client re-rank by distance to the map centre, which settles
  homonyms cheaply on a map app; I did not prototype this.

### Display

Country names come free from the browser (`Intl.DisplayNames`, localised). Admin names come from
`admin1CodesASCII.txt` (148 KB, not localised). Each entry carries the matched alias when it
differs from the primary name, so a French user typing "cologne" sees "Köln (Cologne)".

### Rebuild

- **Inputs and cadence.** GeoNames regenerates its dumps daily, with daily delta files
  (`modifications-*.txt`, `alternateNamesModifications-*.txt`). QRank updates "periodically"
  (latest file 2026-12-06, 126 MB gz). Wikidata dumps are weekly. A **monthly full rebuild** is
  enough; deltas would save nothing, since the whole build runs in about a minute.
- **Cost of a build (measured).** Python prototype: about 65 s wall clock, 4.7 GB peak memory, 4 GB
  of unpacked inputs, 250 MB of output. GitHub's standard Linux runner has 14 GB SSD, 16 GB RAM on
  public repositories and 8 GB on private ones
  ([runner specs](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)),
  so either fits; a streaming Node or Rust build would use less.
- **Publish.** Upload to a new versioned prefix (`places/2026-12/`) and flip a `latest.json`
  pointer (under 1 KB, short cache TTL) last. Old prefixes can be deleted later, since deletes are
  free. Browsers never see a half-uploaded index.

## Recommendation

Build **A: a static prefix trie on R2**, from **GeoNames + QRank**, with a **Wikidata landmark
layer** added in a second step. It has no per-request cost, no database and no rate limit; it is
cached at the edge and rebuilt monthly by a script. Choose the 1,500-entry leaf cap (27k files,
about 10 KB mean per keystroke); switch to 4,000 only if the file count becomes a problem. Pick D1 only if
the product later needs typo tolerance or filtering, and only after a remote test of FTS5
`rows_read`.

Open items before shipping: measure real edge latency from a bucket; confirm cached R2 reads and
`Content-Encoding` behaviour; prototype the Wikidata landmark layer and the client-side distance
re-rank; decide whether country aliases stay indexed.

## Build outline

1. **Build script** (`tools/place-index`, one file, about 200 lines of TypeScript or Python):
   download `allCountries.zip`, `alternateNamesV2.zip`, `admin1CodesASCII.txt` and `qrank.csv.gz`;
   join QRank through the `wkdt` rows; keep populated places (not historic or abandoned),
   countries, first-level divisions and landmarks with QRank of at least 1,000; build normalised
   names with token-start entries; apply the score and penalties; write the trie, the summaries
   and `manifest.json`.
2. **Wikidata layer**: one QLever SPARQL export (coordinates, at least 20 sitelinks, labels);
   dedupe against GeoNames by Wikidata id; feed the same builder.
3. **Upload**: `wrangler r2 object put` or the S3 API into `places/<yyyy-mm>/`, then `latest.json`.
   Roughly 27k PUTs, well under 1M free Class A operations a month.
4. **Serve**: R2 custom domain, CORS for the app's origin, Cache Rule (or `.bin` names) with
   immutable `Cache-Control`.
5. **Client module** (in the app): normalise the query exactly as the builder does; debounce about
   150 ms; fetch `manifest.json` once; walk the manifest to the node; abort stale requests; keep
   fetched shards in a `Map`; filter, dedupe, optionally re-rank by distance; render with
   `Intl.DisplayNames`.
6. **Attribution**: "Place names from GeoNames (CC BY 4.0), modified" with links to GeoNames and
   the licence.
7. **Monthly job**: scheduled GitHub Action runs 1 to 3 and opens an issue if the file count or
   size moves by more than 20%.

Cost summary: 7 steps, one build script, one bucket, no Worker route, $0 a month at the assumed
traffic.
