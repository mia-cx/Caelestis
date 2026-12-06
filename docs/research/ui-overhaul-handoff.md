# UI overhaul handoff, 6 December 2026

This is where the Caelestis interface overhaul stands. It's written for a session on Mia's Mac (Pegasus) that picks the work up from here. From now on, prototypes are built **in the real userscript**, injected into a debug Chromium on live wplace.live. The standalone mock pages described below were the first round; nobody extends them any more.

## The two wayfinder maps

- [Overhaul the Caelestis interface](https://github.com/mia-cx/Caelestis/issues/1205) is the parent map. Its destination: a spec for a Caelestis interface with a clear hierarchy, broken into build issues. It covers where each piece of information and each action lives, one visual system across every surface, and edit layout as the base.
- [Arrange Caelestis and Wplace controls with edit layout](https://github.com/mia-cx/Caelestis/issues/1195) is its first part. Every decision ticket on it is closed. Its "Not yet specified" section lists what the build still has to settle.

Read both map bodies first. Each lists its decisions with a one-line gist and a link to the ticket that holds the detail.

Open tickets on the overhaul map:

| Ticket | State |
| --- | --- |
| [Prototype settings as pages and as accordions](https://github.com/mia-cx/Caelestis/issues/1210) | Mia hasn't picked yet. Since the review, the mock is a single surface with no cards and one alignment column per level, Accessibility and Performance are top-level pages, and the panel resizes. |
| [Prototype the panel as a stage with its own rail](https://github.com/mia-cx/Caelestis/issues/1211) | Not started. A mock version was cancelled. Build it in the real userscript. |

The problem Mia named: "it's just unclear in terms of hierarchy. everything lives in the button rail right now. just incoherent".

## Decisions so far

Words are defined in [`CONTEXT.md`](../../CONTEXT.md): layout, active layout, stage, default layout, edit layout, dock, row, floating, overflow menu, control, widget, size, locked, hidden.

**Edit layout**
- Edit layout opens from a button in the Caelestis panel, not from a dedicated control on the map stage, at least by default. It covers every control and widget on screen, Wplace's own included. While it's open, the normal interface stops responding, the map dims, and the docks show.
- The default layout leaves Wplace exactly as Wplace draws it and only adds Caelestis items.
- Each stage has eight docks (four corners and four edge centres) plus floating. Every dock can hold more than one row.
- **Dock rules, from Mia's review of the prototype:**
  - A corner takes the length its longest row needs.
  - It overflows only when it and the opposite corner on the same edge don't both fit. Then each keeps at least half the edge, minus one reserved slot for the edge-centre dock when that dock has items.
  - A corner that overflowed takes back whatever is left unused, the top corner first.
  - While either corner on an edge overflows, the centre dock keeps exactly one slot: its overflow button, or its only item.
  - An edge-centre dock slides aside to stay clear of the corners.
- Each dock has one overflow menu. Its button is a pixelarticons caret pointing away from the dock: down at the top, up at the bottom, left on the right edge, right on the left edge.
- Sizes are small, medium and large: Wplace's 32, 40 and 56px buttons. Widgets get only the sizes that fit their content.
- In edit layout, a plain drag moves an item and the others make way, and a tap opens a toolbar beside the dock with S/M/L and Hide. Floating items keep their distance from the nearest corner and snap to the gap of Wplace's current UI: 8px in the pixel UI, 12px in the classic one.
- Every Wplace control can move, resize and hide, except that Paint moves but never hides. The palette and the paint drawer aren't layout items; they open above Paint wherever it is.
- The Caelestis button never hides. Every other on-map control is optional.
- Each Caelestis control or widget declares its own default: a spot in a dock (added at the end of that row) or hidden. Saved layouts adopt new items by that default. A Wplace control that Caelestis doesn't know yet appears where Wplace puts it.
- Layouts:
  - Unlimited layouts, one active, switched from the Caelestis menu. The active layout is per device and never syncs.
  - The format is versioned and stores only what differs from the default layout. Items that no longer exist are skipped on load.
  - The extension syncs through `storage.sync`: one key per layout plus an index, up to 50 synced layouts. Any beyond that stay local, marked "Not synced". Layouts are saved when edit layout closes, not on every drag.
  - Both builds export a `.caelestis-layout.json` file. Import always adds a new layout and never overwrites one.
- Wplace's profile panel is a stage with one dock: a row below Wplace's own content, for widgets such as the level calculator. Wplace's own controls inside that panel can only be hidden or reordered in place.
- A panel opens on the side of the control that opened it.

**The panel**
- The panel's home is the **template tree**. Settings and Appearance are reached by buttons.
- The panel has its own **button rail** along the edge that touches the screen. On that rail, **Settings** and **Appearance** sit at the very bottom, then a separator, then a dock of controls and toggles.
  - In the mock, colour mode, mismatch markers, other painters and claims started there.
  - Confirm with Mia whether the rail goes on the screen-edge side or the inner side.
- The panel **docks to a screen edge and pushes the map stage in**. Its inner edge becomes the map stage's edge, so the map docks reflow and nothing on the map is ever covered. It resizes from its inner edge, between 260 and 720px.
- The panel's rail is a dock on the panel's stage. In edit layout, controls drag between it and the map stage.
- Every per-template action in the map's three-dot template menu is also in the template tree's context menu.
- Creating a template keeps its three visible entries in the open panel: "Import a template", the Import button on a hovered server or folder row, and Capture from canvas in a row's actions menu.
- The alliance editor's panel has the same structure, scoped to its canvas.

**Settings**
- Settings nest by category like iOS Settings. Appearance is separate, and nested too.
- The top level: Servers, Notifications, Other painters, Privacy and sharing, Painting, Keyboard, Accessibility, Performance, About.
  - "Other painters" might still become "Presence". Confirm with Mia.
  - Accessibility holds the theme, the FalseType font and Caelestis cursors. Performance holds the client fixes and the visible marker limit.
- The dangerous switches sit two levels down, so nobody finds them by accident: **Painting › Danger zone**. Each switch lists the Pawtect flags it sets.
- The FalseType font, Caelestis cursors and the theme also stay in Wplace's own settings.
- The extension popup mirrors the Settings page. Rows that need a Wplace tab show disabled with a note.
- Pages (iOS navigation) or accordions is still open in "Prototype settings as pages and as accordions".

**Visual rules from Mia**
- No cards inside cards. Content floats free on one surface, grouped by space and type, never by borders or nested boxes.
- One alignment column per level. A section's rows start where its header's label starts, and a dependent setting doesn't indent further than the setting it depends on; it greys out instead.

## Facts the build depends on

These come from the research tickets, each with its findings on a throwaway branch.

- [Find how Caelestis can move and hide Wplace's own controls](https://github.com/mia-cx/Caelestis/issues/1196) (`research/wplace-controls`):
  - Move and hide Wplace controls with CSS only, matched by their translated `aria-label`/`data-tooltip`. Never reparent a Wplace node: Svelte 5 removes nodes by range.
  - Wplace has six long-lived dock containers. The controls inside them are re-created on paint mode, sign-in and notices.
  - Put the rules in a cascade layer before Wplace's stylesheets, so they beat Tailwind's layered `[hidden] { display: none !important }`.
  - The centre docks' `-translate-x-1/2` breaks fixed positioning inside them.
  - Pawtect ignores layout. Never `.click()` a Wplace control from a proxy. Keep edit layout's input away from the paint drawer, and keep focus off the swatches.
- [List every control and widget Caelestis draws](https://github.com/mia-cx/Caelestis/issues/1198) (`research/caelestis-controls`): twelve candidate items. The alliance editor is a modal `<dialog>`, so its docks mount inside it.
- [Find the browser sync storage limits for layouts](https://github.com/mia-cx/Caelestis/issues/1197) (`research/layout-sync-storage`): 100 KB total, 8 KB per item and 512 items in Chrome, Edge and Firefox. Safari's sync storage stays on the device.
- [List every Caelestis surface and what it holds](https://github.com/mia-cx/Caelestis/issues/1206) (`research/caelestis-surfaces`): 19 surfaces. Its claim that creating a template takes three clicks is wrong; the correction is on the ticket.
- [List every Caelestis setting and where it lives](https://github.com/mia-cx/Caelestis/issues/1208) (`research/caelestis-settings`): about 95 settings in six kinds, with labels, defaults and who sees each.

## Branches

| Branch | Holds |
| --- | --- |
| `feat/layout-editor` | `CONTEXT.md` and this file. Build the real feature here. |
| `prototype/edit-layout` | The standalone mock with the validated dock rules in `main.ts`. `capture.mjs` saves Wplace's markup and stylesheets to `~/.cache/caelestis-wplace-ui`, and `build.mjs` inlines them. Nothing of Wplace's is committed. |
| `prototype/edit-layout-wplace` | "Caelestis layout prototype", a separate userscript that ran on live Wplace. `apps/userscript/prototype/edit-layout/model.ts` holds the shared layout model and dock geometry; start the real implementation from it. `edit-layout-wplace/main.ts` has the CSS-rule engine, input blocking and the panel-side rule. `verify.mjs` re-runs its headless proof. |
| `prototype/settings-nav` | The settings mock in both variants, with every real label and default in `main.ts`. |
| `research/*` | The five research files above. |

The Wplace capture cache lives on hephaestus. On the Mac, re-run `capture.mjs` if anything still needs it. Its Wplace session cookie is optional and must never be committed or requested casually: Mia refused to hand it over once.

## Prototyping in the real userscript

The repo already has the tooling (see `apps/userscript/dev-inject.mjs` and `apps/userscript/chromium.mjs`):

1. `pnpm install`.
2. `node apps/userscript/dev-inject.mjs --watch` builds the userscript, makes sure a Chromium with CDP on port 9222 is running (it starts one if needed), injects the bundle into wplace.live before any page script, and rebuilds and reloads on every change. `n` opens another injected tab, `r` rebuilds, `q` quits. `--shot out.png` takes a screenshot and exits, which is useful for checking.
3. Chromium uses its default profile on purpose, so Wplace stays signed in. If Mia's Caelestis extension is installed in that profile, disable it there while injecting, or both copies run.
4. Follow AGENTS.md's browser rules: Chromium.app in debug mode, started in the background (`open -g`), with `Emulation.setFocusEmulationEnabled` held on a CDP session. Never use Helium or the T3 browser.
5. If Mia must open something served from the Mac, plain `http://localhost` is fine. From another machine, use an IP address: Helium upgrades named hosts to HTTPS.

Build prototypes as real code on a branch (`feat/layout-editor`, or a short-lived branch off it) behind the real panel and rail, so Mia can try each change in her own Chromium right away.

## Suggested order

1. Ask Mia to pick pages or accordions for settings, and to confirm the panel rail's side and the "Other painters" name.
2. Build the panel as a stage in the real userscript. It docks to an edge and pushes the map in, opens on the template tree, has its own rail with Settings and Appearance at the bottom, and opens on its button's side. This resolves "Prototype the panel as a stage with its own rail".
3. Port the layout model from `prototype/edit-layout-wplace` into `apps/userscript/src`, and build edit layout against the real rail and panel.
4. Build settings in the chosen style, with Appearance separate.
5. Then the visual system, which is still fog on the overhaul map.

## Other open items from the same session

- Mia deletes the Greasy Fork listing herself (https://greasyfork.org/en/scripts/597144-caelestis/admin). The release webhook is already removed, and `DIRECTION.md` records the decision.
- Feature issues filed from the Mr. Wplace comparison, #1180 to #1193. Among them: the text tool, the server calendar, the superfluous marker, pixel shapes, the raster editor, snapshots, tile borders, colour-blind support, measuring, the charges notification, the level calculator, stats in the panel, backup and the friends list. The level calculator becomes a widget in the profile panel stage. Stats in the panel wait for this overhaul.
- Earshot (the search plan in `docs/research/seo-2026-12.md`) still has these open:
  - the copy sheet and positioning;
  - an AlternativeTo listing draft;
  - outreach drafts for placepixels.com (Discord or r/placepixels) and pixelartworkshop.com, since wplacetool.com is a parked domain;
  - the AI-answer run sheet for the 15 buyer questions;
  - a launch plan.
- Marketing questions waiting on Mia:
  - the /about/ story;
  - who runs the official server, and how alliances get folders and tokens;
  - whether capture lobbies return (/territory/ is a draft);
  - jsDelivr in the privacy policy;
  - a public TestFlight link;
  - the Search Console, Bing and Cloudflare account steps.
