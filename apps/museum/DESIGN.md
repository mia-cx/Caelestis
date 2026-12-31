# Design

The timelapse is the content: a dense, saturated pixel canvas that changes while you watch.
Everything around it stays neutral and quiet, dark at night and light by day, so the canvas
carries all the colour, and controls read as tools laid over a map, like a web map's.

The page draws the interface; the player draws the canvas and the playback bar (decided in
Caelestis #1288). The player reports what it shows (the view, the layers, the legend, the
credit) and the page draws its controls from that, so keys pressed on the map and the page's
controls never disagree.

## Colour

Two themes, night and day, with the same roles. Night is near-black, where the canvas looks
best. Day serves daylight and light-mode systems: a pale cool grey rather than white, so
white pixels still read against it, with near-white surfaces floating over it. Day is
derived role by role, not inverted. The viewer picks Day, Night or Auto (the default,
following the system's light or dark setting) in the Layers menu; the choice is remembered
in this browser. The page's CSS custom properties (`src/routes/+page.svelte`, as
`light-dark()` pairs picked by `color-scheme`) and the player's palettes
(`tools/wplace-archive/bins/player/src/theme.rs`) hold the same values.

A change of theme fades everything together over 300 ms (`THEME_FADE_MS`), MapLibre's
default style transition: the page's colours, the player's and the street map's style all
ease in and out along the same cubic curve, blended in sRGB as CSS and MapLibre blend, so
no part leads another. The page's colour tokens transition only during the change, so
hovers stay instant. With reduced motion the theme switches at once.

