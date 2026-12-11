# Wplace Daily Archives viewer: feature inventory

Researched December 11, 2026 for [#1284](https://github.com/mia-cx/Caelestis/issues/1284), part of [#1283](https://github.com/mia-cx/Caelestis/issues/1283).

Sources:

- Live site: <https://wplace.eralyon.net> (inspected 2026-12-11).
- Frontend and server: [Hugi-R/wplace-daily-archives](https://github.com/Hugi-R/wplace-daily-archives) at `59e9d8cff471847be5e5a0c8c663dfab70e536c1` (2026-11-21), including `docs/superpowers/specs`.
- GIF and PNG encoder the export calls: [Hugi-R/wplace-image](https://github.com/Hugi-R/wplace-image) at `3bcdd0759b306be7ea000dfd38aa8978e5a60943`, the rev pinned in `frontend/Cargo.toml`.

**The live page runs the repo's code.** The served page script matches `frontend/index.html` line for line, apart from the server-injected translations, the version list and Cloudflare's injected snippet. The live `/assets/map-styles.js` is byte-identical to `frontend/assets/map-styles.js`. Code-derived behavior is therefore also live behavior unless a line says otherwise.

Evidence tags:

- **[O]** observed live on 2026-12-11, in headless Chromium driven over CDP or with `curl`.
- **[C]** read from code, not exercised.
- **[U]** unverified.

File paths are in the upstream repo, in `frontend/index.html` unless stated.

## Summary

The viewer is one full-screen MapLibre map of every stored daily snapshot of the Wplace canvas, with these parts:

- A top bar holds a version slider and a language menu.
- A left toolbar holds zoom buttons, an art-opacity toggle and a settings panel.
- A coordinate form and a dismissible info box sit at the top left.
- A right-click menu offers three tools.
- A docked export panel produces a static PNG or an animated GIF in the browser.
- Everything is shared through the URL query string.
- There are no accounts, search, pixel inspection or sharing buttons.

Data facts:

- **Coverage [O].** 454 snapshots, from 2025-08-09T22 to 2026-12-10T02 UTC. The latest is the default.
- **Cadence [O].** About one snapshot per day. The gap between neighbours is usually 24 h (247 of 453 gaps), with 4 to 294 h gaps where archiving lagged.
- **Version values [C].** A version is "hours since 2025-01-01T00:00Z" (`DateHours`). The label shows it as `YYYY-MM-DDTHH` in UTC.
- **Zoom levels [C].** Tiles are stored at z 0 to 9 and 11. z 10 is not stored, and every stored tile is 1000×1000 px. Each lower zoom halves the resolution and picks pixels by majority (info box text `encart_p3`).
- **Storage [C].** One SQLite file per week (`weeks/w<week>_*.db`), where `week = floor(version / 168)`. Tiles are blobs of per-tile history, decoded in the browser by WASM.

## 1. Page chrome and layout

| Element | Behavior | Source |
| --- | --- | --- |
| Top bar `#version-select` | Fixed full-width bar: "Version:" label, slider, date label, language switcher | [C] `index.html:453` |
| Left toolbar `#map-toolbar` | Bottom-left: zoom in/out, art-opacity toggle, settings (gear) | [C] `:527` |
| Info box `#encart` | Top-left, four paragraphs (what it is, "Export timelapse (GIF) and image (PNG) of your art. Right-click the map for more tools", resolution note, feedback links to the GitHub repo and `u/EralyonDotnet` on Reddit) | [O] visible on load, [C] `:461` |
| Coordinate form `#coord-input` | Top-left under the info box: Zoom, Lat, Lng inputs and a Go button | [C] `:470` |
| Export button `#export-btn` | Top-left under the form, title "Export the current map area" | [C] `:481` |
| Debug stats | Hidden panel showing P10/P50/P90 of tile download and decode times, shown only with `?debug=1` | [O] `display:block` with `?debug=1`, [C] `:484, :610` |

- The info box close button hides it for the current page view only. Nothing is stored, so it returns on reload [C].
- With the export panel open, all other chrome (info box, form, zoom buttons, opacity toggle, top bar) is hidden. It comes back on close [C] (`body.export-open`, `:425`).
- Small screens [C]:
  - At 600 px wide or less the coordinate form is hidden.
  - At 500 px wide or less the "Version:" label is hidden.
  - In portrait orientation the export panel becomes a top sheet of up to 65% of the viewport height, with the four bounds inputs in one row.
- Focus rings are visible for keyboard users. The version label's loading shimmer stops under `prefers-reduced-motion` [C].
- The page has no dark theme and no `prefers-color-scheme` handling [C].

## 2. Navigation

- **Map engine [C].** MapLibre GL 5.24.0, loaded from unpkg with SRI hashes. It runs with MapLibre's default interactions, which this audit did not enumerate: drag-pan, wheel and pinch zoom, double-click zoom, right-drag rotate and pitch, keyboard arrows. Rotate and pitch are not disabled in code, so they exist [U: not exercised in a browser].
- **Initial view [O].**
  - Without params it opens at lat 0, lng 0, zoom 2 and the latest version.
  - The URL is rewritten to `/en/?lat=0.000000&lng=0.000000&zoom=2.00&version=16994`.
- **Zoom range.** MapLibre's default minimum is 0. A `zoom=99` URL is clamped to 22.00 [O].
  - The Wplace source stops at z 11 (`maxzoom: 11`), so higher zoom overscales z 11 tiles. Overscaling uses `raster-resampling: nearest`, which keeps pixels sharp [C].
- **Zoom buttons [C] (`:1233`).** The + and − buttons read the Zoom input's displayed value (two decimals), add or subtract 1 and call `zoomTo`. They do not read the map directly.
- **Go-to form [C] (`:1224`).**
  - It submits Zoom, Lat and Lng through `flyTo`, so there is an animated flight. All three fields are required.
  - The fields live-update from the map: zoom on `zoom`, lat and lng on `moveend` (6 decimals; zoom 2 decimals).
- **No other navigation [C].** There is no search or geocoder, no place list, and no hover coordinate readout.
- **Link out to wplace.live [C].** The right-click menu has "Go wplace.live" (see section 5).

## 3. Version slider (the "Version" control)

The control is a range slider, not a toggle [C] (`:455`).

- It has one step per snapshot. Its `min` is 0 and its `max` is 453 [O]. It defaults to the latest snapshot.
- The date label to its right shows the UTC `YYYY-MM-DDTHH` of the selected snapshot. It is 13ch wide and shimmers while tiles load [C].
- The slider fires on `input`, so the map changes while dragging [C].
- A `<datalist>` supplies native tick marks labelled with each date [C].
- On change, the map switches version using the chosen layer-swap strategy (section 4). The URL's `version` is updated afterwards [C].
- The version list is injected per page load by the server from the DB `versions` tables [C] (`tileserver/src/main.rs:529`). New snapshots appear only after the server restarts.
- The page never offers a way to jump to a date, to step by day, or to play the timeline.

## 4. Art opacity toggle and settings panel

### Art opacity toggle (`#toggle-transparency`)

- A button with a dotted-square icon and the title "Toggle art opacity" [C].
- It switches the Wplace art layer between opacity 1 and 0.3 so the basemap shows through. It has a pressed look when active [C] (`map-styles.js:189`).
- The state is session only. It is not in the URL and is reset on reload. A version swap in flight keeps the chosen opacity [C].

### Settings panel (gear button, `#settings-panel`)

It is a 250 px popover above the toolbar with a close button. Pressing Esc closes it, and returns focus to the gear [C].

Every control takes effect immediately. There is no Apply button. Each label has a `?` button that opens a native Popover tooltip near it. Tooltips need the Popover API (Chrome 114, Safari 17, Firefox 125); on older browsers the `?` buttons are hidden [C].

| Setting | Options (default first) | URL param (omitted at default) | What it does |
| --- | --- | --- | --- |
| Basemap | `Vector`, `Raster` | `basemap=raster` | Vector is an OpenFreeMap (OpenMapTiles) style with about 110 layers, Natural Earth shading up to z 6, and the OpenFreeMap sprite and glyphs. Raster is plain OpenStreetMap tiles from `a/b/c.tile.openstreetmap.org` (raster source `maxzoom` 12). Tooltip: "Vector is the default Wplace map; Raster is a faster option." [C] `map-styles.js:209, 262` |
| Layer swap | `Swap (no flash)`, `Reload`, `Overlay (progressive)` | `layerswap=reload` or `layerswap=overlay` | How a version change is drawn. Swap adds the new layer hidden and promotes it when loaded. Reload calls `setStyle` (blank flash, immediate). Overlay adds the new layer visible on top and removes the old one when loaded. [C] `map-styles.js:91` |
| Supersampling | `1`, `2 (default)`, `4`, `8` | `supersampling=1/4/8` | Sets the raster `tileSize` to `1000 / n`, so MapLibre requests tiles of a higher zoom and downsamples them. Tooltip: more images per tile, "sharper, but at a huge cost in bandwidth and computing." |
| Show tile grid | checkbox, off | none | Draws every visible tile's border and `x,y,z` label on a canvas above the map. Not in the URL. |
| Denoise | checkbox, off | `denoise=1` | Removes isolated pixels, see below. Tooltip: "best results when combined with supersampling ×4." |

Details on the less obvious settings:

- **Supersampling levels.** At zoom 5.5 the viewer fetched tiles of z 6 (setting 2), z 7 (setting 4) and z 8 (setting 8) [O]. Setting 1 fetched a z 5 tile plus some z 2 and z 9 tiles; the reason for those two is unclear [U].
- **Forced reload.** Changing basemap or supersampling always reloads the whole style, whatever the layer-swap strategy [C] (`map-styles.js:100`).
- **Denoise.** A pixel is cleared when its up, down, left and right neighbours are all transparent [C] (`src/lib.rs`, `denoise`).
  - It runs per 1000×1000 tile, so tile borders are treated as empty and a pixel whose only neighbour is across the edge is cleared too.
  - It applies to the map view only. Exports do not apply it (section 6).
- **Tile grid.** It uses `zoom = min(floor(map zoom), 11)`, so the labels can name a different z than the tiles actually loaded [C] (`index.html:1577`).

## 5. Right-click tools

The info box only says "Right-click the map for more tools" [O]. The menu opens on right-click, and from the keyboard with Shift+F10 or the Context Menu key, which opens it at the map centre [C]. It has three items [O]:

1. **Download tile.**
   - **Result.** A 1000×1000 px PNG named `<version>-<z>-<x>-<y>.png`. It is the tile as the viewer rendered it, so it includes denoise if that was on.
   - **Tile chosen.** The tile under the cursor at `z = floor(min(map zoom, 11))` [C].
   - **Source.** The browser's `merged-tiles` Cache Storage entry, not the server. The cache key includes the denoise flag.
   - **Failures.** If the tile is not cached an alert says "Tile not found in cache. Maybe the tile is empty?". If Cache Storage is missing an alert says caching is unsupported [C].
   - **Likely mismatch.** At fractional zoom the tile actually loaded can have a different z from `floor(zoom)` (zoom 5.5 loaded z 6, see section 4). The alert is then plausible, but this was not clicked [O for loaded z, U for the alert].
2. **Download overlay.**
   - **Result.** A `.wplace` JSON file, `<version>-<z>-<x>-<y>.wplace` [C].
   - **Fields.** Besides the PNG as a base64 data URL, the JSON holds:
     - `id: "eralyon-<name>"`, `schemaVersion: "1"`, `opacity: 1`, `visible: true`, `locked: false`
     - `image: {dataUrl, width: 1000, height: 1000}`
     - `bounds: {north, south, west, east}`, computed from the tile
     - `colorMetric: "lab"`, `dithering: false`, `useLegacyColors: false`, `colorPaletteMode: "all"`, `order: 0`, `hasPlaced: true`
   - **Consumer.** The repo does not name the tool that reads the file [U].
   - **Constraint.** It only works at z 11, otherwise it alerts "Overlay download only available for zoom level 11. Please zoom in to level 11 and try again."
   - **Cache.** It uses the same cache lookup as Download tile.
3. **Go wplace.live.** Opens `https://wplace.live/?lat=<lat>&lng=<lng>&zoom=<zoom>` in a new tab at the clicked point. Latitude and longitude are full floats and the zoom is capped at 11 [C].

Keyboard behavior [C]:

- Up and down move through the items (wrapping), Home and End jump to the ends.
- Enter or Space activates, Escape closes and restores focus, and Tab closes.
- A click elsewhere closes the menu.

## 6. Export

### Opening and state

- The Export button opens a docked panel (right edge on landscape, top sheet on portrait). The map stays interactive underneath [C].
- Initial state [O]:
  - Type is Static PNG.
  - Target z is `floor(map zoom)` if that is stored, else 11.
  - Bounds are the viewport's tile range at that z.
  - On a 1280×800 window at zoom 2 this read 4×2 tiles = 8, 4000×2000 px.
- A blue rectangle with a `W×H` tile label is drawn on the map and follows pan, zoom and resize [C].
- Closing the panel removes the rectangle and restores any version change made for a GIF preview [C].

### Controls

| Control | Details | Source |
| --- | --- | --- |
| Type | `Static PNG` or `Animated GIF` (the internal value is still `apng`) | [C] |
| Target z level | 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 11 (10 is absent) | [O] |
| Tile bounds | Min X, Max X, Min Y, Max Y. Integers are clamped to `0 … 2^z − 1`, and min and max are swapped if reversed | [C] `readExportInputs` |
| Start date, End date | GIF only. Both list all 454 snapshots. Start defaults to the current slider version and End to the latest. Moving one past the other drags the other along | [O] defaults, [C] logic |
| Frame delay (ms) | GIF only. Default 200, input `min 10`, `max 10000`, `step 10`; the run handler clamps to 10–10000 and falls back to 200 for empty or NaN | [O] attributes, [C] clamp |
| Show date in corner | GIF only, off by default | [C] |
| Info line | `W×H tiles = N · Wpx×Hpx`. In GIF mode, ` · F frames` is appended, where F is the number of dates between Start and End (inclusive) | [O] |
| Hint | Red text `Too large: N tiles (limit L). Zoom in or reduce the range.`, and the Export button is disabled | [O] |
| Status area | Progress lines from the WASM export, keeping the last 50. Errors appear in red as `Export failed: …` | [C] |
| Last frame caption | `Last frame: <date>`. Shown for the GIF end date | [O] |

Changing the z level keeps the same ground area: bounds are recomputed from the old selection's geographic rectangle [C].

### Limits

- **Static PNG:** up to **400 tiles**. The UI's own boundary [O]:
  - 20×20 tiles = 400 tiles (20000×20000 px) is allowed.
  - 20×21 = 420 is blocked.
  - The WASM code asserts that the canvas has fewer than 30000×30000 px, which is looser than the UI cap and never reached [C] (`src/lib.rs:init_img`).
  - Whether a browser survives a 400-tile PNG is not tested [U].
- **Animated GIF:** up to **64 tiles** in the UI [O]. 8×8 tiles (8000×8000 px) is allowed and 8×9 = 72 is blocked.
  - The encoder separately rejects an area wider or taller than 8 tiles with "GIF supports at most 8x8 tiles (8000x8000px)". It measures the bounding box of tiles that actually have data, not the selection [C] (wimage `tilehistory.rs:397`). A 1×64 selection therefore passes the UI check and fails in the encoder if it has data across more than 8 tiles in one direction.
- **Date range:** no code limit. Any Start and End pair is accepted, including the whole archive of 454 versions [C].
  - Each frame is only emitted if a pixel changed, so the "N frames" figure is an upper bound.
  - The server's diff endpoint has a 15 s request timeout. One z 0 tile over the entire range took **14.5 s and 33 MB** [O], which is close to the limit. At higher z the response is smaller. Whether big GIF exports time out in practice is untested [U].
- **Frame delay:** 10 to 10000 ms. The GIF stores delay in 10 ms units, so a typed 15 truncates to 10 ms [C].

### Output

- **Static PNG [C].**
  - It uses the version currently selected on the slider, not a date picker.
  - It fetches `/tiles/<week>/<z>/<x>/<y>.zst` for each tile, one at a time, in row order.
  - Missing tiles (404) stay empty; empty areas are transparent. It is stitched at 1000 px per tile and encoded as a palette PNG.
  - It ignores supersampling and denoise.
  - File name: `w<version>-z<z>-<x1>-<y1>-<x2>-<y2>.png`.
- **Animated GIF [C].**
  - It fetches `/diff/all/<z>/<x>/<y>.zst?from=&to=` for each tile in the selection, one after another.
  - The first frame is the full canvas at the earliest date, on a white background. Later frames carry only changed pixels. It loops forever, uses a fixed 256-colour Wplace palette, and index 0 is transparent.
  - A frame is dropped when nothing changed. The date stamp, when on, reads the UTC date `YYYY-MM-DD`, drawn white on black in the bottom-left corner at a size scaled to the image, and the first full frame (`DateHours(0)`) is left clean.
  - File name: `w<from>-<to>-z<z>-<x1>-<y1>-<x2>-<y2>.gif`.
  - The status line warns: "Creating video… (freezes browser tab, be patient)".
- **GIF preview on the map [C].** Choosing Animated GIF switches the map to the end-date version, and changing the End date switches it again. Closing the panel or going back to PNG restores the version you had.
- **Export button [C].** It shows `Exporting…` and is disabled while running. After it finishes the file downloads, the status reads `Done.`, and the button re-enables from the current limits.
- **No cancel button [C].** The panel has no way to stop a running export. It only has the close (×) button.

## 7. Languages

- **Nine languages [O].** `en`, `ja`, `es`, `pt-BR`, `ko`, `ru`, `tr`, `zh`, `ar`. Each is a static page at `/<code>/` and all return 200.
- **Accept-Language routing [O].**
  - `/` redirects with a 302 and `Vary: accept-language` to `/<lang>/`, keeping the query string. For example `Accept-Language: fr, ja;q=0.5` redirected to `/ja/?lat=1&zoom=3`.
  - Matching takes each tag's primary subtag, in order. `pt` of any region maps to `pt-BR`. No supported tag means `en`. The `q` weights are ignored [C] (`i18n.rs:76`).
  - `/<code>` without the trailing slash redirects to `/<code>/`. Any other path, including `/pt` and `/xx/`, returns 404 [O].
- **Language menu [C].**
  - An "A あ" icon button at the right end of the top bar opens a list of the nine native names (English, 日本語, Español, Português (BR), 한국어, Русский, Türkçe, 中文, العربية), with a tick on the current one.
  - Clicking one keeps the current query string. Esc and click-outside close it.
  - The language is not stored. It lives only in the path.
- **Translated surface [C].** 78 keys per language, enforced identical at server start: UI labels, the info box, tooltips, export messages and alerts, plus `<title>`, description, keywords, `og:*` and `twitter:*` tags.
- **No right-to-left layout [O].** The Arabic page has `lang="ar"` and no `dir`, so it renders left to right.
- **Discovery [C].** `hreflang` alternates, a canonical link, and a `sitemap.xml` listing each language page (`changefreq: daily`) [O].

## 8. URL handling

All state lives in the query string and is rewritten with `history.replaceState` (no history entries) after each map move, version change and settings change [C]. Parsing and writing are in `map-styles.js:25–82` and `index.html:782–922`.

| Param | Read | Written |
| --- | --- | --- |
| `lat`, `lng` | Floats. The centre is used only if both parse; otherwise 0,0 [O: `lat=abc` gave 0,0] | 6 decimals |
| `zoom` | Float, clamped by MapLibre to 0–22 [O: 99 became 22.00] | 2 decimals |
| `version` | Exact match on a snapshot, else the nearest by numeric value [O: `version=999999` became latest 16994]. The legacy form `v<week>.<hour>` is converted first (`v97.5` is read as 16301 and snapped to 16298 [O]) | Always the integer hour value |
| `basemap` | `vector` or `raster`, case-insensitive; anything else is ignored [O: `RASTER` accepted] | Only when `raster` |
| `layerswap` | `swap`, `reload` or `overlay`, case-insensitive [O] | Only when not `swap` |
| `supersampling` | Rounded and snapped to the nearest of 1, 2, 4, 8 (ties keep the lower: `3` becomes 2) [O] | Only when not 2 |
| `denoise` | `1` or `true`, case-insensitive [O] | `1` only when on |
| `debug` | `1` shows the decode-timing panel [O] | Not written |

- Unknown params survive rewrites [O: `foo=bar` kept]. The page keeps its parameter order, so params appear in the order they were first present.
- Not in the URL: art opacity, tile grid, panel open state, export settings, the info box state and the language (that is the path).
- A shared link reproduces the view, version and settings, but not the opacity or grid toggles.
- Opening a link normalizes it once on load [O].

## 9. Rendering, caching and performance

- **Tile fetch [C].**
  - The map uses a custom `merged://` protocol. For each tile it asks `/tiles/<week>/<z>/<x>/<y>.zst`, and a pool of 4 Web Workers decodes the history blob for the chosen version with WASM into a PNG.
  - z 10 tiles are refused with a 404 because they are not stored. At supersampling 2 this can only occur between zoom 9.5 and 10.5, and what is drawn there was not checked [U].
  - Zoom 10.5 loaded z 11 [O].
- **Browser cache [C].** Decoded tiles go into Cache Storage (`merged-tiles`) with a 1 hour TTL, keyed by version, z, x, y and the denoise flag. The context-menu downloads read from this cache.
- **Server cache.** The server sends tiles, diffs, pages and assets with `public, max-age=3600` and a CRC32 ETag [C]. Live, the page showed `public, max-age=3600` [O], while a tile and `/assets/map-styles.js` showed `max-age=14400`, which is Cloudflare's edge setting rather than the server's [U].
- **Preview image [C].** `/preview.png` is the latest snapshot at z 2, built at server start (503 until ready). It is the `og:image` and `twitter:image`.
- **Robots [O].** `/tiles/` and `/diff/` are disallowed. The sitemap is declared.
- **Status codes [O].**
  - A valid tile of week 101 at z 0 returned 200.
  - z 12 returned 400.
  - A bad x for the zoom returned 400.
  - A non-numeric week returned 400.
  - A missing `.zst` suffix returned 404.
  - `/diff/all/10/...` returned 404.
  - A bad `from` value returned 400.
- **Attribution [C].** `© wplace.live` on the art layer, and `© OpenStreetMap contributors` on the raster basemap.

## 10. Not offered

Confirmed absent from the code:

- Account, login, favourites or saved views.
- Share or copy-link button.
- Search or geocoding.
- Pixel inspection, per-pixel history, painter attribution or stats.
- Playback controls or autoplay of the timeline.
- Date picker for the main map (the slider is the only date control).
- Download buttons outside right-click and Export.
- Colour-palette filter or highlight.
- Keyboard shortcuts beyond the context-menu keys, Esc and MapLibre's defaults.
- Dark mode.

## 11. Quirks worth deciding on

These do not affect parity unless the new app chooses to copy them:

1. The export type is called "Animated GIF" in the UI but `apng` in the code, left over from an earlier APNG design (the older specs still say APNG, Cancel button and fixed GIF delay).
2. GIF canvas background is white, while PNG export leaves empty areas transparent.
3. Export ignores the map's denoise and supersampling settings.
4. "Download tile" computes the tile zoom as `floor(zoom)`, but the loaded tile zoom follows the supersampling setting and rounding, so the lookup can miss.
5. The GIF tile cap in the UI (64 tiles) is looser than the encoder's real limit (8×8 tiles).
6. Zoom +/− reads the displayed two-decimal Zoom input rather than the live map zoom.
7. The tile grid labels can name a z different from the one loaded.
8. Arabic has no RTL layout. `/pt` does not redirect to `/pt-BR/`.

## Unverified

- MapLibre default gestures, rotation and pitch (code does not disable them).
- Visual outcome at zoom 9.5–10.5 where z 10 would be requested.
- Whether "Download tile" actually alerts after fractional zoom with each supersampling setting.
- Real export times and memory use at the 400-tile PNG and the long-range GIF limits.
- What the `.wplace` overlay file is imported by.
- Why supersampling 1 also fetched z 2 and z 9 tiles.
- Behavior of the page on touch devices. Only desktop-sized headless Chromium was used.

## Parity checklist

Features our timelapse web app must match:

- [ ] Full-screen pan and zoom map of the archive: z 0 to 11 art tiles, overscaled with nearest-neighbour above z 11, zoom range 0 to 22.
- [ ] Opens at lat 0, lng 0, zoom 2 and the latest snapshot.
- [ ] Zoom in and zoom out buttons.
- [ ] Go-to form with Zoom, Lat and Lng fields that follow the map and fly to the entered values; hidden on narrow (≤600 px) screens.
- [ ] Version slider over every snapshot, labelled with the UTC `YYYY-MM-DDTHH` date, updating while dragged, with a loading shimmer and tick marks.
- [ ] Layer-swap strategies for version change: Swap (default), Reload and Overlay (progressive).
- [ ] Art opacity toggle (1 and 0.3).
- [ ] Settings panel with Basemap (Vector default, Raster), Layer swap, Supersampling (1, 2 default, 4, 8), Show tile grid and Denoise, each with a help tooltip.
- [ ] Vector basemap with OpenFreeMap and Natural Earth, raster basemap with OpenStreetMap, with attribution.
- [ ] Denoise: clear pixels with no non-transparent 4-neighbour.
- [ ] Tile grid overlay with `x,y,z` labels.
- [ ] Right-click menu (also Shift+F10 and the Context Menu key) with Download tile, Download overlay (z 11 `.wplace` JSON with bounds) and Go wplace.live.
- [ ] Export panel: Static PNG and Animated GIF, target z (0 to 9 and 11), tile-bounds inputs clamped to the grid, live tile count and pixel size, selection rectangle on the map, and a disabled Export plus hint when over the cap.
- [ ] Export caps: PNG 400 tiles, GIF 64 tiles in the UI with an 8×8 encoder limit, and no limit on the date range.
- [ ] GIF options: Start and End date selects (kept in order), frame delay 10 to 10000 ms (default 200), Show date in corner (UTC `YYYY-MM-DD`, bottom-left), frame count in the info line.
- [ ] GIF end-date preview on the map, restored when the panel closes; PNG exports the current slider version.
- [ ] Export progress lines and error display, filenames as in section 6, and the browser-freeze warning for long GIF builds.
- [ ] Export panel hides the other chrome and becomes a top sheet in portrait.
- [ ] URL state: `lat`, `lng`, `zoom`, `version`, `basemap`, `layerswap`, `supersampling`, `denoise`, rewritten without history entries, defaults omitted, unknown params kept, and the nearest-snapshot fallback and legacy `v<week>.<hour>` version support.
- [ ] `?debug=1` decode-timing panel (optional).
- [ ] Nine languages at `/<code>/` with Accept-Language redirect that keeps the query, a language menu that keeps the query, and translated UI, alerts and meta tags (decide whether to add the RTL layout Arabic lacks).
- [ ] Dismissible info box with the product blurb and feedback links.
- [ ] Browser tile cache with a 1 hour TTL backing the tile and overlay downloads, and HTTP caching with ETags.
- [ ] SEO surface: canonical and hreflang links, sitemap, robots, and a social preview image.
- [ ] Keyboard and accessibility basics: focus rings, aria labels, menu key navigation, reduced-motion handling.
