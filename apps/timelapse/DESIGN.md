# Design

The timelapse is the content: a dense, saturated pixel canvas that changes while you watch.
Everything around it stays dark, neutral and quiet so the canvas carries all the colour, and
controls read as tools laid over a map, like a web map's.

## Colour

One dark appearance; the canvas looks best against near-black. The page's CSS custom
properties (`src/routes/+page.svelte`) and the player's control bar constants
(`tools/wplace-archive/bins/player/src/app.rs`) hold the same values.

| Role | Value | Used for |
| --- | --- | --- |
| `background` | `#141518` | Behind the map and through unpainted canvas |
| `surface` | `#1b1c20` | The control bar, the search field, menus and popups (`surface-glass` adds 5% transparency over the map) |
| `raised` | `#24262b` | A control resting on the surface; the timeline's track |
| `hover` | `#2a2c32` | A control under the pointer; the highlighted search result |
| `selected` | `#3a3d46` | A toggle that is on (a heatmap, the grid); the item picked in a menu |
| `border` | `#2c2e34` | Edges between surfaces |
| `text` | `#e4e4e7` | Primary text and icons |
| `muted` | `#8b8d94` | Secondary text: place context, the time, credits |
| `accent` | `#5fb3a8` | The live archive's activity on the timeline; the focused field |

A credited archive (Wplace Daily Archives) takes a violet pair on the timeline (`#2b2828`
track, `#a896e0` activity) so its span reads apart from the live archive's.

## Type

The system UI font at 14 px for controls and results, 12 px for secondary lines, 11 px for
credits. The time at the playhead is monospace so its digits don't jitter as it runs.

## Shape and depth

8 px corners on floating surfaces, 6 px on controls inside them. No shadows: a 1 px `border`
edge separates a surface from the map. Icons are drawn as plain shapes (triangles, bars) in
`text`, so they look the same on every system; no emoji.

## Layout

- The search field floats at the top left, 12 px from the edges, at most 340 px wide. Its
  results open below it, with the GeoNames credit right-aligned above them.
- The control bar runs along the bottom: play backward, play forward, the speed, a toggle per
  heatmap (Activity, Contested; at most one on, its opacity slider and window picker beside
  it while it shows) and the tile grid toggle, then the
  timeline filling the rest, and the time at the playhead on the right.
- A heatmap's legend floats at the map's bottom right, 12 px from the edges: what it counts,
  the heat ramp, and its values at both ends. The heat ramp runs dark violet to pale yellow
  (`heat::RAMP` in the player) over the timelapse dimmed towards `background`.