| Role | Night | Day | Used for |
| --- | --- | --- | --- |
| `background` | `#141518` | `#e6e7ea` | Behind the map and through unpainted canvas; the street map's background |
| `surface` | `#1b1c20` | `#fbfbfc` | The control bar, the search field, menus and popups (`surface-glass` adds 5% transparency over the map) |
| `raised` | `#24262b` | `#ecedf0` | A control resting on the surface; the timeline's track; a switch that is off; a segmented control's track |
| `hover` | `#2a2c32` | `#e3e5e9` | A control under the pointer; the highlighted search result or menu item |
| `selected` | `#3a3d46` | `#d3d6dc` | The picked segment of a segmented control; the item picked in a menu |
| `border` | `#2c2e34` | `#d7d9de` | Edges between surfaces |
| `text` | `#e4e4e7` | `#1d1e22` | Primary text and icons; the ring around the picked map mode; the playhead (night's a touch brighter, `#f2f2f2`) |
| `muted` | `#8b8d94` | `#5f626a` | Secondary text: place context, the time, credits, key hints |
| `accent` | `#5fb3a8` | `#2b8075` | The live archive's activity on the timeline; the focused field and focus rings; a switch that is on |

Day's accent is a deeper teal than night's, so focus rings and the timeline's activity keep
their contrast on light surfaces. The museum’s own activity keeps that green accent.
Each historical snapshot gets a thin line in its source's colour on the neutral track,
even when no pixels changed. When several sources share one column, the line splits
vertically. Hovering a segment shows its source and the closest capture time from that
source in the column. Both styles use the same colours. Unwatched spans
take amber hatching or a plain shade when too narrow to hatch.

| Collection | Night activity | Day activity |
| --- | --- | --- |
| Eralyon (Hugi-R) | `#a896e0` | `#745dc4` |
| Samuel Scheit | `#f8d452` | `#987000` |
| Snowpity | `#6abefa` | `#1c71b5` |
| murolem via bczhc | `#fb9299` | `#bd4455` |
| Other credited archive | `muted` | `muted` |

The street map is in colour: OpenFreeMap's Liberty, with green parks, blue water and
coloured roads on its own land colour, so a viewer can read where a piece sits. Liberty has
no dark version, so at night the map derives one as the style loads (`night.ts`): each
colour keeps its hue and takes a lightness by its role. Areas darken in the day's order, so
land sits at the night background's lightness with water and parks just below it; roads
and other lines stay lighter than the land inside their darker casings; text turns light on
dark halos. Pattern fills, which are images, dim instead.

Greyscale map is the accessibility setting for a viewer the colour distracts: OpenFreeMap's
Positron by day and its dark style at night, each with its background set to the theme's
`background`, grey roads and labels quiet enough that only the art has colour. Every one of
these styles shares its sources, sprite and glyphs, so switching theme or greyscale
re-styles the tiles already loaded instead of fetching them again, fading as a change of
theme does.

The heat ramp is the theme's too (`heat::Ramp`, blended in linear light). At night it runs
dark violet to pale yellow, brightening out of the dark; by day the same hues run the other
way, saturated yellow to deep violet, darkening out of the light. Either way the busiest
places stand furthest from the background. Heatmap opacity controls only the ramp.
Where there is no heat, the art stays exactly as painted at the chosen Art opacity.

## Style

Two styles, in either theme: Pixel, the default, and Classic. Pixel is Wplace's game
interface as the Caelestis extension and caelest.is draw it, so a painter coming from either
finds the same controls; Classic is the rounded look below. The viewer picks one in the Layers
menu, next to the theme and independent of it, and it is remembered in this browser
(`timelapse-style`, read in `src/app.html` before the first paint; Pixel when storage is
unavailable). The page sets it as `data-caelestis-style` on its root, which `@caelestis/ui`'s
pixel roles key on, and tells the player, which draws its bar to match. Changing it leaves the
map, the time, playback and any selection as they are. The style changes only the controls:
the map's colours, the timeline's activity, exports and link previews are the same in both.

Pixel reuses the library rather than drawing its own: FalseType and the pixel unit
(`pixel-grid.css`), Wplace's bevelled button (`caelestis-bevel`), ink-framed menus and
panels (`caelestis-surface`, `caelestis-menu`, `caelestis-panel-surface`), fields
(`caelestis-field`), the slider (`caelestis-slider`) and the primary blue (`ThemeDefaults`).
`src/lib/tokens.css` fills the library's theme contract from the roles above, with a button,
its light and shade faces and an ink per theme. Each component keeps its Classic chrome under
`[data-caelestis-style='classic']`, so the two never fight over a property. Wplace's blue
(`#0069ff`) takes the accent's interactive jobs in Pixel: focus rings, switches that are on,
a picked segment, the primary button, progress. The player draws the same: bevelled square
transport buttons (Play the blue one, Reverse pressed in while on), an ink edge over the bar,
an ink-framed track, a square thumb on the playhead, FalseType for the time, the ruler and the
speed, square menus with a flat offset shadow. The page's own line icons stay in both styles:
Pixelarticons has no layers or viewfinder glyph to match them.

## Type

Classic: the system UI font at 14 px for controls and results, 12 px for secondary lines,
11 px for credits and the map modes' names. The time at the playhead is monospace so its
digits don't jitter as it runs. Pixel: FalseType at 12 px throughout, one canvas pixel to a
CSS pixel; its digits share one width, so the time holds still too. The sizes are tokens
(`--size`, `--size-small`, `--size-tiny`, with `--font` and `--mono`).

## Shape and depth

Classic: 8 px corners on floating surfaces, 6 px on controls inside them. No shadows: a 1 px
`border` edge separates a surface from the map. Pixel: square corners, 2 px ink frames with
open corners, and Wplace's flat offset shadow under menus and panels. A surface never holds
another surface: inside one, groups are separated by a 1 px `border` divider. Icons are drawn
as plain shapes (triangles, bars, outlined layers) in `text`, so they look the same on every
system; no emoji.

## Layout

The map fills the window above the control bar. Its four corners each hold one thing, 12 px
from the edges.

- **Top left: search.** The search field, at most 340 px wide and clear of the Layers button
  on a phone. Its results open below it, with the GeoNames credit right-aligned above them.
  Coordinates or a pasted map link (Wplace, OpenStreetMap, Google Maps, this app) offer
  "Go to …" as the first result.
- **Top right: Layers.** A 40 px icon button; its menu opens beneath it, right-aligned, and
  holds switches for Street map (B), Tile grid (G), Regions and Event areas. The
  overlays sit apart from the map modes because they apply in every mode: putting them in
  the mode switcher would make them read as part of one mode. "Street map" is the
  OpenStreetMap basemap, named for what people see rather than "basemap".
  Regions colours each Wplace city over the art, with a border wherever the city ID
  changes. Each numbered region covers 4 × 4 tiles. Zoom in to see the numbers. The
  directory loads on first use. Region opacity starts at 55% and affects only this
  overlay. Shared previews, embeds and downloaded files omit the region layer.
  Event areas, on by default and remembered in this browser, marks where an event took
  place while the time on screen falls within it. A 4 px frame runs around the area, outside
  its edge so it covers no art: candy-cane stripes for Christmas, each team's colour at its own
  corner for Territory Weekend, gold stripes and a trophy for the community's record attempt,
  which has 22 areas. These are the only controls with colours of their own, since
  they belong to the event. A badge with the event's icon and name sits above the frame's top
  left corner, or in its visible part when that corner is out of view, and flies to the area.
  Under 64 px wide, the area is its icon alone. In a comparison each side shows its own
  moment's events. The clean view, selecting an area, shared previews, embeds and downloads
  omit them. `src/lib/events.ts` lists the events; Wplace's own have
  their areas and times from its client.
  Flash changes turns pixels white as playback changes them, fading to their new colour over
  half a second, as a download does. Only playing flashes: not scrubbing, a jump, a span
  starting over or a page that comes into view. It is off unless a link turns it on, and the
  address carries it (`flash=true`).
  Greyscale map switches the street map to greys, remembered in this browser and used by
  exports too. Under that, "Other archives" shows older snapshots by default.
  Switching it off starts the timeline at the museum's first recording. The browser
  remembers the choice. A link to an earlier date shows it for that visit. The credit sits
  under it whether or not they play: "Wplace Daily Archives by Hugi-R", each linking to its
  page. Under that, Art
  opacity fades the pixel art itself (a slider with its percentage, 100% by default), so the
  street map or the background shows through it, to see where a piece sits. It lives with
  the overlays because it sets how the layers stack in every mode, as they do, and the
  street map is what it reveals; the heatmap's own Opacity stays with the map modes, since
  it belongs to a heatmap. The viewer's setting is remembered in this browser. Beneath a
  divider, Theme picks Day, Night or Auto as a segmented control. It lives here because it
  is a setting of how the map looks in every mode, like the overlays, and it changes the
  street map's style with everything else; it gets no button of its own, since it is set
  rarely. Under it, Style picks Pixel or Classic ([Style](#style)), for the same reasons.
  Beneath another divider, Event notifications sends a browser notification when a Wplace
  build looks like it prepares an event; it asks for permission when switched on, and a
  click on the notification opens Wplace. Browsers that can't take push notifications,
  such as iOS Safari outside a Home Screen app, don't show it.
  About, GitHub and Sponsor sit together below it so visitors can reach the project
  without adding controls over the artwork. Each opens a new tab to preserve the view.
- **Top right, beneath Layers: the clean view.** A 40 px button (a viewfinder's corners)
  hides every control for an unobstructed view: search, Layers, the map mode, the legend
  and the control bar, whose room the map takes. Only the button stays, faded to 60% until
  hovered or focused, along with the credits for Wplace and any other sources in view.
  Click the button or press U with focus on the map or button to bring everything back.
  It stacks under Layers, as a web map stacks its
  buttons down the right edge, so it doesn't narrow the search field on a phone, and it
  stays put in the clean view, so a second press lands where the first did. The clean view
  lasts for the tab's session, not across visits.
- **Top right, beneath the clean view: Share or download.** A 40 px button (an arrow into a
  tray) that enters the selection mode ([Export](#export)). It acts on the map, as Layers does, so it
  joins that column rather than taking a corner of its own, as a web map stacks its tools;
  the clean view hides it with the rest.
- **Compare two moments**, beneath Share or download, pauses playback and pins a second
  moment on the left. Choose Left or Right to control that side with the timeline. Both
  follow the same camera. Drag the divider or focus it and use the arrow keys. The address
  keeps both times in screen order (`compare` on the left and `t` on the right). Selecting
  a heatmap or starting an export returns to the moment at the playhead.
- **Leaderboards**, beneath Compare, opens [their panel](#leaderboards-and-alliances) (a podium).
  Like every control, it is there from the start, before what it opens has loaded: nothing
  appears later or moves.
- **Top right, last in the column: loading.** While pages load, the throbber
  ([Loading](#loading)) on a small `surface-glass` chip, centred under the last tool, where it never
  meets the search field or covers the map's centre.
- **Bottom left, above playback.** The 40 px **Open in Wplace** link carries the current
  query to `wplace.live`. Its vertical arrows match the button above Settings on Wplace
  and distinguish it from reverse playback. Clean view hides it. Embeds omit it.
- **To the right of Open in Wplace, map mode.** The map's display modes, like a map app's Map / Satellite
  switcher: Timelapse, Activity ("Where the canvas changes most"), Contested ("Pixels
  painted over again and again"). A 64 px tile shows the current mode's look and name.
  Hovering it, clicking it, or pressing → or ↑ on it opens one surface beside it: the
  three modes as preview tiles in a radio group (arrow keys move the choice; the picked one
  has a `text` ring), and while a heatmap shows, a divider and its settings: Window as a
  segmented control (24 h · 7 d · 30 d · All) and Opacity as a slider with its percentage.
  Between the tiles and those settings is a switch for Alliance HQs
  ([Leaderboards and alliances](#leaderboards-and-alliances)), on by default and remembered in this
  browser. It works in every mode and stays in place as a heatmap's settings come and go; it lives
  here rather than under Layers because the pins are part of what the map shows. Below 800 px
  wide the parts stack under the tiles. If the panel would run off the right edge,
  it opens above the row. The previews are static crops of each mode
  (`static/modes/`), rendered from the app. H cycles the mode.
- **Bottom right: reading the map.** A heatmap's legend (what it counts, the heat ramp, its
  values at both ends, and for Contested the day counting began), then the credits beneath
  it. “Canvas from Wplace” links to wplace.live. The street map adds OpenFreeMap,
  OpenMapTiles and OpenStreetMap. Historic snapshots have their own credit line above.
- **The control bar** (76 px, so the timeline's ruler and track are easy to hit) runs along the bottom and holds playback only: reverse,
  play, the speed, the timeline filling the rest, the fit button, and the time at
  the playhead on the right, shortened to `MM-DD HH:MM` where it doesn't fit. Narrower than
  600 px, as on a phone held upright, the bar stacks to 140 px: the time at the right, the
  timeline across the whole width, as phone media players place their scrubber, then a row
  with the fit button at the left and reverse, play and the speed centred. Its buttons are
  40 px, the page's icon buttons' size. Play, the one main action, is round and filled in
  `text` with its icon in `surface`; its triangle points the way it plays, and it pauses
  while playing. Reverse, round beside it, shows two arrows passing each other and turns
  that way round, playing or not: tinted only on hover while off, `raised` with its arrows
  in `accent` while on. J and L play backward and forward, K pauses. Space plays forward
  and Shift+Space backward; pressed again while playing that way, either pauses.
  The speed is a `raised` square showing its short name, archive time per second in the
  largest unit it fills (`1s`, `10m`, `1.5h`, `1d`), as links write it. It opens the
  offered speeds by full name above it, fastest first, and under them a field for any other
  speed from real time to a year a second: a number and a unit, like `2h`, `45m` or `30×`.
  [ and ] step to the next offered speed either way.
- **The timeline** zooms like a video editor's, simple enough for touch. From the top: a
  ruler of UTC ticks (minutes, hours, days or months as the zoom allows), each a short mark
  with its label centred over it; the activity track, centred on the bar in line with the
  buttons and the time; and, only while zoomed in, an overview strip of the whole archive
  below it like a scrollbar, with the visible window marked (drag or tap it to move the
  window). Zooming in moves nothing else. Live activity is an area, its edge smoothed over a
  few pixels and fading towards the track's foot: full behind the playhead, fainter ahead
  of it, so what has played reads at a glance. The playhead is a 2 px line down the track
  from a rounded 12 × 14 px handle on the ruler; a thin
  `muted` line follows the pointer over the track. Drag the playhead or tap the ruler to scrub; drag the track to
  pan; the wheel or a pinch zooms around the pointer, down to an hour. Double-click the
  timeline or press the fit button (two arrows pointing apart, enabled while zoomed in) to
  see the whole archive. On the focused timeline + and − zoom around the playhead and 0
  fits. While playing zoomed in, the window follows the playhead past its edge. The
  live activity re-bins to the window: zoomed in past one bucket per pixel, each bucket is one
  bar, never finer. The rows keep their places whether zoomed or not, so nothing shifts
  under the pointer. While daily snapshots play, the map changes only at them, so the
  playhead and the time sit on the snapshot shown, a scrub lands on the nearest one, and the
  arrow keys step from one to the next.
- **The map menu** opens at the pointer on right-click, a one-finger long press (never a
  pinch or a two-finger drag), or Shift+F10 / the
  Menu key on the focused map (then at the map's centre): Open in Wplace, Copy link to this
  place, Copy coordinates, Share or download this area…. A copy confirms in place ("Link copied")
  before the menu closes. Escape, Tab or a click elsewhere closes it and returns the focus
  to the map.

## Loading

Loading shows a throbber in the canvas's own idiom (`src/lib/Throbber.svelte`): a 3×3 grid
of pixels where pixels get placed one by one clockwise around the ring, each cleared three
turns later, so a short trail chases round. The eight colours are from Wplace's palette, red
through pink; an empty cell is `border`, so the grid reads in both themes. Pixels change
instantly, as a placed pixel does, never easing. It is SVG rects at whole CSS pixels per
grid unit: 14 px on its chip over the map, 56 px in the middle of the map while the player
starts, in place of any text.

It shows only after 200 ms of loading and stays at least 400 ms, so quick loads don't
flash. It is a `role="status"` region named for what loads ("Loading the map", "Loading the
player"), never focusable, and lets the pointer through. With reduced motion it steps every
two-thirds of a second instead of every 110 ms: colours changing in place, nothing moving.

## Leaderboards and alliances

Badges on the map, an alliance's card and the leaderboards are one thing: a badge or a row opens
the card, and the card's Show on map or a region's row flies the map there. All of them show the
moment on screen (`src/lib/rankings/follow.ts`): while the timeline moves they ask at most every
150 ms and one question at a time, quick answers swap in place, and an answer that nothing
confirms for half a second gives way to the throbber. Going back before an answer was recorded
drops it at once. Badges say since when each stands, so going back takes away only the later ones.

- **A badge** is Wplace's own mark for a headquarters: the picture at 32 px in a `#615dff` frame,
  with a stepped pointer whose tip is the exact spot. It keeps its size at every zoom and looks the
  same in both styles and themes, since it belongs to the map. An alliance without a picture gets
  the pattern Wplace draws from the same seed. Pointing at one, focusing it, or opening its card
  shows a label above it, dark in both themes as Wplace's is: the name and "HQ".
- **At every zoom, the most painted first.** Badges show from the whole world in. Where they
  would overlap, the alliance that painted most keeps its place, then one with a picture, then the
  older one. Each badge has one zoom from which it fits, so panning never reshuffles them and
  zooming in only adds. Wherever one has no room another is near, so every part of the world that
  has headquarters shows some. Out from zoom 8 each keeps more room, about twice as much for the
  whole world: 50 to 90 are in view at any zoom, a few on each continent rather than a carpet.
  Wplace shows none when zoomed out, so this is the museum's own choice.
- **The crowded rest** shows from zoom 7, as 10 px blue squares on their spots with the same label
  and card. Further out they would be hundreds, so there they are left out. A square whose spot
  lies under a badge waits until zooming in makes room, so whatever shows can be pressed.
- **The map repeats** east and west when it is narrower than the window, and the badges with it.
- **Gestures stay the map's**: a drag, pinch, wheel or long press that starts on a badge works as
  on the map around it, and only a press that doesn't move opens the card. The badges are one Tab
  stop; the arrow keys go to the next badge that way.
- **Turned off** with the switch beside the map modes.
- **Left out** of the clean view, selecting an area, shared previews, embeds and downloads. In a
  comparison each side shows its own moment's, and a badge opens the card as of its side.
- **The panel** is 320 px wide beside the tools, clear of the credits. On a phone it is a sheet
  along the bottom, always as tall, under the tools' column. Opening it ends a selection, and
  selecting closes it. World or Nearby heads it as a segmented control. World ranks Players,
  Alliances, Countries or Regions, for Today, Week, Month or All time. A line above the list says
  what the numbers count and when they were recorded.
- **Nearby** lists the 24 numbered regions nearest the middle of the map, by name. Picking one
  ranks its players and alliances that day, with a button back to the list, and it stays open while
  the map moves. The list follows the map once it rests, but never while someone points at it or
  moves through it with the keyboard. The region picked or pointed at has a frame on the map, at
  least 14 px wide so it can be found from far out.
- **Flying** from the panel frames the place in the part of the map the panel leaves free.
- **The card** takes the leaderboard's place, with a button back to it, or opens alone from a
  badge. Show on map flies to the badge's spot.
- **The headquarters** is a canvas of the alliance's own, apart from the world map. The card crops
  it to what was painted, on a grey (`#c9ccd3`) that both black and white ink show on in either
  theme, and enlarges it only by whole steps, up to 8×, so its pixels stay square and sharp.
  Pressing it shows it as large as the window (up to 24×); pressing one larger than the window
  shows it pixel for pixel, to scroll around in. Escape, the close button or a press beside it
  goes back; moving through time changes the picture and leaves it open where it was. Without anything painted there is no picture.
- **Flags** come from one sheet in Wplace's country order (`scripts/build-flags.ts`), since
  Windows has no flag emoji.

## Export

Decided in Caelestis #1292; the player's wasm does the work (`bins/player/src/export`).

- **Selecting.** The Share or download button enters a selection mode with the middle half
  of the view selected; "Share or download this area…" enters it with the tile under the
  pointer selected.
  The button again, the panel's close button, or Escape leaves it, cancelling an export
  under way. Dragging the selection moves it, snapped to canvas pixels, and its eight handles
  resize it; its size in pixels sits above its top left. Dragging outside it pans the map, and
  the wheel zooms the map over the selection too. The middle button centres the selection on
  the pointer, and holding it keeps it there as the pointer moves. Focused, arrow
  keys move it a screen pixel's worth (Shift: ten) and Ctrl or ⌘ with them moves its right
  or bottom edge. Outside it the map dims towards `background`.
- **The panel** is one surface beside the selection: to its right, else its left, else at
  the window's right edge, and never past the window when the selection is; on a phone a
  sheet along the bottom. Taller than the map leaves room for, its settings scroll. It heads with Share or Download as a segmented control, Share
  picked, beside its close button. Both modes keep the selection, time and Street map choice, so
  switching loses nothing. Its groups are divided by rules.
- **Share** asks only what a link needs: Image or Timelapse, then the time, or From, To and
  the pace (Timing as Length in seconds or Speed as times real time), Flash changes for a timelapse, and
  Street map. It names
  and arranges them as Download does, in its Time and Overlays sections, and says how long a
  timelapse plays. Copy link (the main
  action) and Copy iframe give the selection framed whole, and the timelapse's range and pace
  as a span ([Links](#links)), or the moment (the iframe loops the day up to it). Each
  confirms in place ("Link copied"). Copying a link also asks for its preview image, so
  it's rendered before a site fetches it. Share shows no file settings and never plans a
  file.
- **Download** makes a file: Image or Timelapse, then PNG or WebP, or APNG, GIF, animated WebP or
  MP4. Its settings sit in collapsible sections, each a heading that shows what it holds while
  closed ("Dec 23 – Dec 24 · 4 s", "Full · 2×"), so a setting never hides. Time starts open, the
  rest closed; opening one never moves its heading.
  - **Time**: the same time and pace as Share.
  - **Size**: Detail, from Full down to `1/2ⁿ` of it along each side, and Enlarge, from None to 8×,
    each choice with the size it gives. A tooltip explains each: it shows while the pointer is
    over the name or the tooltip, while the "?" beside it has focus, and on a tap. It opens beside
    the panel, so it covers no setting; on a phone, above the name.
  - **Encoding**, for a timelapse: Frame rate, then what the format takes. An APNG, GIF or WebP has
    Loop, on by default, and a WebP High compression, which takes about four times as long. An MP4
    has Codec, when the browser encodes more than one of H.264, H.265 and AV1, and Quality, from
    Low to Highest, its default.
  - **Overlays**: Timestamp, off by default, and, as Share, Flash changes for a timelapse and
    Street map, both starting from what the player shows.
  The footer shows how long a timelapse plays with its pauses, its frame count and the output's
  dimensions, then "Download PNG" (the format named); while it runs, a progress bar, "Frame n of
  m" and Cancel, and Share is unavailable until it ends. The file's size joins the dimensions once
  the player has measured it, and leaves as soon as a setting changes. The choices on top and the
  footer stay in sight while the settings scroll between them; in a window under 640 px tall the
  whole panel scrolls.
  A link can open the panel here with every setting filled in ([Links](#links)). A setting that
  this browser, area or format can't have gets one line under it, and its section starts open. A
  size or frame rate falls back to the nearest on offer. A format or codec never does: none is
  picked and Download waits for a choice.
- **Times** are in UTC. Each field sits under its label with a Now button beside it.
  Now copies the second shown at the playhead into that field alone. Links, embeds and
  downloads keep that second at both ends of a replay. Scrubbing leaves the
  chosen times in place. Links play a reversed range forward. Download requires the
  end to come after the start.
- **A pace** below 0.1 seconds or 1× real time, or one that isn't a number, isn't taken:
  the field shows the last usable one again.
- **Defaults** follow what the player shows. The selection starts at the playhead's moment
  with the timeline's visible range, the current zoom's level and the player's Street map
  setting. A timelapse starts at 10 seconds and 30 fps. Download disables Street map
  when the map is too large to draw or too narrow for the credit. Share keeps the choice,
  as does a download at a size that fits.
- **Choices left open by #1292:** the frame rates run from 5 fps to the fastest the format plays
  as written: 50 for a GIF, whose frames browsers slow below 2 hundredths of a second, 60 for an
  APNG or WebP, and 120 for an MP4. Changing to a slower format picks its fastest. The timing
  modes are #1292's ("this long" or "this many times faster"); a count of frames is the
  length times the frame rate. Timelapses hold the first distinct frame for at
  least one second and the last for at least five, as link previews do. The holds add to the
  chosen length. GIFs use up to 256 colours per frame; animated WebPs keep every colour. A lossy
  WebP isn't offered: pixel art takes it two to three times the bytes. The browser encodes MP4s,
  so the format shows only where it can. They stop at 4096 × 2304 and start at 2×, because video keeps one colour per 2 × 2 pixels and dithering blurs at 1×.
  Unpainted canvas takes the theme's `background`, as video has no transparency. The
  filename includes the selection's centre and the moment or range, as in
  `wplace-48.8566N-2.3522E-2026-12-10T1430Z.png`.
- **Flash changes** turns each pixel white as it changes, then fades it to its new colour over
  half a second, fast at first, at any frame rate. The first frame and each archive's own first
  capture don't flash, and half a second is added at the end so the last frame is the art
  itself. An erased pixel fades out over a street map or in an MP4; elsewhere it flashes and
  goes, as translucent pixels make those files many times larger. A GIF fades in fewer steps
  when its 256 colours run short, so the finished art stays exact. Zoomed out, only changes
  that show flash (32 of 255 in a channel, weighted by opacity, or 16 of opacity), which leaves
  out the archive's compression.
- **Still images without streets** have no credit banner. With Timestamp off, the whole
  selection is available as an overlay.
- **The footer** adds rows below the full selection after scaling. Download includes those
  rows in the file dimensions. The optional timestamp comes first, in a white 14 px pixel
  font on the night `background` (7 px on narrow images). Timelapses and images with streets
  credit wplace.live, followed by the map providers when streets appear. The banner uses
  `muted` on `surface` and wraps to fit the width. Narrow exports try 10 px type with up to
  15% horizontal compression. The banner drops out if even wplace.live alone cannot fit.

## Links

The address bar follows the view, as a link to it: `?lat=…&lng=…&zoom=…&t=…`, with `t` left
out at the newest moment and `speed` only when it isn't the default (`src/lib/permalink.ts`).
A link opens paused, on its view and moment, without a flight. The address keeps the
second shown at the playhead, so refreshing or copying it preserves that moment.

A link may name a span instead of a moment: `t` starts it, and either `end` (a time, as `t`)
or `span` (a length added to `t`: `24h`, `3d`, `90m`) ends it; given both, `end` wins.
Without `t` there is no span. Its pace is `speed` or `duration`, how long the span plays
(`15s`); with neither, six hours a second, sped up to fit in 30 seconds when the span is
longer than that takes (a day plays in 4 s, a month in 30). New replay links show both
UTC dates as `t` and `end`, including seconds and milliseconds when needed. They include the pace only
when it differs from the default. The app opens a span
at `t`, at its speed; embeds and link previews play it. While the viewer leaves it untouched,
the address keeps the span; playing, seeking, changing the speed or moving the view turns it
back into a link to the moment. A link whose moment falls before the live archive's start
opens with the historic daily snapshots shown.

With `export=1` and an exact area (`crop`), a link opens Download with its settings filled in
(`src/lib/export-link.ts` lists the keys). The map frames the area beside the panel, paused at
the download's first moment. Nothing downloads until the visitor presses Download. The page takes
the link's theme and greyscale, which the file uses, and returns to the visitor's own when the
panel closes; neither is remembered. The address keeps the link until then, so reloading fills
the panel in again. If any value can't be read, the link opens the map as an ordinary one.
Its preview is that of the same link without these keys.

The archive homepage shares a 1200×630 PNG of the Wplace canvas in Kyoto on 28 August
2025 at 23:00 UTC. A soft blur lets the city's colours show through while keeping the
pixel moon and left-aligned headline distinct. The preview of a place, moment or replay
renders a 1920×1080 map at the link's zoom. By default (`street=true`), OpenFreeMap
tiles show through unpainted areas. The preview draws its streets, background and credits in
the night theme, or in the day theme with `theme=day`, without labels, icons or relief.
The address and copied links follow the theme on screen, and opening one never changes the
viewer's own theme. A 48 px strip below the view credits wplace.live and
the street map providers, bringing the file to 1920×1128. Turning Street map off adds
`street=false` and leaves only the canvas credit. Flash changes adds `flash=true`: the page,
the embed and the animated preview flash what plays, except on a page whose viewer prefers
reduced motion, though the links they pass on keep it. Links to a moment leave it out. If tiles fail to load,
the Worker returns the artwork without caching it so the next request can retry.
Copy link fits a selection to that preview, independent of the sender's screen.
Copy iframe fits it to the map above the player's controls. Both round the centre
before fitting the area and round zoom down to keep every edge inside the frame.
Ordinary map links retain the map's zoom.

Animated WebP previews hold the first distinct frame for at least one second and
the last for at least five seconds. The frames in between keep the shared pace.
Discord and Open Graph get the full HD animation up to 16 MiB. Larger files
fall back to the last frame. Flashes can double a preview's size, so they stop once it
reaches half of that, and the rest of the span plays without them. A span that plays longer
than three minutes previews without them, as each frame would outlast a flash. X always gets that frame as a separate still.
Discord shows the archive name above the place and time, then the image and the
link button. When any frame predates live recording, a line below the image credits
Wplace Daily Archives by Hugi-R. The snapshot credit stays out of the image and downloads.

## About

The map at `/` and the introduction at `/about` are the two pages in the sitemap.
Both name wplace.museum as their preferred host. The map's first keyboard link opens
the introduction and also works without JavaScript. The same link is in the map menu.
Shared views keep their own preview URL, image and time range.

The introduction opens on the museum gardens at dusk. **Visit the museum** leads
straight to the map. As you scroll towards Kyoto, the foreground garden moves
with the page. The path scrolls a little slower, sliding under the steps.
The museum, title and button move together farther back, followed by the
skyline, clouds and sky. Each layer keeps its shape throughout the scroll.
A CSS scroll timeline moves the perspective origin down the header
so the more distant layers move more slowly. Each layer fades to its night
colours over the first 55% of the scroll. Reduced motion and browsers without
scroll timelines keep the scene still at dusk.

The [layered scene](../../brand/museum/Entrance.aseprite) uses Wplace's 63 paints
at their game indices, with transparency at 63. Export these groups from both
frames as lossless WebPs. Keep the 960 × 500 canvas intact so the layers align.

| File suffix | Aseprite layers |
| --- | --- |
| sky | Sky and Stars |
| clouds | Clouds |
| city | City |
| terrace | Terrace |
| hall | Wings through Visitors, including the gardens beside the steps |
| garden | Foreground |

Export the two FalseType words and the gallery ornaments separately so the
title can stack on phones with the dot after Wplace. For the share image,
show both words at dusk, crop to 600 × 315 at (180, 168) and double with
nearest neighbour scaling.

The gallery compares the same spot in Kyoto in August 2025 and April 2026.
Both pictures use OpenFreeMap's daytime Liberty map so black lettering stays
legible in either theme. The art and streets share the same 760 × 400 canvas
rectangle starting at (1795932, 810860). The map credits sit below the frame.
The comparison link opens the streets in the visitor's preferred player theme.
The divider works across the whole picture. In the player,
only its handle and line take the drag, so a drag anywhere else pans both sides.
The page ships both pictures and their credits in the initial HTML. The About page
uses the first person singular for the person who runs and pays for the museum. GitHub and
the pink Sponsor button follow the annual domain fee and a dated estimate of storage
at R2 Standard rates. The footer describes
the museum's own recording and links to each archive in the collection. The player
credits the source of the historical snapshots on screen. The page loads the player
only when someone visits the museum or opens the Kyoto comparison on the map.

## Embed

`/embed` takes the same links and loops the span at that view, in an iframe on any site
(`frame-ancestors *`): a link's span, the day up to a lone moment, or without either the last
day published, with the historic snapshots shown when it starts before the live archive.
`/oembed` zooms out as far as a site narrows the frame, so the same area stays in it. The map
fills the frame above a 44 px strip with play or pause, a scrubber filled to the playhead
in `accent`, the time (`MM-DD HH:MM` below 440 px) and a theme switch. The switch shows a
sun by day and a moon at night and saves the choice in the app's theme preference. The strip
follows the app's remembered style and offers no switch for it: in Pixel, Play is Wplace's
blue button, the theme switch a bevelled one, and the scrubber Wplace's slider.

The view stays where the author framed it. An inert wrapper keeps focus and gestures off
the canvas so wheel and touch scrolling pass through to the host page. The corner links
to Wplace and, when visible, the street map providers. Replays that include historic
snapshots name their source below the scrubber. The credit follows each snapshot and
stays visible through the live portion of the loop.
A tap on the map or Space
plays or pauses. Playback pauses when less than a
quarter of the frame is visible and starts paused with reduced motion. At the end of the
span it holds for 1.5 s before starting over. `/oembed` answers app and embed links with
that iframe, so a CMS embeds a pasted link.

A page can do more with an embed when its link says so ([docs/embed.md](docs/embed.md)).
`interactive=true` lets the viewer move the map. Scrolling stays the page's: the wheel zooms
with Ctrl or ⌘, and touch moves the map with two fingers. Two 32 px buttons at the top right
zoom too. `controls=false` leaves out the strip and those buttons for a page that draws its
own; the snapshots' credit then moves above the map's. The page controls playback with
messages, so dragging a playhead of its own moves the map live. It can lay images over the
map. Those sit on a canvas of the page's above the player's, because only the camera moves
them: playback redraws nothing, and the player needs no texture for them.

Without a view in the link, the map opens on the visitor's country, framed whole, so the art
is visible from the first frame. The Worker's `/start` answers the country's area from
Cloudflare's placement of the IP address (`scripts/build-countries.ts` builds the table from
Natural Earth); nothing finer than the country is used. When it can't tell, the map opens on
the whole world.
