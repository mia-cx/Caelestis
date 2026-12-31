# @caelestis/wplace-museum

## 0.9.0

### Minor Changes

- 7ebf231: Plan how often the archiver checks an area between two times: a watch begins and ends by itself, and its tiles then go back to their own pace.

## 0.8.1

### Patch Changes

- 1e91287: Links to busy timelapses always get a preview: one too large to show in full plays at half the size, or shows the last moment.

## 0.8.0

### Minor Changes

- 2919c69: Click an alliance’s headquarters or its name in a leaderboard to see its members, pixels and description, and its headquarters as large as you like.
- 2919c69: Alliance headquarters are marked on the map with their picture, as on Wplace, at every zoom and at the moment on screen. Turn them off beside the map modes.
- 4ff5fd7: The archiver can record Wplace's alliances: where every headquarters is each hour, and profiles, pictures and headquarters canvases each day, with a backfill from August 30, 2026.
- 2919c69: Leaderboards shows who painted most as of the moment on screen, worldwide or in a region near where you are looking.
- e2641a8: The archiver can publish Wplace's recorded leaderboards, headquarters and alliances for Wplace Museum to show, without Discord names and IDs.
- 24bb3ba: The community's record attempt of December 26 is marked on the map, on every artwork it paints.

### Patch Changes

- 5ca4f0e: On a slow computer the museum no longer makes everything else stutter.
- 5ca4f0e: Opening the map downloads less than half as much.
- 151d9f5: The file size shown before a download is measured from the place and time you picked.
- 31fd89d: Playing with Flash changes on is several times smoother.
- 5ca4f0e: Playback is much smoother, above all on older computers: the map redraws only what changed.

## 0.7.0

### Minor Changes

- 5654211: A link can open Download with its area, format, times and settings filled in.
- 1fa6fff: The archiver can record Wplace's leaderboards: the worldwide top 50s every 15 minutes, and each painted region's boards every hour and just before the daily reset.

## 0.6.0

### Minor Changes

- 4f5aa6b: Let a page that embeds the player control it: play, pause and drag its timeline, lay images over the map, frame an area, and let viewers move and zoom the map.
- ea16d45: Flash changed pixels white during playback, and share links, previews and iframes that do.
- 7b0b5bf: Choose the frame rate, looping, compression, and MP4 codec and quality of a timelapse you download, and see how long it will play.

### Patch Changes

- 47e027b: Share an area as an Image or a Timelapse, with the same names and layout as a download.
- efb68ba: Choose the size of a download with clearer names, Detail and Enlarge, and tooltips that explain them.

## 0.5.0

### Minor Changes

- bfef870: Mark where Territory Weekend and the Christmas event took place while they ran.
- 722ae39: Flash changed pixels white in downloaded animations, so you can see where people paint.
- ee5e002: Catch drawings sooner as they spread into empty or quiet areas.

### Patch Changes

- d9575bb: Make APNG downloads much smaller at full resolution.

## 0.4.0

### Minor Changes

- 11a3e2b: Download animations as WebP, which keeps every colour, also with the street map on.
- 90a1ae0: Download animations as MP4 in browsers that can encode video.
- 2cfcf19: Links shared from the day theme now preview in day colours.
- 03d3f18: While you select an area to share or download, dragging outside it moves the map, scrolling over it zooms, and middle-click centers it on the pointer.

### Patch Changes

- 0765f8f: The About page says why the museum exists and that it records the map automatically.
- 813f13e: Downloaded animations pause on their first and last frames before looping.
- 95c67f5: While you select an area, the map outside it stays evenly dimmed however far you move or zoom.

## 0.3.0

### Minor Changes

- 822e827: Turn on Regions in Layers to see Wplace city boundaries over the artwork and zoom in to find numbered regions.
- 6c1d18b: Compare two moments on the same map with a draggable divider and choose which side follows the timeline.
- 4cba94b: Museum text now comes from a translation catalog and follows your browser's language, ready for community translations.

### Patch Changes

- 53cb3d9: When you scrub quickly, the player uses a lower-resolution view of the selected moment while detailed tiles catch up.
- 4ae21fe: Download a PNG or WebP with Street map off to save the whole painting without a credit banner.
- 08711a4: Downloads put the timestamp and credits below the artwork so every selected pixel stays visible.
- dbdf2bf: Changing heatmap opacity now leaves the artwork underneath at its own opacity.
- a7580ad: Clarify who runs Wplace Museum, what it costs and what’s in the Kyoto comparison.
- bf64ab1: Wplace Museum now credits Snowpity, murolem and bczhc alongside Eralyon and Samuel Scheit on its About page.
- a08df45: Clarify which recordings Wplace Museum makes and where its historical snapshots come from.
- 1a9c460: Keep artwork visible when playback crosses between historical snapshots and the museum’s own recording.
- 0b56874: Walk through the new pixel art entrance on the About page and compare two moments in Kyoto.
- 788be42: Keep historical artwork hidden until its first snapshot when viewing, downloading or sharing the map.
- 58bee94: The path to the museum now scrolls without stretching or squashing the paving.
- d33b1ef: Read black lettering in the Kyoto comparison against a light street map.
- 39c458e: Show artwork sooner on slow connections by loading visible detail before nearby times and places.
- 1df15d9: The timeline now includes older snapshots by default, with an **Other archives** switch in Layers.
- 6749d2c: The title scrolls with the museum as the path widens towards you.
- a6dbfb0: Open the introduction from the map menu and share Wplace Museum links with the new preview.
- 81e2ee4: The timeline colours historical snapshots by source and keeps the museum’s own recordings green.
- 1041dd0: Keep the preview image and Discord button on the same host when sharing a link to the map.
- cf409d9: Find GitHub and Sponsor links in Layers and on the About page, which explains how we record the map and what it costs.
- b562a72: Meet Wplace Museum at `/about` and drag the divider to see how Kyoto changed between August 2025 and April 2026.
- 01425a4: Wplace Museum is available at wplace.museum, and existing archive links still work.

