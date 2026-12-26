---
title: World timelapse
order: 2
---

Watch any part of the Wplace map change over time, and save a picture or a timelapse of it. Open [Wplace Museum](https://wplace.museum/) in a browser. It needs no account, no extension and no server. To follow your group's own templates instead, use the [dashboard](Dashboard).

## Find a place

1. Type a city or landmark in **Search places** and pick a result. The map flies there.
2. Drag to move and scroll to zoom, as on Wplace.

On Wplace with Caelestis installed, click the arrows above **Settings** to open the archive at the same spot. In the archive, click the arrows above the timeline to return to Wplace.

You can also switch by editing a link. Replace `wplace.live` with `wplace.caelest.is` or vice versa, keeping everything after the domain.

To go back to the same place later, right-click the map and choose **Copy link to this place**. The link opens paused at the moment you were watching.

![The world timelapse zoomed into Amsterdam's Starry Night and Girl with a Pearl Earring, with Compare two moments and Leaderboards below the download arrow, and the timeline at the bottom.](images/timelapse/archive-overview.png)

## Play and scrub

The bar at the bottom plays the map through time.

1. Press **Play** to start and again to pause. **Reverse** turns the play arrow around, even during playback.
2. Click the speed beside the buttons to choose how much time passes each second.
3. Drag along the timeline to jump to a moment. Its coloured bars show when the map changed most.

Green bars show the museum's own recording. Earlier snapshots have different colours by source. Hatching marks gaps in the recording. A tile stays blank until its first snapshot.

Click the map before you use these shortcuts.

| Key | Does |
| --- | --- |
| `Space` / `Shift+Space` | Play forward / backward. Press again to pause. |
| `L` / `J` | Play forward / backward. Press again to go faster. |
| `K` | Pause |
| `←` / `→` | Skip a second of playback |
| `[` / `]` | Slower / faster |
| `H` | Next map mode |
| `G` | Tile grid |
| `B` | Street map |
| `U` | Hide or show the controls |

## Compare two moments

1. Open **Compare two moments**. A divider splits the map.
2. Choose **Left** and drag the timeline to your first date.
3. Choose **Right** and drag to the second date. The left side stays put.
4. Drag the divider across the artwork. Press **Play** to watch the selected side change.

![Amsterdam in August 2025 on the left and December 2026 on the right, with the divider across Starry Night.](images/timelapse/archive-compare.png)

Copy the address from your browser to share both dates. Click **Compare two moments** again to return to one map. You can [try the divider in Kyoto](https://wplace.museum/about).

## Find painters and alliances

Open **Leaderboards** to see who painted most at the time on the map. In a comparison, the board follows whichever side you chose for the timeline.

- Choose **World** to rank **Players**, **Alliances**, **Countries** or **Regions**. Pick **Today**, **Week**, **Month** or **All time**.
- Choose **Nearby** and pick a region to see its players or alliances for that day. Move the map to find other regions.

Check the time above the list. If the museum has no results that far back, choose **Go to the first recording**.

Click an alliance on the board or its headquarters on the map to see its description, member count and pixels painted. Click the headquarters picture to enlarge it, or **Show on map** to visit it. To hide headquarters, open **Map mode** and switch off **Alliance HQs**.

## See where the map changes

Click the map mode button to switch what the map shows:

- **Timelapse:** the map as painted.
- **Activity:** where the map changes most.
- **Contested:** pixels painted over again and again.

For **Activity** and **Contested**, pick a **Window** of **24 h**, **7 d**, **30 d** or **All**, and set their **Opacity**.

![The same area in Contested mode, with the map mode menu showing Timelapse, Activity and Contested, Window set to All, and Opacity.](images/timelapse/archive-contested.png)

## Change the view

Open **Layers** to choose what to show on the map.

- **Street map** and **Tile grid** show what's under the art and where Wplace's tiles end.
- **Regions** draws city boundaries. Zoom in to see numbered Wplace regions. Adjust **Region opacity** to see more of the artwork.
- **Event areas** marks Territory Weekend, Christmas villages and the community record attempt on 26 December 2026. Move the timeline to the event and click a badge to fly there.
- **Flash changes** shows where people paint during playback. Each changed pixel turns white, then fades to its new colour.
- **Greyscale map** leaves only the art in colour.
- **Other archives** includes the snapshots of [Wplace Daily Archives](https://wplace.eralyon.net) by Hugi-R, going back to August 2025 by default. Turn it off to see only the museum’s own recording.
- **Art opacity** lets you fade the art to see the map under it.
- **Theme** changes the colours. Pick **Day**, **Night**, or **Auto** to follow your device.

The controls use **Pixel** by default. Choose **Layers** → **Style** → **Classic** for rounded controls. The archive remembers your style and theme separately in this browser.

## Share or download an area

1. Click **Share or download**, the download arrow at the top right. A selection appears in the middle of the view. Or right-click the map and choose **Share or download this area…** to select one whole tile.
2. Drag the selection to move it, and drag its edges to resize it. Drag anywhere else to move the map, and scroll to zoom. Middle-click the map to centre the selection there. The arrow keys move it, and `Ctrl` or `⌘` with the arrow keys resizes it.
3. In **Share**, choose **Image** for a single time or **Timelapse** for a range. For a timelapse, set **From (UTC)** and **To (UTC)**, then choose **Length** or **Speed**.
   In either **Share** or **Download**, move the timeline to the moment you want and click **Now** beside a date to copy that moment into just that field.
4. **Street map**, under **Overlays**, starts with the setting from **Layers**. Turn it off to share just the artwork. For a timelapse, turn on **Flash changes** to have the link, its preview and the iframe show where people paint.
5. Click **Copy link** to share the view in the full archive. Choose **Copy iframe** to put a timelapse on a website.

## Put a replay on your website

Paste the code from **Copy iframe** into your page's HTML. The embedded player keeps the map fixed on your selection. Viewers can switch themes, play, pause and scrub through the time range you chose. An iframe for an image loops the day leading up to it.

To let visitors move and zoom the map, add `&interactive=true` to the end of the iframe's `src` address. Your page can also control playback, move the timeline, frame an area or add images over the map. The [embedding guide](https://github.com/mia-cx/Caelestis/blob/main/apps/museum/docs/embed.md) includes a working example.

## Save a file

In **Share or download**, switch to **Download**. Your selection, times and **Street map** choice stay in place.

1. Choose **Image** for a PNG or WebP, or **Timelapse** for an APNG, GIF, WebP or MP4. **MP4** appears in browsers that can encode video.
2. Set the **Time**. For a timelapse, choose its **Length** or its **Speed**.
3. Open **Size** to choose how much **Detail** to keep and how far to **Enlarge** the result. Less detail fits a large area in a smaller file: at 1/32, each pixel averages 32 × 32 map pixels. Enlarging keeps the pixels sharp: at 2×, each becomes a 2 × 2 block.
4. For a timelapse, open **Encoding** for the **Frame rate**: up to 50 fps for a GIF, 60 for an APNG or WebP, and 120 for an MP4. An MP4 also has a **Quality** and, in some browsers, a **Codec**. H.264 plays in the most places. Turn off **Loop** to play an APNG, GIF or WebP once. Animated WebP keeps every colour. Turn on **High compression** for a smaller file that takes longer to make.
5. Open **Overlays** to add a **Timestamp** or the **Street map**. If the file is too small to fit the map credit, increase **Enlarge** to enable **Street map**. For a timelapse, **Flash changes** shows where people paint: each changed pixel turns white, then fades to its new colour.
6. Check how long it plays, its dimensions and the estimated file size, then click the download button for your format. **Cancel** stops an export partway.

Timelapses pause for a second on the first frame and five seconds on the last, on top of the length you choose.

The timestamp and credits sit below the artwork. The dimensions shown before download include those extra rows.

For an overlay, choose **Image** and turn off **Street map** and **Timestamp**. The PNG or WebP contains just the artwork.

Link previews and timelapses credit wplace.live for the canvas. Any preview or download that includes the street map credits wplace.live, OpenFreeMap, OpenMapTiles and OpenStreetMap.

![The Download panel beside a selection on the map, with Timelapse and APNG chosen and the estimated size above Download APNG.](images/timelapse/archive-export.png)

Press `Esc` or close the panel to stop selecting.

## Open a download with settings filled in

A link can open **Download** with the area, time, format and options already chosen. Try [a PNG of Amsterdam](https://wplace.museum/?export=1&crop=1051692,673070,1051872,673190&format=png&t=2026-12-20T12:00Z&level=0&scale=3&timestamp=false&street=false&greyscale=false&theme=day). Check the selection and change any settings you like. The file starts downloading only when you click **Download PNG**.

To adapt the link, keep `export=1`. Set `t` to the time in UTC and `crop` to the left, top, right and bottom edges in canvas pixels. The right and bottom edges fall just outside the picture.

For [a timelapse of the same area](https://wplace.museum/?export=1&crop=1051692,673070,1051872,673190&format=gif&t=2026-12-13T12:00Z&end=2026-12-20T12:00Z&seconds=10&fps=12&flash=false&loops=true&level=0&scale=3&timestamp=false&street=false&greyscale=false&theme=day), `t` and `end` set the dates. Change `seconds=10` to choose how long it plays. Add `&reverse=true` to play it backwards.

If a setting is missing or unreadable, the link opens the map. If your browser can't make the requested video, choose another format or codec in **Download**.
