# Place search service

Research for [#1285](https://github.com/mia-cx/Caelestis/issues/1285), part of
[#1283](https://github.com/mia-cx/Caelestis/issues/1283). Researched 2026-12-11.

**Question.** Which service should power a place search box like openstreetmap.org's on a public
SvelteKit-on-Cloudflare-Workers site: a few thousand searches a day, worldwide, many languages,
with self-hosting on a two-node homelab k3s cluster as an option?

**Recommendation: Stadia Maps Autocomplete v2** (hosted Pelias), called from the browser with
domain-based auth. Free plan while it stays non-commercial and under 200,000 credits a month,
Starter at $20 a month beyond that. **Runner-up: Geoapify.** Details in [Recommendation](#recommendation).

## Assumptions behind the numbers

- 3,000 searches a day ("a few thousand"), about 90,000 a month.
- Search-as-you-type sends about 4 debounced requests per search: 12,000 requests a day, about
  360,000 a month. A submit-only box, like osm.org's, sends 1 request per search.
- Only place names matter (cities, regions, countries, landmarks), not street addresses.

## Comparison

| Service | Public-site terms | Autocomplete | Languages | Cost at 3,000 searches/day | Attribution |
| --- | --- | --- | --- | --- | --- |
| Nominatim (public) | Allowed with limits: 1 req/s for the whole app, cache results, identifying Referer or User-Agent | Forbidden | `accept-language` | $0, but shared 1 req/s and no guarantee | OSM (ODbL) |
| Photon (public demo) | "very occasional searches" only | Yes | `lang`, one language | Not for this volume | None stated |
| Photon (self-host) | Apache 2.0 | Yes | `lang`, one language | ~95 GB disk, 64 GB RAM recommended | None stated; OSM data is ODbL |
| Pelias (self-host) | Open source | Yes | No `lang` on autocomplete in the docs | ~450 GB Elasticsearch for the planet | OSM and other sources |
| Stadia Maps | Free: non-commercial only. Starter and up: commercial | Yes (v2: 1 credit) | `lang` (BCP47) | $0 free, or $20 Starter | Stadia + data sources |
| Geoapify | Free plan allows commercial use | Yes (1 credit) | ~180 ISO 639-1 codes | $0 at the cap, or $59 to $109 | Free: Geoapify link + OSM |
| MapTiler | Free: non-commercial and R&D only | Yes (default on) | ~20 ISO 639-1 codes | Up to about $250 if billed in search sessions | © MapTiler + © OSM |
| OpenCage | Production needs a paid plan | Not in the geocoding API; separate Geosearch product | `language`; Geosearch: 6 languages | €45 geocoding; Geosearch price unpublished | Follow data licenses; no wording given |

## Nominatim (osm.org's own)

- The policy applies only to nominatim.openstreetmap.org. It states "an absolute maximum of 1
  request per second" for the app, counting all users together.
- Autocomplete is "strictly forbidden and will get you banned", and "you must not implement such a
  service on the client side using the API".
- Requires a valid Referer or User-Agent, caches on your side ("Results must be cached on your
  side"), and the app must be able to switch providers without a software update.
- The service "runs on donated servers and has a very limited capacity"; access can be withdrawn.
- Multilingual: `accept-language` sets the preferred language order, defaulting to the request's
  `Accept-Language` header. The docs say nothing about autocomplete or prefix matching.
- Self-hosting: full planet needs about 900 GB SSD and 64 GB RAM ("at least 1 TB" on the install
  page, 128 GB RAM recommended). The 2020 size table lists the leanest `admin` style (places and
  boundaries only, no streets or POIs) at 215 GB during import and 20 GB after `--drop`, but the
  page gives no RAM figure for it. Country extracts shrink both.
- osm.org's own box is submit-based, so a submit-only design is the one use the public policy
  allows. It is also the least comfortable one: one shared 1 req/s, no SLA, and a ban affects
  every user.

Sources: [policy](https://operations.osmfoundation.org/policies/nominatim/),
[search API](https://nominatim.org/release-docs/latest/api/Search/),
[installation](https://nominatim.org/release-docs/latest/admin/Installation/),
[import](https://nominatim.org/release-docs/latest/admin/Import/).

## Photon (Komoot)

- Public demo at photon.komoot.io: fine for "very occasional searches", "no guarantees for
  availability", extensive use "will be throttled", no numeric limits published.
- Features: search-as-you-type, location bias (`lat`, `lon`, `location_bias_scale`), `layer`
  filter (`city`, `state`, `country`, ...), `bbox`.
- `lang` takes a single language; falls back to the `Accept-Language` header. The supported list is
  not documented. The prebuilt dumps carry names in English, German, French and the local language.
- Self-hosting: Java 21+, planet database about 95 GB (growing about 10% a year), updating needs
  about twice the space, 64 GB RAM recommended (less works with a smaller heap), SSD or NVMe.
  GraphHopper's planet dump is 63.6 GB compressed (1.x). It also publishes continent extracts,
  with no file sizes on the listing.
- Licence Apache 2.0. No attribution requirement stated; OSM's ODbL credit still applies to the data.

Sources: [README](https://github.com/komoot/photon),
[API v1](https://raw.githubusercontent.com/komoot/photon/master/docs/api-v1.md),
[demo server](https://photon.komoot.io/),
[dumps](https://download1.graphhopper.com/public/).

## Pelias

- Autocomplete endpoint built for type-ahead: focus point, boundaries, `layers`, `sources`, client
  throttling of 5 to 10 requests a second. The autocomplete doc lists no `lang` parameter.
- Self-hosting needs Elasticsearch, Libpostal, Placeholder, PIP (and Interpolation for addresses).
  A planet build is over 600M documents and about 450 GB in Elasticsearch, with PIP about 30 GB
  and Libpostal about 4 GB. The docs give no sizing for regional builds.
- Too heavy for two nodes with limited disk.

Sources: [full planet considerations](https://github.com/pelias/documentation/blob/master/full_planet_considerations.md),
[autocomplete](https://github.com/pelias/documentation/blob/master/autocomplete.md),
[requirements](https://github.com/pelias/documentation/blob/master/requirements.md).

## Hosted services

### Stadia Maps

- Free plan: 200,000 credits a month, hard stop, "development, evaluation, and non-commercial use
  (including academic use)". Starter $20 (1M credits, commercial allowed), Standard $80 (7.5M).
- Autocomplete v2 costs 1 credit per request; v1 and forward geocoding cost 20.
- `lang` takes a BCP47 tag as a localization preference. Browsers can call it with domain-based
  authentication, so no key ships in page source.
- Storage: temporary storage allowed on every plan; persistent storage (your own database) needs
  Standard or higher.
- The limits page says "Proxying and bulk downloading or caching are generally prohibited". Call
  it from the browser, not through the Worker.
- Per-second limits are not published.
- Attribution: credit Stadia Maps and the original data source. If the site already shows Stadia
  maps, the map credit (© Stadia Maps © OpenMapTiles © OpenStreetMap) covers it; otherwise link
  to the attribution page. GeoNames data (CC BY 4.0) is among the sources.

Sources: [pricing](https://stadiamaps.com/pricing/),
[limits](https://docs.stadiamaps.com/limits/),
[autocomplete](https://docs.stadiamaps.com/geocoding-search-autocomplete/autocomplete/),
[attribution](https://docs.stadiamaps.com/attribution/),
[data sources](https://stadiamaps.com/attribution/).

### Geoapify

- Free: 3,000 credits a day, 5 requests a second, commercial use allowed within limits. Paid:
  API 10 ($59, 10,000 a day), API 25 ($109, 25,000), API 50 ($179, 50,000).
- Geocoding and Address Autocomplete each cost 1 credit per request.
- Autocomplete has `lang` (about 180 ISO 639-1 codes listed; per-language quality not stated),
  `type` (`city`, `state`, `country`, `locality`), `bias=proximity:lon,lat`, `filter`.
- Keys can be restricted by HTTP referrer, origin and CORS in the dashboard.
- Daily quotas are soft: persistent overage leads to a request to upgrade, and ignoring it can get
  the account blocked.
- Attribution: OSM credit always; "Powered by Geoapify" follow link on the Free plan.
- Terms are silent on caching and on browser key exposure; the Places API summary says results can
  be stored "with no limits", which may not extend to Autocomplete.

Sources: [pricing](https://www.geoapify.com/pricing/),
[credit costs](https://www.geoapify.com/pricing-details/),
[terms](https://www.geoapify.com/terms-and-conditions/),
[autocomplete API](https://apidocs.geoapify.com/docs/geocoding/address-autocomplete/).

### MapTiler

- Free plan: "limited to non-commercial use and research & development for commercial products
  applications" (Cloud terms §1.2). Free includes 1,000 search sessions and 100,000 API requests a
  month; Flex ($30) includes 3,000 sessions and 500,000 requests; extra sessions $2.50 per 1,000.
- A search session starts when the user begins typing and ends on tab reload, after 6 hours or
  10,000 requests (MapTiler's [announcement](https://www.maptiler.com/news/2026/06/geocoding-with-predictable-pricing/),
  read through a search summary). Billed in sessions, 3,000 searches a day could cost about
  $30 + 87,000 × $2.50/1,000 ≈ $250 a month. Whether calls outside the SDK bill as 1 request each
  is not confirmed on a page I read.
- `autocomplete` and `fuzzyMatch` default on. `language` takes about 20 ISO 639-1 codes; only the
  first is used for matching.
- Results "are allowed for usage outside of the Service" (§6.4); stored databases built from search
  must carry attribution. Attribution is © MapTiler (logo on Free) and © OpenStreetMap.

Sources: [pricing](https://www.maptiler.com/cloud/pricing/),
[Cloud terms](https://www.maptiler.com/terms/cloud/),
[general terms](https://www.maptiler.com/terms/),
[geocoding API](https://docs.maptiler.com/cloud/api/geocoding/).

### OpenCage

- Geocoding API: free trial 2,500 a day and 1 request a second, "not for anything mission
  critical"; production needs a paid plan: X-Small €45 a month (10,000 a day, 15 a second), Small
  €110 (30,000 a day).
- The geocoding API "does not do fuzzy matching" (`par` will not return Paris). Type-ahead is a
  separate Geosearch product: flat fee, no free trial, price not on the pages I read, five
  languages (English default, plus German, French, Italian, Portuguese and Spanish), places only,
  no streets.
- Results may be cached or stored permanently, even after you stop being a customer.
- `language` takes an IETF tag, `native` supported. CORS defaults to `*`; per-key domain and IP
  restriction is for subscribers only.
- Attribution: no wording required on the pages I read; users must obey data licenses, "most
  specifically OpenStreetMap's ODbL".

Sources: [pricing](https://opencagedata.com/pricing),
[API](https://opencagedata.com/api.md),
[Geosearch](https://opencagedata.com/geosearch),
[credits](https://opencagedata.com/credits),
[terms](https://opencagedata.com/terms).

## OSM licensing, for every option

The OSMF geocoding guideline says individual geocoding results are insubstantial extracts, so
share-alike usually does not apply. Applications that embed a geocoder still credit OSM, even on a
non-OSM map. Results may be cached or stored, temporarily or permanently. The site already shows
OSM credit for its basemap, which covers this; harvesting a city-sized set of features does not.
Source: [OSMF geocoding guideline](https://osmfoundation.org/wiki/Licence/Community_Guidelines/Geocoding_-_Guideline).

## Self-hosting verdict

No option justifies the homelab at a few thousand searches a day.

- Pelias: about 450 GB Elasticsearch plus several services.
- Nominatim: 215 GB to import even the admin-only style, no autocomplete documented.
- Photon: the lightest, about 95 GB steady and about 190 GB during an update, 64 GB RAM
  recommended, plus a weekly dump refresh. It would also need to be exposed to Workers.

A hosted plan of $0 to $20 a month costs less than the disk and upkeep.

## Recommendation

**Stadia Maps Autocomplete v2, called directly from the browser.**

- 1 credit per request: 360,000 credits a month at 12,000 requests a day. That exceeds the free
  200,000, so budget Starter at $20 a month; it also permits commercial use.
- Built for search-as-you-type, with `layers=coarse` to keep to places, a focus point to bias to
  the map view, and `lang` for the browser language.
- Attribution is one line, and the OSM credit already exists for the basemap.
- Behind a small adapter so the provider can change (Nominatim's policy asks for the same).

Conditions to check before building:

1. The free plan is non-commercial only. If the site ever earns money, use Starter.
2. The limits page discourages server-side proxying and caching, so no Worker proxy and no cache
   layer; cache only in the browser.
3. Per-second limits and per-language result quality are not published; test a few non-Latin
   queries during the build.

**Runner-up: Geoapify.** Commercial use is allowed on the free plan and about 180 language codes
are listed, but the free 3,000 credits a day is exactly the submit-only volume with no headroom,
and autocomplete at 12,000 a day pushes to API 25 ($109), over five times Stadia's Starter. Its terms
are also silent on caching.

Ruled out: public Nominatim for autocomplete (forbidden), public Photon (occasional use only),
OpenCage (no type-ahead in the geocoding API), MapTiler (free is non-commercial and session billing
can exceed $250 a month at this volume).

## Gaps

- Stadia's FAQ on what counts as commercial returned 404; "non-commercial" is read from the
  limits page.
- OpenCage Geosearch pricing and Geoapify's underlying data sources were not found on pages I read.
- MapTiler's session definition comes from a search-result summary of its announcement, not a full
  page read.
- Prices and quotas are as shown on 2026-12-11.
