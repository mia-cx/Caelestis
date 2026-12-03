# How a painter's presence moves

The product site's friends chapter moves its painters the way real peers move. This records what
one painter's tab published on Wplace, and the model the site takes from it
(`apps/web/src/lib/story/life.ts`).

## Recording

On 2026-12-03, Mia painted on wplace.live for about 3.5 minutes in a debug Chromium, with the
Caelestis userscript (Tampermonkey) connected to her alliance server with presence on. A CDP script
recorded every `presence-update` frame the tab sent, and nothing the server sent back: 125
viewport updates, 98 draft updates and 5 placements. Viewports are canvas pixels.

| Measure | Result |
| --- | --- |
| Viewport updates while moving | every 300 ms (the publish limit), none while still |
| Viewport aspect | 1.73 (median) |
| Painting view | 32 to 72 pixels wide |
| Browsing view | 1,000 to 4,300 pixels wide |
| Zoom per update | 0.75 or 1.4 at the quartiles, 0.44 to 3 at the extremes |
| Pan speed while moving | 0.35 screens a second (median), 0.66 at the 75th percentile |
| Gestures | 0.3 to 11 s long, with 6 to 24 s pauses between them |
| Draft updates | every 1 s (the publish limit) |
| Pixels added per draft update | 4 (median), 3 to 6 at the quartiles |
| Draft size when placed | 87 to 165 pixels, all placed in one go |
| Time between placements | 16 to 50 s |

A visit runs: arrive zoomed far out, pan, zoom in a step per update to the painting view, then hold
almost still while the draft grows a few pixels a second until it is placed whole. Leaving runs the
other way: zoom out in two or three updates and pan away.

## Model

- A friend's screen publishes every 300 ms and glides to each update with the userscript's curve.
- They arrive 2.5 times out (real painters arrive 40 to 100 times out, which no scene can show),
  pan towards their claim for 1.8 s, then zoom in by 0.75 per update.
- While painting the view holds still, with a small nudge every 7 s.
- Drafts update every second, 3 to 5 pixels at a time, until the claim's work is drafted; the next
  update places it all.