## 0.2.0

### Minor Changes

- 228acfa: Share a selection as a link or an iframe that plays its time span on any site, and links can name a span to play.
- 6257081: A link to the timelapse unfurls with a picture of its view at its moment, or a looping animation of its span of time.

### Patch Changes

- 983d540: Busy replays up to 16 MiB stay animated on Discord and in Open Graph previews, while X gets the final frame.
- 3274b67: Archive link previews show a 1920×1080 view at the zoom you shared.
- 056dd74: Tab and Shift+Tab move between the map, the player controls and the surrounding page.
- c3bca24: Replace `wplace.live` with `wplace.caelest.is` to see the same spot in the archive, then use the arrows above playback to return to Wplace.
- 1ac5f2a: The map mode picker now sits to the right of the Wplace button.
- 704bd26: The archive's controls use Wplace's pixel style, as the Caelestis extension does; Layers → Style switches back to Classic.
- 2eab6d7: Shared replays show both the start and end dates in the link.
- 9217cee: Replays credit Wplace Daily Archives by Hugi-R in text only when they use historic snapshots, and downloads leave that credit out of the artwork.
- ca2c8c3: Shared replays show the street map by default and keep its credit in the image when the map is on.
- f2160ba: The Eralyon backfill publishes new weeks without downloading earlier archive packs.
- 8fcbcdf: Downloaded exports credit their snapshots and street map in a banner under the timestamp, rather than over it.
- 8700282: Embedded timelapses keep the shared view fixed while viewers play, pause, scrub and switch themes.
- fe1c822: Picking a search result takes the map there every time, including before the map has finished loading.
- e89bc82: Refreshing or copying the archive address keeps the second shown on the timeline.
- ddab899: A link to a span of a wide view unfurls as its looping animation, where it showed a still of the span's end.
- bc8b851: Browser shortcuts such as ⌘S work while the archive map has focus.
- 3925c38: Link previews show the map alone, with the place as the title and the time in the description.
- 68fe430: Discord previews now include a button that opens the shared view in the archive.
- e16c985: Discord previews credit the historic snapshots and the street map beneath the image.
- 9333277: Discord previews name the Caelestis Wplace timelapse archive above the shared place and time.
- 8b733d5: Set a share or download time to the moment at the playhead with the Now button beside it.
- 7f8d3c6: Animated link previews hold the first frame for at least one second and the last for at least five seconds.
- 8a836db: Shared previews fit the entire selected area regardless of the screen size or zoom used to copy the link.
- 8b733d5: Opening Download after scrubbing the timeline no longer makes the panel disappear.
- 6408174: Copy a link or iframe for a selected area without going through file download settings.
- ffb4f5a: Sharing the archive homepage now shows a fixed image of Kyoto.
- 409ffdf: The archive credits Wplace in the player, embedded replays, link previews and downloads.

## 0.1.0

### Minor Changes

- 046a5ac: Watch the archived Wplace canvas change at archive.caelest.is: fly anywhere, scrub through time, and export a clip.
- 8cc65d7: Show a pixel-art throbber while the player starts and while the map loads.
- bf0f903: The timelapse now plays in browsers with WebGL2 when WebGPU is unavailable.

### Patch Changes

- 00ec2ec: The timelapse holds about half as much memory on phones.
- ff23d19: The timelapse reserves graphics memory for the screen it plays on, so phones keep less of it.
- deb5f29: Zooming into the timelapse takes fewer requests for pages with frequent updates.
- 035f9af: Zoomed-out views load faster in browsers that decode WebP natively.
- 40e0d6b: The timelapse opens faster, and its "Loading…" badge clears as soon as the view is drawn.
- 1f48cae: The most zoomed-in pages load faster.
- 054dfa8: The timeline's activity graph counts changes per quarter hour, so the manifest the player fetches every minute holds a fifteenth as many activity counts.
- 0d5f541: Play is one button whose arrow points the way it plays, with a Reverse toggle beside it.
- 4317dfb: Space plays the timelapse forward and Shift+Space backward; pressing either again pauses.
- 2eb9f1a: On a phone held upright, the timeline gets the bar's full width, with the time above it and the play buttons centred below.
- ba69903: Panning the timelapse shows blurred art at once instead of flat blocks, and zooming in on the pointer sharpens sooner.
- 5426b49: The timelapse player downloads a third smaller, and plays as fast on WebGL2 as on WebGPU.
- 397bc3b: The timelapse loads the world view sooner when the CDN first fetches a new pack.
