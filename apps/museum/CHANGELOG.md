# @caelestis/wplace-museum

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
