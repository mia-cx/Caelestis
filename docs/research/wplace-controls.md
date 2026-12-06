# Moving and hiding Wplace's own controls

Research for [#1196](https://github.com/mia-cx/Caelestis/issues/1196), on the edit layout map
[#1195](https://github.com/mia-cx/Caelestis/issues/1195). Words follow `CONTEXT.md` on
`feat/layout-editor`.

## Answer

Caelestis can move, reorder and hide every Wplace control and widget on the map stage and in the
profile panel with CSS alone, and none of it changes what Pawtect records. That includes the paint
button, the palette and the paint drawer. Caelestis must never reparent Wplace's nodes, and it must
never forward a click to them from script.

- **Docks survive, controls come and go.** Wplace's six dock containers are fixed elements of the
  map page. Svelte creates them once and afterwards only toggles its own classes and style
  properties, so classes, `data-` attributes, inline styles and stylesheet rules added by Caelestis
  stay. The controls inside them sit in `{#if}` blocks that Svelte destroys and recreates, so rules
  must match them by stable attributes, not by tags written onto the node.
- **Reparenting corrupts Svelte's blocks.** Svelte 5 removes a block by walking `nextSibling` from
  its first node to its last, and inserts new content before the block's anchor comment in the
  original parent. Move a node out and the walk deletes the wrong nodes or leaks live ones.
- **Pawtect ignores layout.** Every integrity flag is an `event.isTrusted` check in the control's
  handler. The token carries ids, a fingerprint hash, bot detection, flags and the request body, and
  the WASM reads only the screen size, `innerWidth`, `hasFocus` and `navigator`. Nothing reads
  where an element sits or whether it shows.

## Sources

- The wplace.live client, build `1796313349510`, fetched and read on 2026-12-06. File names are
  under `/_app/immutable/`:
  - `nodes/9.C4gzio6f.js`: the map page and its docks.
  - `chunks/D8YbjsR_.js`: the profile button and profile panel.
  - `chunks/BeMVFc64.js`: the paint drawer, palette and Paint button.
  - `chunks/zPvdDgP6.js` and `assets/pawtect_wasm_bg.Cd8ln05J.wasm`: Pawtect's glue and module.
  - `chunks/DXDHrD2o.js`: the Svelte 5 runtime (`set_class`, `set_style`, block removal).
  - `assets/0.BO_okij1.css`: `.game-floating-panel` placement.
- A live probe on the same day: signed out, in headless Chromium through CDP, at 1440×813 and
  700×800. It made no clicks and dispatched no events.
- The Wplace modding guide: [Anti-cheat](../../apps/docs/wplace/Anti-cheat.md),
  [Pawtect safety](../../apps/docs/wplace/modding/Pawtect-safety.md),
  [DOM landmarks](../../apps/docs/wplace/modding/DOM-landmarks.md) and
  [Reading the paint UI](../../apps/docs/wplace/modding/Reading-the-paint-UI.md).

## The map stage

Every dock is a direct child of `div.disable-pinch-zoom.relative.h-full.overflow-hidden`, beside
`div#map`. None has an id. The probe confirmed every row marked **live**. The others come from the
source, because they appear only for a signed-in player.

| Dock | Container | Controls and widgets | When Wplace shows them |
| --- | --- | --- | --- |
| Top-right | `div.top-safe-2.right-safe-2.absolute.z-40` › `div.flex.flex-col` (`items-end` signed out, `items-center` signed in) | Log in (**live**, text only, no label attribute). Signed in: a staff role badge, then the profile button. | Log in while signed out. The profile button once the map is ready, and not while painting. |
| Top-right, row 2 (the rail) | `div.flex.flex-col.items-center.gap-[var(--game-control-gap,0.75rem)]` | Leaderboard and Search (**live**), after Store (source; not shown to the signed-out probe). Signed in: Alliance, Overlays (labelled in English in every locale). While painting: Lock (touchscreens only), and Store if `showStoreWhilePainting`. | From when the map is ready. The two sets swap on entering and leaving paint mode. |
| Top-left | `div.top-safe-2.left-safe-2.absolute.z-30.flex.flex-col` | Info, Zoom in and Zoom out (**live**). Select Area (staff), Hide UI (account id 401 only), Refresh (iOS app only, `hidden` elsewhere). | Info and Refresh hide while painting. The zoom group is `max-sm:hidden`. |
| Top-centre | `div.top-safe-2.absolute.left-1/2.z-30.flex.-translate-x-1/2.flex-col.items-center` | Widgets: a timeout notice, an Offline badge (**live**), the duplicate-account banner (a button), "Zoom in to see the pixels" (a button that zooms the map). | Each one only while its condition holds. |
| Bottom-left | `div.bottom-safe-min-3.left-safe-3.absolute.z-30` | Settings (**live**). | Always. |
| Bottom-centre | `div.bottom-safe-min-3.absolute.left-1/2.z-30.-translate-x-1/2` | The paint button, `button.btn.btn-primary.btn-lg` with the charge countdown, or "What is Wplace?" (**live**) for a new visitor. | On the main menu. Empty in other states. |
| Bottom-right | `div.right-safe-3.bottom-safe-min-3.absolute.z-30` | Favorite places (**live**). | Always. |
| Floating | `div.game-floating-panel.game-paint-panel` | The paint drawer: palette, tools, Undo, Redo, Close, Paint. | While painting. CSS centres it at the bottom, 700px wide, or 1380px with the palette expanded. |
| Floating | `div.game-floating-panel.game-selected-panel` | The pixel card. | After a pixel is clicked. |

Every dock gets Tailwind's `hidden` while Wplace's Hide UI is on, during a template placement
session, and while Wplace's own template build paints.

Labels: most controls carry a translated `aria-label` and the same text in `data-tooltip`. Zoom in
and Zoom out carry only `data-tooltip`. Log in carries neither. My location is in the Search dialog,
not on the map, so the comments in `ui/wplace-rail.ts` and `ui/rail.ts` that mention it are stale.

## The profile panel

Read from the source only, because the probe was signed out. The profile button is a DaisyUI
dropdown: `div.dropdown` › `div[role=button][tabindex=0].size-12` (the large size in `CONTEXT.md`).
It opens on focus. The panel is its
`.dropdown-content.menu…w-[min(100vw-24px,400px)]`, placed `right-1 translate-y-2` under the button.
It holds, in order:

1. A round Close button in its top-right corner.
2. The avatar with its edit button, then the name, flag and badges, pixels painted, and level with
   the charges per level.
3. A divider, then a section headed by an `h3` with a row of round buttons, one of them a nested
   dropdown, and the patch notes button with a pulse while unread.
4. A column of full-width buttons.

The panel's catalog keys are `change_language`, `enable_vibration`/`disable_vibration`,
`patch_notes`, `install_app` (phone browsers outside the app), `support_title`, `ticket_panel`,
`wayback_tool`, `show_pixel_art`/`hide_pixel_art`, `edit_profile`, `show_profile`,
`pixels_painted` and `max_charge_per_level`, plus logout. Which key sits in which row was not
traced.

The whole dropdown unmounts while painting and remounts afterwards, so tags on its nodes are lost
each time.

## When Svelte re-renders, and what survives

The docks are fixed elements of the page's root template. They are created when the map page
mounts and stay until the route changes. Svelte 5 updates them in two ways, both checked in
`DXDHrD2o.js`:

- `set_class` writes the base class string once (every dock's is static). Afterwards it only toggles its own keys:
  `hidden`, `invisible`, `items-end`/`items-center`, `btn-primary`.
- `set_style` with a static base sets only the properties it declares. The top-left dock's `top` is one of them.

Probed live: a class, a `data-caelestis-dock` attribute and an inline `translate` on the top-right
dock, an inline `left` on the top-left dock, an inline `order` on Search, and a stylesheet rule
moving the bottom-left dock all survived a viewport resize and a network round trip that added and
removed the Offline badge.

Controls inside the docks live in `{#if}` blocks. These are destroyed and recreated:

- the rail's contents, the profile button and Info, on entering and leaving paint mode;
- Log in and the profile button, on sign-in;
- the rail, once the map is ready;
- every top-centre widget.

A rule therefore has to target them through a stylesheet selector on a stable attribute (the
translated `aria-label` or `data-tooltip` via `wplace-messages.ts`, or `aria-label="Overlays"`), or
re-tag them from the existing `onWplaceLayoutChange` observer.

**Reparenting does not survive.** Svelte removes a block by walking `nextSibling` from
`nodes.start` to `nodes.end` and calling `remove()` on each node (`Li` in `DXDHrD2o.js`). It
inserts a recreated block before its anchor comment in the original parent.

- A block of one node can move. Live, an Offline badge moved to `<body>` was removed cleanly when
  the network came back.
- The rail is one block of several nodes. If its first or last node moves, the walk runs through
  the new parent's siblings, removing the wrong nodes, and never reaches its end, so Wplace's old
  nodes stay. A middle node that moves is left behind, a dead duplicate with live handlers.
- A dock moved out of the page root leaks when the route changes, and comes back doubled.

## Wplace's own layout logic

Moving a dock interacts with three things Wplace computes itself:

- **Overlap with the paint drawer.** A `ResizeObserver` compares rects and sets `invisible` on the
  bottom-left or bottom-right dock while it overlaps the paint drawer. That still holds wherever
  Caelestis moves them.
- **Top-left under top-centre.** When the top-centre dock comes within 8px of the top-left dock
  horizontally, Wplace pushes the top-left dock's inline `top` down by the top-centre height plus
  16px. Live, at 700px wide with the top-left dock moved right, `top` went from 8px to 48px and
  back while our inline `left` stayed. Move that dock with `translate` or a stylesheet `!important`,
  never an inline `top`.
- **Transforms.** The top-centre and bottom-centre docks use `-translate-x-1/2`. A control inside
  either one positioned `fixed` is placed relative to the dock, not the viewport, until the dock's
  transform is overridden.

Rules must leave `display` alone on a dock that has `hidden` (guard them with `:not(.hidden)`), so
Wplace's Hide UI still works.

## Pawtect

What a token carries, from `getPawtectedEndpointPayload` in `zPvdDgP6.js`: user id, Discord id,
the FingerprintJS hash, `navigator.webdriver`, `automatedClicks`, the integrity flags, the BotD bot
kind, and the request (body hash and URL log). The module's only browser imports are `crypto`,
`document`, `hasFocus`, `innerWidth`, `navigator`, the `screen` width and height, and generic
`Reflect.get`. Its strings name no DOM query or element geometry.

Where each flag is set, all by `isTrusted`:

| Flag | Set in | Position or visibility read? |
| --- | --- | --- |
| Untrusted paint submit | the drawer's Paint `onclick` | No |
| Untrusted palette | a swatch's `click` | No |
| Untrusted paint hold, untrusted pointer | `keydown`, `mousedown` on `document`, `mousemove` on `window` while painting | No |
| `automatedClicks` | map `click`, `pointerdown`, `touchstart` | No |

The bottom-centre paint button that opens the drawer has no check at all. So moving or hiding any
control with CSS sets no flag, and a player's real click on a moved control is still trusted.

Edit layout has to avoid three things:

- **Proxy controls.** A Caelestis button that calls `.click()` or `dispatchEvent` on a hidden
  Wplace control sets Untrusted paint submit or Untrusted palette, and on the map marks automated
  clicks. Show the real control instead.
- **Events reaching the paint handlers.** While the drawer is open, Wplace listens for `mousedown`
  on `document`, `mousemove` on `window` and paint-hold keys. Real input on an edit layout overlay
  bubbles there and can paint or erase draft pixels. Stop it at the overlay, or keep edit layout
  closed while painting.
- **Focus on swatches.** Focusing a swatch selects that colour, with no flag. Keyboard movement in
  edit layout must not land focus on swatches.

## Not checked

- Signed-in markup on the live client: the profile panel, the paint drawer, Store, Alliance and
  Overlays. These come from the source only.
- The Legacy UI (`data-standard-ui`), phone widths below `sm`, and Firefox.
- Route changes that remount the map page, such as opening and closing an alliance page.
- The alliance editor stage.
