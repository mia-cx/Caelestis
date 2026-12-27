# @caelestis/frontend

## 1.6.0

### Minor Changes

- 1a2173a: A shared template link now previews with Wplace Museum's full HD timelapse of the artwork.

## 1.5.0

### Minor Changes

- 788355f: Watch a template's or folder's timelapse from Wplace Museum's recording of the map, moved live by the Progress & pace graph.

### Patch Changes

- 688dc5e: Backfill reads a template's older history from Wplace Museum, which holds the same daily snapshots by Hugi-R and its own recording since 10 December 2026.
- 2b4454b: Fix the page crashing when you open another folder after its contributions have loaded.
- 4d2dc09: Template cards load the canvas from Wplace through your server, so they no longer need tile images stored there.

## 1.4.0

### Minor Changes

- 782a3bf: Dashboard text now comes from a translation catalog and follows your browser's language, ready for community translations.

### Patch Changes

- baaae8f: The painter picker and charts count each placement on the same side of a time range boundary.
- baaae8f: The dashboard keeps paint inside short progress windows visible on template and painter charts.

## 1.3.2

### Patch Changes

- 0fc53f5: The Node container images run Node 24.24.0 with patched `login` and `passwd`, which fixes five high-severity vulnerabilities.

## 1.3.1

### Patch Changes

- 3c39d3e: The dashboard home has a heading and a title that say what it shows, and each artwork's search description opens with its name.
- d41c609: A template's backfilled progress history stays on its graphs and timelapse after it gets a new version.
- ca2a292: Folder progress graphs load in one request, however many templates the folder holds, and the server reuses the sum for five minutes.
- 2f53677: Server images upgrade glibc and util-linux past CVE-2026-136270, CVE-2026-53613 and CVE-2026-53615.
- 27ad306: The dashboard's install button opens caelest.is, which offers the extension for your browser and the userscript.
- 18b0dfb: Live sync recovers when its connection falls out of step, instead of staying stuck on stale progress.
- 9028c72: Shared links to a dashboard's home or folders show the new moon in a starfield.
- 82fa942: Pace lines step when a sample sees new progress instead of ramping across the time between samples.
- ca2a292: Progress & pace keeps its line when the last day's or week's detailed history fails to load.
- baa3eb0: A backfilled timelapse keeps every imported tile after a new version moves or shrinks the artwork, and its chart covers the imported history.

## 1.3.0

### Minor Changes

- d438cf4: The official dashboard moves to caelest.is/frontend, beside the new product site at caelest.is. Old dashboard links, such as caelest.is/artwork/…, still open the same page.

### Patch Changes

- 1de4d13: Folder and artwork progress graphs load faster: the backend caches progress and archive history queries and avoids full tile-history scans, and the dashboard fetches templates and resolution tiers concurrently.
- 5be8eb8: Align folded timelapse frames with their recorded progress counts.
- 5be8eb8: Match the progress graph’s time range to the timelapse’s first and last recorded captures.
- 715aa47: Permanently redirect www.caelest.is to caelest.is, preserving the path and query.
- 5be8eb8: Let admins set progress dates for templates and folders without deleting graph or timelapse history.

## 1.2.0

### Minor Changes

- e2cfd03: Administrators can open Linked accounts on the dashboard to see which Wplace accounts connected from the same browser, network or machine in the last 30 days.

## 1.1.0

### Minor Changes

- d9e770d: Colour progress can also sort by name, most mismatched or most unpainted.

### Patch Changes

