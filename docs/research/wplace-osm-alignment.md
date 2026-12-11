# How Wplace tiles align with OpenStreetMap, and how to link into Wplace

Researched 11 December 2026 for [#1286](https://github.com/mia-cx/Caelestis/issues/1286). Source checkout: `6cca0b42`.

Wplace's canvas is the standard Web Mercator slippy-map grid at zoom 11. Its tile `(x, y)` is OSM tile `11/x/y`, so every OSM and OpenFreeMap tile lines up with it without any conversion beyond arithmetic.

Evidence comes from this repo, from wplace.live's public HTML and JavaScript read with `curl` on 11 December 2026 (entry `start.CPasw-MB.js`, 93 preloaded chunks, no browser, no pixel or account endpoint), and from the policy pages named in each section. No browser was opened, so nothing here was measured on screen. Where a claim rests on reading code instead, it says so.

## 1. Tile and pixel to latitude, longitude and zoom

### The grid

Wplace's client config is `seasons: [{ tileSize: 1000, zoom: 11 }]` and `regionSize: 4` (chunk `zPvdDgP6.js`). The grid is therefore:

| Quantity | Value |
| --- | --- |
| Slippy zoom | 11 |
| Tiles per edge | 2^11 = 2048, `x` and `y` each 0..2047 |
| Pixels per tile edge | 1000 |
| World size | 2 048 000 × 2 048 000 pixels |
| Origin | North-west corner. `x` grows east, `y` grows south (OSM's `xyz` scheme) |
| Latitude range | ±85.05112877980659°, where the Mercator square ends |

The tile images are served from `https://backend.wplace.live/files/s{season}/tiles/{x}/{y}.png` (`packages/shared/src/tiles.ts:4-18`, `apps/docs/wplace/modding/Map-sources-and-layers.md`). The grid constants are `CANVAS_ZOOM`, `TILE_SIZE`, `WORLD_TILES` and `WORLD_PIXELS` in `packages/shared/src/tiles.ts:50-59`. `regionSize: 4` groups tiles 4 × 4 in Wplace's own region maths (`latLonToRegionAndPixel`); it does not change the tile grid.

### Formulas

A world pixel is `X = tileX × 1000 + x` and `Y = tileY × 1000 + y`, with `W = 2 048 000`.

```text
pixel → lng/lat           (use X + 0.5, Y + 0.5 for a pixel's centre)
  lng = X / W × 360 − 180
  lat = atan(sinh(π × (1 − 2Y / W))) × 180 / π

lng/lat → world pixel
  X = ((lng + 180) / 360 mod 1) × W            wraps: lng 180 is lng −180
  Y = (1 − ln(tan φ + sec φ) / π) / 2 × W      φ = clamp(lat, ±85.05112877980659)° in radians
  tileX = floor(X / 1000), x = floor(X) mod 1000
  tileY = floor(Y / 1000), y = floor(Y) mod 1000
```

These are the OSM slippy-map formulas ([Slippy map tilenames](https://wiki.openstreetmap.org/wiki/Slippy_map_tilenames): `lon = xtile / n × 360 − 180`, `lat = atan(sinh(π (1 − 2 ytile / n)))`) with `n = 2048` and every tile cut into 1000 pixels instead of 256.

Three sources agree on them numerically, to about 1e-13°:

- Wplace's own Mercator helper (chunk `n57sbUXp.js`: `latLonToPixelsFloor`, `pixelsToLatLon`, a class built with the season's `tileSize` of 1000 and called with the season's zoom of 11). It works in metres on a 6 378 137 m sphere, which is the same projection.
- `latLngToCanvasPixel` and `canvasPixelToLatLng` in `packages/shared/src/tiles.ts:218-233`.
- The snippet in `apps/docs/wplace/modding/Coordinates.md`.

### Against OSM tiles

Wplace tile `(x, y)` is exactly OSM tile `11/x/y` and covers the same ground. At OSM zoom `z ≥ 11` it contains `2^(z−11)` × `2^(z−11)` tiles: columns `x·2^(z−11)` to `(x+1)·2^(z−11) − 1`, and the same for rows. OSM tiles are 256 px, so one OSM pixel spans `W / (256 · 2^z)` Wplace pixels: 3.906 at z 11, 0.977 at z 13, 0.122 at z 16. This is the arithmetic `packages/social/src/osm-geometry.ts` uses (`osmSpan`, `osmZoomFor`).

Ground size: one Wplace pixel is 19.568 m × cos(latitude) on a side (circumference 40 075 016.686 m / 2 048 000). At 52.5° N that is 11.9 m.

### MapLibre zoom, the number in the URL

Wplace draws with MapLibre GL JS (the bundled `BxKcaKQX.js` has `this.tileSize = 512`, `worldSize = tileSize × scale`; it contains the string `5.21.1`, which I take to be the version). MapLibre's world is 512 × 2^zoom CSS pixels wide, so at map zoom `z` one Wplace tile is `512 × 2^(z−11)` CSS pixels:

| MapLibre zoom | Tile edge, CSS px | Wplace pixel, CSS px |
| --- | --- | --- |
| 11 | 512 | 0.512 |
| 12 | 1 024 | 1.024 |
| 13 | 2 048 | 2.048 |
| 11 + log2(1000/512) = 11.966 | 1 000 | 1 (one to one) |

The raster source's `tileSize` (550 on wide windows, 400 on narrow ones, from `9.C4gzio6f.js`) does not change this. The MapLibre style spec defines it as "the minimum visual size to display tiles for this source", default 512, and so it only picks which tile zoom MapLibre requests. Wplace pins that with `minzoom = maxzoom = 11`. Two repo notes disagree with this: `Map-sources-and-layers.md` and `Map-rendering.md` say one Wplace pixel equals one CSS pixel at "about zoom 11.86" (550) and "12.32" (400), while `apps/userscript/src/templates/navigate.ts:18` says "Measured: one tile spans 512 CSS pixels at zoom 11", which matches the table above. The 11.86 and 12.32 figures look wrong and want one live measurement before they stay in the docs.

Wplace serves no tiles below roughly zoom 10.6 (`9.C4gzio6f.js` sets the click threshold to the season zoom minus 0.4, which is 10.6, and shows a "zoom in" message below it). The `zoom` URL parameter accepts 0 to 24.

### Worked example: tile 1100 / 671 (Berlin)

| | Value |
| --- | --- |
| Tile | `1100/671`; same ground as OSM `11/1100/671` |
| North-west corner (pixel 0,0 edge) | 52.58970° N, 13.35937° E |
| South-east corner | 52.48278° N, 13.53516° E |
| Centre (world pixel 1 100 500, 671 500) | 52.53627° N, 13.44727° E |
| Pixel (0, 0) centre | 52.58965° N, 13.35946° E |
| Pixel (999, 999) centre | 52.48283° N, 13.53507° E |
| Width on the ground | 0.17578° of longitude, about 11.9 km |
| OSM tiles inside it at z 15 | columns 17600–17615, rows 10736–10751 (16 × 16) |

Checked in the other direction: 52.52° N 13.40° E falls on tile 1100/671, pixel (231, 652), and the centre latitude and longitude above map back to exactly (1 100 500, 671 500). Both match `Coordinates.md`.

Edge cases, all from `packages/shared/src/tiles.ts`: latitude is clamped to ±85.0511°, since the poles project to infinity; longitude wraps, because x = 0 and x = 2 048 000 are the same meridian, and unwrapped `lng: 180` would give tile 2048, which does not exist.

## 2. Basemaps

### What Wplace uses

An OpenFreeMap vector basemap, proxied through Wplace's own host:

- The map style is `https://maps.wplace.live/styles/liberty` (light) or `.../fiord` (dark). The JSON is OpenFreeMap's Liberty or Fiord style with the host rewritten from `tiles.openfreemap.org` to `maps.wplace.live`. Its sprite is `ofm_f384/ofm`, which is OpenFreeMap's. Source: `curl` of both hosts, and `mr(e)` in `9.C4gzio6f.js`, which picks `liberty` for theme `custom-winter` and `fiord` for anything else.
- The vector source `openmaptiles` is `https://maps.wplace.live/planet`, a TileJSON whose `name` is `OpenFreeMap`, schema OpenMapTiles, `maxzoom` 14. Wplace's copy served planet build `20250806_001001_pt`. OpenFreeMap's own served `20261122_124456_pt` the same day, so the proxy's data is old.
- Low zooms add Natural Earth shaded relief from `maps.wplace.live/natural_earth/ne2sr/{z}/{x}/{y}.png`.
- Not OSM raster tiles, and not tied to OSM's tile servers.
- Wplace creates the map with `attributionControl: false` and puts no OpenStreetMap, OpenFreeMap or OpenMapTiles credit in any of the 93 public chunks I fetched (lazily loaded chunks were not read). The TileJSON still carries the attribution string. Wplace's behaviour is not a precedent for compliance.

### What a public site may use

| Basemap | Terms | Limits | Attribution |
| --- | --- | --- | --- |
| **OpenFreeMap**, public instance, `https://tiles.openfreemap.org/styles/liberty` (Positron, Bright, Liberty, Dark, Fiord 3D exist) | Free, no key, no registration, no cookies ([README](https://github.com/hyperknot/openfreemap/blob/main/README.md), [ToS](https://openfreemap.org/tos/)) | "No limits on the number of map views or requests" (README). The ToS forbids disrupting the service and automated collection, apart from offline downloads: at most 3 000 tiles and 50 MB each, at most 4 parallel requests, a unique User-Agent. Larger needs go to info@openfreemap.org. Best effort: it "may discontinue it at any time". | Required. MapLibre adds it automatically. Elsewhere, print and video: `OpenFreeMap © OpenMapTiles Data from OpenStreetMap`. The "OpenFreeMap" part is optional (README) |
| **OSM standard raster tiles**, `https://tile.openstreetmap.org/{z}/{x}/{y}.png` ([Tile Usage Policy](https://operations.osmfoundation.org/policies/tiles/)) | Donation-funded, best effort, no SLA, may be blocked without notice | Interactive human viewing only: no bulk download, no prefetch, no offline, no tile archives, no headless panning. HTTPS only. Cache for the server's headers, at least 7 days if you cannot read them. A real `User-Agent` naming the app, never a library default. A valid `Referer` from web pages (no restrictive `Referrer-Policy`). Never send `no-cache`. | Visible, bottom-right, `© OpenStreetMap contributors`, not behind a toggle |
| **Self-hosted vector tiles** (Protomaps PMTiles, or OpenFreeMap's own planet files per its README) | [Protomaps basemap](https://docs.protomaps.com/basemaps/downloads) is an ODbL Produced Work; planet file about 120 GB, z 0–15; copy it to your own storage, hotlinking is discouraged | None except your own hosting bill | ODbL: OpenStreetMap credit required |
| **`maps.wplace.live`** | No published terms. It is Wplace's own proxy, and its rate limit is unmeasured (`Get-map-style.md`) | Unknown | Do not point a public site at it |

Attribution wording for OSM data under the ODbL ([OSMF Attribution Guideline](https://osmfoundation.org/wiki/Licence/Attribution_Guidelines), adopted 2021-06-25): the credit names "OpenStreetMap", makes clear the data is ODbL (usually by linking the name to `openstreetmap.org/copyright`), and shows in a corner of an interactive map, any corner, or beside it. It may collapse on interaction or after five seconds, provided an "(i)" button or an About menu still reaches it. Static images carry it as well, except images with under 100 features, under 10 000 m², or small thumbnails.

### Caelestis today

- The share-image GIFs paint real OSM raster tiles under the artwork (`packages/social/src/basemap.ts`). The code sends `User-Agent: CaelestisShareImages/1.0 (+https://github.com/mia-cx/Caelestis)`, caches seven days (`MAP_CACHE_MS`), reads two tiles at a time, and stamps `© OpenStreetMap contributors` into every frame (`packages/social/src/attribution.ts`). The site footer links `https://www.openstreetmap.org/copyright` (`apps/frontend/src/routes/+layout.svelte:145`).
- **One policy question.** The tile policy bans any tile fetch "other than those a user is actively viewing", and names headless fetching and pre-seeding. The renderer fetches server-side, and `scripts/social-images.md` describes a CLI that renders every template, so those fetches have no viewer. The seven-day cache and the low volume keep the load small, but a batch run over many templates is the pattern the policy lists. If the batch grows, move the GIF basemap to a source whose terms allow it: self-hosted tiles, or OpenFreeMap rendered with MapLibre native. I did not check how often the batch runs.
- For a new interactive map on the site, the closest match to Wplace's look is MapLibre GL with `https://tiles.openfreemap.org/styles/liberty`. Its built-in attribution control satisfies both OpenFreeMap and OSM.

## 3. Linking into wplace.live

### URL format

```text
https://wplace.live/?lat={lat}&lng={lng}&zoom={zoom}
```

The parser is the function `s(e)` in `DCUllvXP.js`, with its validators in `BGL3fwXZ.js` (`i`, `a` there). It reads the query string once on load:

| Parameter | Rule (from the code) | Meaning |
| --- | --- | --- |
| `lat`, `lng` | Both must be finite numbers, `lat` in −90..90, `lng` in −180..180. If either fails, both are ignored | Camera centre |
| `zoom` | Finite, 0..24. Applied even when `lat` and `lng` are missing | MapLibre zoom (section 1). If absent, 14.5 |
| `select` | Not `0` or `false` | With `lat` and `lng`, opens the "pixel selected" panel at that point instead of the main menu |
| `season` | Integer, 0 up to the last known season | Season to show |
| `opaque` | Defaults on; `0` or `false` turns it off | Drawing option, purpose not confirmed |
| `area` | `south,west,north,east`, four numbers | Draws a highlight rectangle over that box (`ticket-area-highlight` layer) |

Behaviour worth knowing:

- A URL position beats the position Wplace saves in `localStorage.location`, and beats geolocation. Without `lat` and `lng`, a saved or geolocated position is used, and `zoom` then overrides only its zoom.
- Wplace does not rewrite the URL while the map moves. The Share control writes this same format with zoom 15 (`xt(url, { pos, zoom: e.zoom ?? 15 })`), and Caelestis's artwork page builds it at zoom 13 (`apps/frontend/src/routes/artwork/[id]/+page.svelte:35`).
- `apps/docs/wplace/modding/URL-parameters.md` confirmed on 26 November 2026 that `?lat=52.52&lng=13.40&zoom=14` opens there. I confirmed the rules above from the parser, not from a live page.

### Worked example: tile 1100/671

To open the tile centred and about one tile tall on a laptop screen, use the tile centre and zoom 12. At zoom 12 the tile is 1 024 CSS px wide, so a 1 000 px or taller window shows roughly one tile. Zoom 11.64 fits an 800 px viewport exactly (`11 + log2(800 / 512)`).

```text
https://wplace.live/?lat=52.53627&lng=13.44727&zoom=12
```

To land on one pixel and open its panel, use the pixel's centre. For pixel (500, 500) of that tile:

```text
https://wplace.live/?lat=52.5362196&lng=13.4473535&zoom=16&select=1
```

The `select=1` form is read from the parser and the initial-state code, and has not been run against the live page. `apps/docs/wplace/modding/URL-parameters.md` calls it a best guess.

The same ground in OSM: tile image `https://tile.openstreetmap.org/11/1100/671.png` (subject to the usage policy above).

### In code

Use `canvasPixelToLatLng({ x: tileX * 1000 + 500, y: tileY * 1000 + 500 })` from `@caelestis/shared`, format with 5 decimals (about 1 m), and pick the zoom from the extent as `navigate.ts` does (`MIN_ZOOM` 11).

## Open questions

1. Re-measure the zoom at which one Wplace pixel equals one CSS pixel on the live client. The arithmetic gives 11.966, and the docs say 11.86 and 12.32.
2. Check how often the social-image batch runs against `tile.openstreetmap.org`, and decide whether it counts as pre-seeding under the policy.
3. Confirm `select=1` and `opaque` on a live page (needs a browser, which this research excluded).
