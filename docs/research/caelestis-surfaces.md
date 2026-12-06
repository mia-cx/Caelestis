# Every Caelestis surface and what it holds

Answers [#1206](https://github.com/mia-cx/Caelestis/issues/1206) for the wayfinder map
[#1205](https://github.com/mia-cx/Caelestis/issues/1205), overhaul the Caelestis interface. Words
follow `CONTEXT.md` on `feat/layout-editor`. The on-map controls (rail, overflow, charge countdown,
lobby card position, toast position, claim drawer and bar) are covered in depth by
`docs/research/caelestis-controls.md` on `research/caelestis-controls`; this file goes wider and
records what each surface **holds**, how a painter reaches it, and where the same thing appears
again.

Read from `main` at `4c89be86`: `apps/userscript/src`, `packages/ui/src`, and the user guides in
`apps/docs/vault/Use Caelestis` with their screenshots. Nothing was run against live Wplace. Click
counts are counted from the code and the guides, from the world map with the panel closed; they are
**not checked** in a live session.

## Short answer

- **19 surfaces**, in five groups: map chrome, the panel and its three views, menus and dialogs,
  modes that take over the map, and surfaces outside the Caelestis UI (Wplace's own settings, the
  extension popup).
- **The panel is the library, not the home.** Its default view is the template tree. Settings and
  Appearance are header buttons that replace the tree; Favourites and Painters are drawers under it.
  Creation (studio, capture from canvas, import) lives only in row context menus, except one
  "Import a template" button.
- **The rail is a set of toggles for four settings plus the panel and claim tool.** Colour mode,
  mismatch markers and other painters are each also a setting row, a keyboard shortcut and (for two
  of them) a per-template menu option.
- **Per-template controls exist twice**: the tree row (hover icons, eye, context menu) and the gear
  beside the template on the map (display menu plus an action rail). Hide, move, delete,
  finished, frozen and "Use canvas artwork" are in both.
- **Settings exist in three places**: the panel's Settings view, the extension popup (the global
  subset), and two rows cloned into Wplace's own Accessibility settings.
- **Two actions have no pointer path**: the keyboard reference (`Shift+/` or `` ` ``) and the
  light/dark theme (`N`) are keyboard only (`packages/shared/src/shortcuts.ts:128-165`).

## The surfaces

"Clicks" counts pointer actions from the map with the panel closed. Hover counts as free.

### Map chrome

| # | Surface | Holds | Actions | Reach | Also appears |
| --- | --- | --- | --- | --- | --- |
| 1 | **World rail** (5 buttons + `More` tray) | Panel button with an alarm badge (unacknowledged alarms); colour mode; mismatch markers; other painters; claim a region (`ui/rail.ts:97-243`) | Open panel; four toggles; enter or leave claim mode | Always on the map. 1 click each, 2 when a button is in the `More` tray | Every button except the panel one is also a setting or shortcut: see [Duplicates](#the-same-thing-in-several-places) |
| 2 | **Template gear** and its **display menu** | One gear per visible template whose corner is on screen, anchored to its top-right (`ui/overlay-menu.ts:65-80`, `:950-960`). The menu: template name, the compact Appearance editor (Pixels, Markers, Colours, each with "Use defaults"), failure notices, Use canvas artwork (`packages/ui/src/overlay/`) | Change this template's look; Use canvas artwork; close | 1 click on the gear, or the `Template display menu` shortcut | The panel's Appearance view holds the same editor for the defaults |
| 3 | **Template action rail** (opens with the gear menu) | Mark as complete / Reopen; Freeze / Thaw timelapse (server admins); Hide this overlay; Move; Delete (`ui/overlay-actions.ts:555-630`) | Those five | 1 click (gear) | All five are also in the tree row's context menu; hide is also the row's eye and a shortcut |
| 4 | **Placement Apply / Cancel** | Two buttons beside a template being moved | Apply or cancel the move | Appears after Move | Escape and Enter do the same |
| 5 | **Charge countdown** | "Full in 24:45" above Wplace's Paint button (`ui/charge-forecast.ts`) | None | Always visible once Wplace reports charges | Nowhere else |
| 6 | **Palette progress badges** | Remaining count per colour inside Wplace's palette swatches (`palette-decoration.ts`) | Middle-click a swatch visits remaining pixels | Open Wplace's paint drawer | Per-colour counts also in the tree's "Show colour progress" |
| 7 | **Toast stack** | Notices, errors (up to six kept), alarm notices, a `+N more` pile; also hosts the confirm dialog and the one-time-secret dialog (`packages/ui/src/notifications/`) | Dismiss; an optional action link; confirm/cancel; copy a token or invite | Appears on its own | Notification categories are switched in Settings and in the extension popup |
| 8 | **Presence labels and viewports**, claim overlay | Other painters' names, viewports, drafts, region claims on the map | Admin right-click opens the painter menu (row 13) | On while "Show other painters" is on | Painters drawer lists the same painters and claims |
| 9 | **Event erase button** | An eraser inside Wplace's event paint panel (`event-erase.ts`) | Toggle erase | Open the event's Paint panel | Wplace's own eraser key |

### The panel

The panel (`caelestis-panel`) is a resizable sidebar on the right, 260–720px wide
(`ui/panel.ts`). Its header, left to right: the moon (or Back), the view title, **Reload tiles**,
**Pop out menu**, **Appearance**, **Settings**, **Close** (`packages/ui/src/panel/Panel.svelte:181-214`).
Appearance and Settings each replace the tree; pressing one again, or Back, returns to it.

![The panel header: moon, title, Reload tiles, Pop out menu, Appearance, Settings, Close.](../../apps/docs/vault/images/panel/panel-header.png)

| # | Surface | Holds | Actions | Clicks | Also appears |
| --- | --- | --- | --- | --- | --- |
| 10a | **Tree view** (default) | Search, filter menu (sources, visibility, states, alarms, claims, tags), sort menu; Local, each connected server, Wplace's alliance templates, the Events folder; per row a progress bar and %, size, eye. Expand a row for progress counts, then "Show colour progress" (`packages/ui/src/tree/`) | Hover icons per row: Go to, Edit tags, Copy to a server / create actions, expand progress, eye. Server rows: Edit server details, Manage tags. Empty Local: "Import a template". Inline operations such as Progress dates render as a form in the tree (`ui/tree-progress-window.ts`) | 1 (panel button or `C`) | Visibility is also on the map gear; progress also on the dashboard |
| 10b | **Row context menu** | Right-click, long-press, or the row's `Actions for …` button (`ui/tree-menu.ts`) | Local/folder: New folder, Import template, Create from image, Capture from canvas. Template: Go to, Move, Copy to a server, Use canvas artwork, Update an area, Rename, Delete, Export .wplace / .png, Show only this, Favourite. Server admin: Move to folder, Publish / Unpublish (folder), Replace artwork, Replace from image, Mark as… Finished / Frozen, Dismiss grief alert, Backfill history, Progress dates | 2 (panel, right-click), 3 for a submenu item | Move, Delete, Finished, Frozen, Use canvas artwork are also on the map gear's rail |
| 10c | **Favourites drawer** | The painter's favourite templates as a flat tree; admins can "Show everyone's favourites" (`PanelDrawers.svelte:22-62`) | Tree actions on those rows | 2 (panel, expand drawer) | Favourite / Unfavourite is in the row menu |
| 10d | **Painters drawer** (world only, while presence is connected) | Online count, nearby painters with activity, Banned list, Claims list (`PanelDrawers.svelte:66-160`) | Claim a region; Fly to a painter; Ban from event / server; Unban; Fly to a claim; Clear claim | 2 | Claim a region is also on the rail and `M`; Fly to and Ban are also in the map right-click menu |
| 10e | **Appearance view** | Default appearance for the current surface: Pixels (style presets, contrast outline, size, rounding, rotation, position, opacity), Markers (mismatch, unpainted, dim others, selected colour, each with colour and size; visible marker limit), Colours (presets, Highlight the selected colour, per-colour visibility) (`packages/ui/src/appearance/AppearanceEditor.svelte`) | Change defaults | 2 | The same editor, compact and per template, in the gear menu; "Mark mismatched pixels" is the rail's bug button; "Highlight the selected colour" is the rail's palette button |
| 10f | **Settings view** (world panel only, `ui/panel.ts:151`) | In order: Servers (add, token, Disconnect, Access tokens for admins); Extension/Userscript transfer when both are installed; Painting (middle-click colour order); Notifications; Contribution; Painters; Keyboard shortcuts (rebind, Reset); Wplace performance (seven fixes); Diagnostics (debug logging, profiling with Reset and Copy report); Dangerous settings (five switches) (`packages/ui/src/settings/SettingsPanel.svelte:143-275`) | Toggle, rebind, connect | 2 | Notifications, Contribution, Painters, Wplace performance, Diagnostics and Dangerous are also in the extension popup. "Show other painters" is also the rail button and `Q` |
| 10g | **Popped-out panel** | The same panel as a modal dialog, with a Preview grid view the sidebar lacks (`Panel.svelte:93`) | Return to sidebar; anything that acts on the canvas docks it first | 2 | Grid view exists only here |

### Menus and dialogs

| # | Surface | Holds | Reach | Clicks |
| --- | --- | --- | --- | --- |
| 11 | **Server details** modal | A server's public presentation (name, description, links) (`ui/server-details.ts`) | Hover a server row, Edit server details | 2 |
| 12 | **Tag manager** modal | Reusable tags for a scope, applied to folders or templates (`ui/tags.ts`) | Manage tags on a server row, or Edit tags on any row | 2 |
| 13 | **Painter menu** (map right-click, admins) | Every bannable painter under the pointer, each with Fly to, Ban from event, Ban from server (`ui/painter-menu.ts:10-15`) | Right-click a painter's viewport | 1 |
| 14 | **Backfill** modal | Snapshot picker, counts, gaps, a running job with Cancel / Retry (`ui/backfill.ts`) | Row menu, Backfill history | 3 |
| 15 | **Keyboard reference** | Every action and its current keys (`ui/shortcut-help.ts`) | `Shift+/` only; no pointer path found | keyboard only |
| 16 | **Confirm and one-time-secret dialogs** | Deletes, bans, artwork replacement; a new token or invite to copy once | Inside the toast element, opened by the action that needs them | — |

### Modes that take over the map

| # | Surface | Holds | Reach | Clicks |
| --- | --- | --- | --- | --- |
| 17 | **Template studio** | Full-screen editor: image picker, Crop, Size, Palette, Colour, Effects, Dither, Scopes, Panels menu, name and Save (`ui/template-studio.ts`, `packages/ui/src/studio/`) | Row menu: Create from image; Replace from image; or importing an image file | 3 |
| 18 | **Claim editor** in four modes: claim, capture, update, wall (`packages/ui/src/claim/model.ts:9-15`) | Left tool drawer (shape, pen, pencil, brush, selection, lasso, eraser, hand) and a top bar with options and Save/Cancel; a bottom sheet under 40rem | Claim: rail button, `M`, or Painters drawer. Capture: row menu, Capture from canvas (then Download PNG or Add as template). Update: row menu, Update an area. Wall: lobby card, Draw a wall | claim 1; capture and update 3; wall 1 from the card |
| 19 | **Capture lobby card** (Territory Weekend only) | Top-left floating card: lobby list per event server; private lobbies with codes; host settings (plan, painters, guards, legs, stagger, countdown, anchor inset, Wait for Ready); proposals; paint order with per-row Actions menu (Give closing leg, Make host, Move to watching, Kick, Switch with); countdown clock; result (`packages/ui/src/capture/DESIGN.md`) | Appears on its own over the event arena; collapses to a bar | 0 |

### The alliance editor

Inside Wplace's alliance HQ, avatar and banner editors, Caelestis mounts a three-button rail
(panel, colour mode, mismatch markers) beside Wplace's fullscreen actions, and the panel as a drawer
inside the dialog. The panel there is titled "Headquarters overlays", "Picture overlays" or "Banner
overlays" (`ui/panel-scope.ts:56-60`), has **no Settings button** (`ui/panel.ts:151`) and **no
Painters drawer** (`ui/tree-view.ts:124-129`), but keeps Reload, Pop out, Appearance, Favourites and
the gear menus. Its mismatch button toggles this canvas's markers, where the world one toggles the
global default (`ui/rail.ts:127-139`).

![The headquarters editor: Caelestis's three rail buttons beside Wplace's own, and the Headquarters overlays panel.](../../apps/docs/vault/images/alliance/hq-editor.png)

### Outside the Caelestis UI

| Surface | Holds | Reach |
| --- | --- | --- |
| **Wplace Settings › Accessibility** rows | FalseType font, Caelestis cursors, cloned to look like Wplace's own rows (`wplace-settings.ts:1-16`) | Wplace's menu, Settings, Accessibility (**not checked**: click count) |
| **Extension popup** (`caelestis-extension-settings`) | Version line, then Notifications, Contribution, Painters, Wplace performance, Diagnostics, Accessibility, Dangerous settings (`packages/ui/src/elements/ExtensionSettings.element.svelte`) | The moon in the browser toolbar, 1 click, extension only |
| **Dashboard** | Templates, timelapses, pace, leaderboard | A separate site; out of scope here |

## The same thing in several places

| Thing | Places |
| --- | --- |
| Show only the selected colour | Rail palette button · `S` · Appearance › Colours "Highlight the selected colour" · gear menu › Colours |
| Mismatch markers | Rail bug button (global default) · `W` · Appearance › Markers · gear menu › Markers (per template) · alliance rail (per canvas) |
| Other painters | Rail button · `Q` · Settings › Painters "Show other painters" (whose hint names the rail and `Q`) · extension popup |
| Claim a region | Rail button · `M` · Painters drawer |
| Ban a painter / fly to them | Painters drawer · map right-click painter menu |
| Hide a template | Row eye · gear rail "Hide this overlay" · `V` · "Show only this" in the row menu |
| Contrast outline, selected-colour markers | `R`, `X` · Appearance view · gear menu |
| Move, delete, finished, frozen | Row context menu · gear rail |
| Use canvas artwork | Row context menu · gear menu |
| Appearance | Panel Appearance view (defaults) · gear menu (per template, "Use defaults" per group) |
| Import | Row menu Import template · "Import a template" button in an empty Local · opening a file from the studio |
| Global settings | Panel Settings · extension popup |
| FalseType font, Caelestis cursors | Wplace's Accessibility settings · extension popup |
| Progress | Row bar and % · expanded row counts · colour progress · palette badges · dashboard |

## Hierarchy problems

Mia's words: "it's just unclear in terms of hierarchy. everything lives in the button rail right
now. just incoherent". What the inventory shows:

1. **Rail buttons that are really settings.** Colour mode, mismatch markers and other painters are
   persistent switches that also live as setting rows. The code says why they are on the rail
   anyway: they are toggled while painting and "opening a panel to reach it costs more than the
   mode saves" (`ui/rail.ts:111-117`), and the presence one "works where there is no keyboard"
   (`:209`). Those are arguments for fast access, not for the rail specifically. Only the panel
   button and the claim tool start something.
2. **The rail's mismatch button changes meaning by stage**: the global default on the world map,
   this canvas on an alliance editor. Same icon, different scope.
3. **Creation is the deepest action.** The template studio, capture from canvas and import sit in a
   right-click menu on the Local row (3 clicks), with no visible entry except "Import a template"
   on an empty library. The most important first action has the weakest affordance.
4. **The panel header mixes kinds.** Reload tiles and Pop out act on the map and the window;
   Appearance and Settings are views that replace the library. The view a painter is in is shown
   only by the title and a pressed button, and the library disappears while either is open.
5. **Per-template actions are split between two surfaces with different sets.** The map gear has
   hide, move, delete, finished, frozen and canvas artwork; the row menu has all of those plus
   about fifteen more. Neither is the complete home, and a painter learns two layouts.
6. **Settings mix kinds too.** The Settings view holds connections (Servers, access tokens),
   preferences (notifications, sharing), a keymap, Wplace patches, diagnostics and dangerous
   switches in one long scroll of nine sections. Appearance, which is also preferences, is a
   separate view.
7. **Collaboration is buried.** The Painters drawer, with claims and moderation, is a collapsed
   drawer under the library; on the map, the same painters appear as labels with a right-click menu.
8. **Hidden actions.** The keyboard reference and the theme toggle have no pointer path. Contrast
   outline (`R`), selected-colour markers (`X`) and opacity presets (`1`–`5`) are one key on the map
   but two clicks and a scroll in Appearance. Grid view exists only in the popout.
9. **Three places for settings, none complete.** Panel Settings lacks Accessibility; the popup
   lacks Servers, Painting and Keyboard shortcuts; Wplace's settings hold two switches that the panel
   does not.
10. **Floating surfaces each place themselves**: lobby card top-left, toasts beside the panel,
    countdown over Paint, claim bar top-centre, gears beside templates. None shares a frame or a
    visual container with the rail or the panel (see `caelestis-controls.md`).

## Sources

Repo paths at `4c89be86`.

- `apps/userscript/src/ui/rail.ts`, `panel.ts`, `panel-scope.ts`, `tree-view.ts`, `tree-menu.ts`,
  `tree-rows.ts`, `tree-local-rows.ts`, `tree-progress-window.ts`, `overlay-menu.ts`,
  `overlay-actions.ts`, `painter-menu.ts`, `shortcut-help.ts`, `server-details.ts`, `tags.ts`,
  `backfill.ts`, `notification-host.ts`, `charge-forecast.ts`, `template-studio.ts`
- `apps/userscript/src/keyboard-shortcuts.ts`, `wplace-settings.ts`, `event-erase.ts`,
  `palette-decoration.ts`, `extension/popup.ts`
- `packages/ui/src/panel/`, `tree/`, `settings/` (`DESIGN.md`, `SettingsPanel.svelte`,
  `GlobalSettings.svelte`), `appearance/AppearanceEditor.svelte`, `overlay/`, `notifications/`,
  `painter-menu/`, `claim/model.ts`, `capture/DESIGN.md`, `elements/ExtensionSettings.element.svelte`
- `packages/shared/src` shortcut definitions (default keys)
- `apps/docs/vault/Use Caelestis/`: `Wplace-panel.md`, `Templates.md`, `Overlay-and-painting.md`,
  `Progress-and-collaboration.md`, `Template-studio.md`, `Territory-event-capture-lobbies.md`,
  `Alliance-canvases.md`, `Settings-and-shortcuts.md`, and their images
- `docs/research/caelestis-controls.md` on `research/caelestis-controls`