- 892c713: The artwork page breadcrumb shows the full folder path to the artwork.
- 3d9012d: Artwork cards draw art that crosses the map's date line in place, like the viewer, instead of stacking it at its left edge.
- 57543a5: Colour progress fits its column rather than the window, and narrow rows show colour names instead of palette numbers.
- 1e24221: A folder shows its progress by colour only once every published artwork in it has reported, so no colour's share is understated.
- 800ba9b: The leaderboard lists the same 100 painters whether the dashboard streams live or polls, instead of 50 when polling.
- 324d4bc: Progress meters and colour rows take the dashboard theme's muted text, success and surface colours in light and dark mode.
- 5ceb102: The pace chart's hover card says a pace includes imported net progress whenever that pace's window reaches into imported archive data, including the first day after an artwork was added.
- 8fb30c5: Artwork and folder tabs are titled with the server's name, as their link previews already were.
- 8fb30c5: An artwork that crosses the map's date line shows its real width and links to its centre on Wplace.
- d446a87: A server URL with its own path connects to that path, as it does in the userscript, instead of appending `/backend` to it.
- f2a7b49: Link previews of a replaced artwork no longer show the previous version's progress.
- 1e24221: Replaced artworks no longer show the previous version's progress until a fresh scan reports.
- 2f543ab: A saved server address with a username or password no longer breaks the dashboard; it falls back to the default server so you can choose another.

## 1.0.2

### Patch Changes

- 304a94e: The Node container images run Node 24.22.3, which fixes seven high-severity vulnerabilities in Node 24.22.1.

## 1.0.1

### Patch Changes

- e87ab31: caelestis.mia.cx now redirects to caelest.is and brings your saved server, access token and view settings along, so search results point at the official dashboard.
- 3c3ab93: The progress chart's hover card follows the pointer anywhere on screen, and scrolling over the chart scrolls a card taller than the screen instead of the page.
- c75db67: Pace lines on the progress chart run on through times without observations, flat at zero, instead of breaking into pieces, and the 30m line reads the last day's full-detail history.

## 1.0.0

### Major Changes

- d421e5e: Release Caelestis 1.0.0 across the userscript, browser extension, dashboard, and backend.

### Patch Changes

- ffdd4e9: Folder dashboards no longer reload their history on every live update, and the pace chart's refresh fetches only its newest buckets.
- 0dac7ba: The dashboard's image memory stays bounded while you pan the viewer or scrub a timelapse.
- 4562dda: Moving between dashboard pages no longer reloads the server, catalog and status data the page already has.
- 9b16720: Template share GIFs render about three times faster: tile, history and map reads now overlap decoding instead of waiting one at a time.
- c9aaeb7: Share GIF revalidation and HEAD requests answer from the stored image's metadata instead of reading the whole image.
- feab51f: Template cards draw only once they scroll near the screen, at screen resolution, so large templates no longer take gigabytes of memory to preview.

## 0.9.0

### Minor Changes

- 258d5c4: `/docs` on any dashboard now opens the Caelestis docs at docs.caelest.is.

## 0.8.0

### Minor Changes

- 5b7b57d: Timelapse playback speed takes any value above 4×, with presets that play the whole history in 10 seconds, 30 seconds, or a minute.

## 0.7.6

### Patch Changes

- 094a382: Label the Node images with their real Node.js version, 24.22.1, so release validation accepts them.

## 0.7.5

### Patch Changes

- cc8f4a2: Run on Node.js 24.22.1, which fixes the October 2026 Node.js security release vulnerabilities, including the Brotli decoder out-of-bounds write (CVE-2026-111497).

## 0.7.4

### Patch Changes

- af65334: Keep progress charts continuous across artwork updates using retained tile images and show revision changes as steps.

## 0.7.3

### Patch Changes

- 11e10c8: Keep recorded progress visible across template artwork updates without counting artwork changes as painting progress.

## 0.7.2

### Patch Changes

- b6fdd29: Template pages now live at /artwork/ so Discord previews their links without a trailing slash. Old /template/ links redirect.
- 0de8d8b: Show home, folder, and template links in Discord as component embeds with the preview image or timelapse, an Open in Caelestis button, and the community Discord invite when one is set.
- 539ffee: Folder pages play one timelapse of every published template in the folder and its subfolders, on one zoomable canvas.
- 5b62797: The contribution heatmap has a "who" picker to show one painter's contributions or everyone's.
- 8eaf697: Point update checks and repository links at the new `mia-cx/Caelestis` home.
- 6c14757: Prevent hidden notification announcements from adding a page scrollbar.
- 9e91a7e: Update server and interface dependencies, including dialog focus and text selection fixes.
- 3f4c9d0: Reject truncated PNG chunks before template import.
- 604a5d2: Per-user pace lines, picker swatches, and tooltip dots now use the colour Wplace shows beside each painter's ID.

