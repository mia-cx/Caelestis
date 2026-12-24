# Embedding the player

`https://wplace.museum/embed` plays a stretch of the map's history in an iframe on any site. Copy
one from the player with Share or download, or write the link yourself.

## The link

`/embed?lat=48.8566&lng=2.3522&zoom=13&t=2026-12-12T00:00Z&end=2026-12-20T00:00Z`

| Key | What it does |
| --- | --- |
| `lat`, `lng`, `zoom` | Where the map looks |
| `t`, with `end` or `span` | What it loops; the day up to `t` with neither, the last day without `t` |
| `speed` or `duration` | The pace, as `6h` a second or `15s` in all |
| `street=false` | Leaves out the street map |
| `interactive=true` | Lets the viewer move and zoom the map |
| `controls=false` | Leaves out the strip and zoom buttons, for a page that draws its own |

In an interactive embed, scrolling still belongs to the page around it. A mouse drags the map, and
the wheel zooms it with Ctrl or ⌘; two fingers move and zoom it on a touch screen. With the map
focused, the arrow keys move it and + and − zoom.

## Controlling it from the page

The page and the embed talk over `postMessage`. `@caelestis/shared/museum-embed` holds the types,
the checks and a connection for the page's side:

```ts
import { connectMuseumEmbed } from '@caelestis/shared/museum-embed'

const embed = connectMuseumEmbed(iframe, {
  onReady() {
    embed.send({ type: 'overlay', images: [{ x: 1_037_000, y: 704_000, png }] })
    embed.send({ type: 'fit', x: [1_037_000, 1_038_000], y: [704_000, 705_000] })
  },
  onState(state) {
    if (!dragging && !state.scrubbing) playhead = state.time
  },
})
```

Embed `https://wplace.museum`, without `www`, which redirects: the connection talks only to the origin
in the iframe's `src`.

[`embed-host.html`](embed-host.html) is a whole page doing this, with a slider for a playhead.

Times are Unix milliseconds, speeds archive milliseconds per second of viewing, and positions
pixels on Wplace's canvas.

### What the page sends

| Message | What it does |
| --- | --- |
| `hello` | Connects; `connectMuseumEmbed` sends it until the embed answers |
| `play`, `pause` | |
| `seek` `time` | Jumps there and plays on if it was playing |
| `scrub` `phase` | A drag of the playhead: `start`, `move` with a `time`, then `end` or `cancel` |
| `speed` `speed` | |
| `span` `start`, `end?` | Loops that stretch from its start; to the newest moment without `end` |
| `theme` `theme` | `day`, `night`, or `auto` for the viewer's system. The browser doesn't remember it. This one also works before `ready` |
| `view` `lat`, `lng`, `zoom`, `animate?` | Looks there |
| `fit` `x`, `y`, `animate?` | Frames those canvas pixels, and keeps them framed as the iframe changes size until the view moves |
| `overlay` `images` | Lays PNGs over the map, each with its top left pixel at `x`, `y`. Replaces those before |
| `overlay-opacity` `opacity` | How opaque they are together, 0 to 1 |

A drag holds playback. `end` plays on if it was playing before the drag; send `pause` first to stay
there. `cancel` returns to the moment and playback the drag began with. Send every move as it
happens: the player draws the latest one each frame.

The map never zooms out past the canvas filling the frame's height. In a frame taller than it is wide,
`fit` therefore shows only the middle of an area wider than width ÷ height of the canvas, such as one
that spans continents.

An overlay holds up to 1024 images, 64 MB of PNG in all, each at most 4096 pixels a side. Send large
templates cut into tiles. Images are decoded as they come into view.

### What the embed sends

| Message | What it says |
| --- | --- |
| `ready` | The map shows and takes messages |
| `state` | `time`, `playing`, `scrubbing`, `speed`, `span`, `range`, `view`, at most about 30 times a second while something changes |
| `error` `code`, `message` | `player`: it stopped. `overlay`: an image couldn't be drawn. `message`: it didn't understand one. `version`: the page speaks another version. The text is for developers |

`playing` stays true while a drag or being off screen holds playback. `range` runs from the first
moment there is to the newest; it grows shortly after `ready`, as older snapshots join.

Older snapshots play with their source's credit on the map, whether or not the strip shows.

### Who it listens to

The embed takes messages only from the page framing it, and only once that page has said `hello`. It
answers only that page's origin, so a page without one (a sandboxed frame or a local file) can't
control it. It checks every field of every message, takes images as PNG data and never as links, and
says nothing to a page that doesn't greet it.
