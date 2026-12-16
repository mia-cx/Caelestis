# Wplace archive landing page

The [archive page](https://caelest.is/archive/) is for painters who want to see an earlier version of the map or make a timelapse after they finished painting. The next step is to [open the player](https://archive.caelest.is/). The [alliance page](https://caelest.is/alliances/) already covers tracking a template on a server.

## Search language

On 16 December 2026, English Google autocomplete suggested “wplace archive map” for “wplace archive” and “wplace timelapse maker” for “wplace timelapse”. Bing's RSS search returned the same results for all three queries “wplace archive”, “wplace timelapse” and “wplace timelapse maker”. That sample can't distinguish demand for the three phrases. Search Console clicks, search volume and conversion rates are unknown.

[WPlace Archive](https://wplace.samuelscheit.com/) leads with exploring the world map. [Wplace Daily Archives](https://wplace.eralyon.net/) leads with daily coverage. Show what a painter can do with a spot on that map. Give them a real replay they can control, then a way to make their own.

## Astra copy

**Title** · Wplace archive and timelapse maker · Caelestis

**Description** · Make a Wplace timelapse even if you never hit record. Search for a place or paste a Wplace link, rewind the map and save a GIF.

### Rewind your corner of Wplace

You can make a Wplace timelapse even if you never hit record. Paste a Wplace link into the Caelestis archive or search for your town.

**Open the archive**

### Find a painting that’s gone

Drag the timeline back until you see it again. Pause there to save a PNG, or send a friend a link to that spot in time.

### Turn a week of painting into a GIF

Choose **Export** and draw a box around your art. Pick **Animation**, then **GIF**. Set the dates a week apart and the length to ten seconds.

## Review criteria

Only pages with a working live archive player qualify. A screenshot can document the real interface. A mock player, a simulated export or a made-up estimate disqualifies a draft.

Score each implementation from 1 to 5 on each of the following. A 5 means the page demonstrates the claim or the check passes in the rendered experience. A 3 means the visitor can finish the task with friction. A 1 means the page misleads or blocks them.

| Criterion | What to check |
| --- | --- |
| Intent | Does the opening tell a painter what they can recover or make? |
| Accuracy | Can the released player do it without a prior recording, install or server? |
| Voice | Would a painter say it this way? Does each line earn its space? |
| Evidence | Can the visitor see a meaningful change in real archived art? |
| Action | Does the main link take the visitor to the right place in the player? |
| Identity | Does the composition fit the archive and keep the Caelestis moon? |
| Usability | Do small screens, keyboard input and reduced motion work? |
| Discovery | Can a crawler reach the page, read the answer and find its canonical URL in the sitemap? |

## Recommendation

Use [Astra’s copy](https://github.com/mia-cx/Caelestis/commit/a7e92c92) in [Neon’s Kyoto layout](https://github.com/mia-cx/Caelestis/commit/c56eab7a). Take the page-specific share image support from [Opus’s Tokyo page](https://github.com/mia-cx/Caelestis/commit/90904958) and show the same Kyoto view the player opens on.

These are editorial judgments from 16 December 2026. They measure fit with the brief. Search traffic and conversion remain unknown.

| Criterion | Astra | Neon | Opus |
| --- | ---: | ---: | ---: |
| Intent | 5 | 5 | 4 |
| Accuracy | 5 | 5 | 3 |
| Voice | 5 | 3 | 4 |
| Evidence | 4 | 4 | 5 |
| Action | 5 | 5 | 4 |
| Identity | 5 | 5 | 5 |
| Usability | 4 | 4 | 4 |
| Discovery | 5 | 5 | 5 |
| **Total out of 40** | **38** | **36** | **34** |

- **Astra** answers the question a painter might think rules them out. Can I make a timelapse if I never recorded one? At 390 px wide the map starts 391 px down the page, compared with 487 px for Neon.
- **Neon** gives painters the whole player, including search and export. The introduction and the two sections below the player cover much of the same ground. Both Kyoto versions open paused, so visitors have to press play to see the changes. Keyboard playback worked after focusing the map, but the player can trap Tab on its canvas.
- **Opus** shows the strongest story. The Tokyo flag changes in a specific half hour a visitor can replay. The introduction promises freshness within a few minutes, which the archive’s publication schedule cannot guarantee. The embed offers playback and scrubbing. Search and export require opening the full player. The embed is available on staging and needs a timelapse release before a production rollout.

### Checks

The local builds used a single real staging player in Chromium. A Kyoto export from 28 August to 4 September 2025 at 23:00 UTC produced a ten-second GIF with eight distinct frames. The Tokyo example switched the same iframe to 14:00 UTC on 16 December 2026 and played from there. The paste field rejected a city name and requested a link or coordinates.

Each production build included one H1, the copy in the initial HTML, a homepage link and a sitemap entry matching the canonical URL. Indexing and real-device Safari behaviour remain unverified.