## 0.7.1

### Patch Changes

- f674a95: Keep timelapse playback smooth and stop long histories from crashing the template page on phones.

## 0.7.0

### Minor Changes

- 39eb9a6: The dashboard is drawn on a pixel grid: FalseType type, Pixelarticons icons and cursors, stair-stepped corners and borders, crisp charts, one dropdown design.
- 9b6bc43: The site shows the operator's logo, home page copy and Discord join button, and link previews use their description and preview image.

### Patch Changes

- 509b396: Show denser retained timelapse snapshots with playback timing proportional to elapsed recorded time.
- 509b396: Link the timelapse transport and progress graph with a shared playhead and scrubbing in either view.
- a77dda3: Calculate combined pace and completion estimates from observed matching-pixel changes, including progress by painters without Caelestis.
- 2afa8dd: Keep social timelapse GIFs proportional to recorded time across dense and sparse history.

## 0.6.1

### Patch Changes

- 84f0ece: Publish semantic container tags with Bun as the default backend image.
- ecaffd2: Publish portable container images to Docker Hub and GHCR.

## 0.6.0

### Minor Changes

- d3aba73: Run Caelestis outside Cloudflare with PostgreSQL/CNPG or SQLite, S3 or local files, persistent live coordination, and Docker/Helm deployment.

### Patch Changes

- 72fd83a: Start the portable server with Docker Compose using persistent local storage and an example environment file.
- f963558: Add an optional Cloudflare Tunnel container for testing Docker stacks over HTTPS without port forwarding.
- 2e51d02: Share viewports and drafts with every connected server and show each nearby painter session once.
- 57ba6c0: Deploy the backend and frontend as separate containers with Compose examples for PostgreSQL, CNPG, and S3 storage.

## 0.5.8

### Patch Changes

- eea150b: Link release announcements to caelest.is.

## 0.5.7

### Patch Changes

- 6021b80: Add caelest.is and backend.caelest.is alongside the existing Caelestis domains.

## 0.5.6

### Patch Changes

- dd910b3: Reduce timelapse GIF sizes by combining unchanged history frames and preserving unchanged pixels between frames.

## 0.5.5

### Patch Changes

- 56b4833: Include backfilled net progress in completion estimates without double-counting reported history or treating coverage gaps as inactivity.
- 06b1492: Remove the data-coverage note beside completion estimates.
- e409100: Calculate all-time completion pace from the change between the earliest observed progress and current progress.
- 9ad827d: Add an all-time completion estimate based on current progress and the full elapsed history, including backfill.

## 0.5.4

### Patch Changes

- 64cfabd: Include backfilled progress in the graph's time-range overview.

## 0.5.3

### Patch Changes

- ed22122: Connect imported history to daily and longer rolling pace lines and add 3d, 7d, and 30d windows.
- b4bddb1: Distinguish pace windows with a darker magenta to lighter blue gradient.
- ed22122: Include imported daily progress in the contribution graph without double-counting reported days.
- 81d5b25: Use a seven-day completion estimate by default with selectable periods from one day to one year.
- ee71e6a: Remove the imported snapshot details table from progress charts.
- 3f12d8e: Remove the missing-coverage notice from the timelapse viewer.
- 9b2b119: Restore dashed imported pace segments with solid live segments on the same connected line.
- 1551274: Reveal backfilled and native history together in the graph's startup wipe.
- d0f1630: Show estimated time until completion clearly, including estimates longer than a year.
- bd24496: Add bulk painter visibility controls and simplify the legend to placement pace.
- 66bfe37: Keep timelapse controls stationary when tile coverage is missing.

## 0.5.2

### Patch Changes

- af91052: Stop Eralyon backfill at the first native observation and give native history precedence in charts and timelapses.

## 0.5.1

### Patch Changes

- 5140200: Keep historical progress tied to saved canvas observations instead of recalculating it from current totals and placement reports.

## 0.5.0

### Minor Changes

- 15c3291: Add rich link previews across the site, with daily timelapse GIFs for template pages.
- 0e5d506: Backfill sparse template timelapse and progress history from Eralyon archives through a userscript admin form.
- ad3f350: Open the template viewer and card previews on the surrounding tiles over the map, and shrink the contributions graph to a GitHub-style calendar with weekday and month axes.

### Patch Changes

- f191f01: Speed up share GIF playback as template history grows, capped at 30 fps.
- 05d62bf: Join overlapping archive history to the first reported point and prefer reported values thereafter.
- 26c9f3c: Group pace lines in a toggleable dropdown, use solid legend colours, and clarify when painter metrics apply.
- c89a90b: Connect archived pace samples with dashed lines and join backfilled progress to reported history.
- 06186ab: Draw backfilled progress as dashed lines with filled areas, preserving missing-coverage gaps.
- d150463: Prevent cached development scripts from blanking the frontend through its Cloudflare tunnel.
- 37a07ea: Remove the template lifecycle card from the template page; Finished and Frozen are set from the userscript.
- d4e3336: Show isolated archive snapshots as short dashes without filling missing coverage.
- 262c932: Keep template views usable on older backends without archive history support.
- a16175f: Keep a template GIF in R2 from first access, refresh it daily without removing the previous image, and include backfilled history.
- 0b58489: Show sparse backfill values and interval net pace in the chart hover legend and keyboard navigation.
- c89a90b: Stack archived mismatched pixels above correct pixels and connect both areas to reported history.
- ef877de: Play share timelapses for ten seconds at up to 30 fps, then freeze on the latest state for five seconds.
- 189143c: Render template share GIFs over OpenStreetMap tiles with visible attribution.

## 0.4.1

### Patch Changes

- 09eb87a: Keep time-window handles below chart hover cards and other overlays.
- 99a1b3c: Group chart hover pace values into one row per painter, with rolling windows side by side.

## 0.4.0

### Minor Changes

- 6968e5d: Draw each painter's rolling pace on the progress chart, with the same windows and precision as the template lines, a searchable painter picker whose rows toggle, and a placed / correct / repairs switch for the painter lines.
- 526dda5: Plan and claim shared work under folders and templates, with painter assignments, tags, blockers, live updates, and activity history.

### Patch Changes

- d774c25: Keep progress bars aligned by reserving a fixed width for percentage labels.
- cfa3728: Tighten claim popover spacing and keep action labels on one line without moving controls between claim states.
- eb2fe3d: Make claims easier to scan with a titled popover, full-width actions, smaller menu shadows, and an inline retry notice.
- b596618: Restore template icons with compact claim indicators, show claim controls without shifting rows, and reduce progress indentation.
- 26b9f1e: Keep custom menus styled in browsers without customizable select support.
- 8abda47: Draw every icon from Material Symbols through Iconify's per-icon modules, the family wplace itself renders, instead of hand-copied path data in the userscript and Lucide in the frontend.
- 2d82e1c: Pin an "All users" row at the top of the pace picker so everyone's rolling pace lines toggle alongside the painters.
- 8a71c50: Remove the frontend work page and embedded work sections; claims remain in the userscript.
- 6578c35: Use the context menu's corner radius throughout Caelestis while preserving circular buttons.
- a2dedc3: Give dropdowns, sort menus, and context menus one consistent compact style.
- 7cc174d: Keep button borders and menu dimensions stable on hover, with a clear keyboard focus outline.
- 7996ad5: Show claim counts over template icons without shifting rows and dismiss claim popovers when the template list scrolls.
- 1aea07e: Keep the empty claim row and claim actions the same size when claiming or releasing a template.
- dfb3109: Keep template claim blockers identifiable and removable in linked tasks.
- f0e7610: Keep template claims separate from linked tasks and their single-owner controls.
- 9d87af0: Keep long work-item rows readable in the scrolling mobile list.

## 0.3.0

### Minor Changes

- d277ef2: Stream contribution and leaderboard updates through authenticated WebSockets without polling.

## 0.2.0

### Minor Changes

- 30394fa: Improve the progress chart's range controls, accessibility, motion, and live updates.

## 0.1.0

### Minor Changes

- c1ac9b5: Establish frontend release versioning.
