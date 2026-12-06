# Every control and widget Caelestis draws

Answers [#1198](https://github.com/mia-cx/Caelestis/issues/1198) for the wayfinder map
[#1195](https://github.com/mia-cx/Caelestis/issues/1195), edit layout. Words follow `CONTEXT.md` on
`feat/layout-editor`: layout, stage, dock, row, control, widget, size, locked, hidden.

Read from `main` at `abb1b2d0` (userscript `apps/userscript/src`, `packages/ui`) and the Wplace
modding guide (`apps/docs/wplace/modding`). Nothing here was run against live Wplace; anything that
needs the live page is marked **not checked**. "Default layout" columns are a proposal for the
default layout, not something the code does today: today every item places itself with its own CSS
or measuring code.

## Short answer

- **Candidate layout items today: 12 rows in the table below.** Five world rail buttons, the
  overflow `More` button and its tray, a three-button alliance rail, the charge countdown (the only
  widget), the capture lobby card, the toast stack, and the claim editor's tool drawer and bar.
- **Everything else Caelestis draws is not a layout item.** It is anchored to the map, anchored
  inside Wplace's own markup, or a modal. See [Not layout items](#not-layout-items).
- **No item has a size or a lock today.** Every rail button is one fixed 2.5rem circle. The only
  "locks" are anchors: an item follows a Wplace element and cannot be somewhere else.
- **Two things already behave like docks**: the world rail's measuring and its `More` overflow
  tray, and the toast stack's habit of standing aside from the open panel. The layout model
  replaces both.
- **One mismatch with the map's decisions**: Wplace's rail gap is 12px in the classic UI and 8px in
  the pixel game UI, so "snap to Wplace's 8px gap" holds only for the edge inset and the pixel UI.

## Stages

| Stage | What Caelestis draws there today |
| --- | --- |
| Map (world) | The rail, the charge countdown, the capture lobby card, toasts, the panel, the claim editor, template gears. |
| Alliance editor (headquarters, picture, banner) | A three-button rail inside the editor, the panel as a drawer inside the editor, toasts, template gears. |
| Wplace's profile panel | Nothing. `profile.ts` is a profiler, not UI; the only mentions of the profile button are comments saying our rail ends above it (`ui/rail.ts:362`). **Not checked:** whether the panel exists as a distinct DOM region on live Wplace; the modding guide does not describe it. |

The alliance editor is a native `<dialog>` opened with `showModal`, which makes the rest of the
document inert. That is why alliance items are mounted inside the editor, not on `document.body`:
the rail goes into the stage's parent (`ui/rail.ts:420-455`), toasts into the open dialog
(`ui/notification-host.ts:172-174`), the template studio into the dialog (`ui/template-studio.ts`
around `:1250`). **Every dock on the alliance stage has to live inside that dialog.**

## Controls and widgets

Position is where it is today. "Default" is the dock and row it would take so the default layout
looks as it does now. A row is a layer away from the dock's edge, as in `CONTEXT.md`.

| # | Item | Kind | Stage | Position today | Default dock, row | Sizes that fit | Lock |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | **Caelestis button** (opens the panel; alarm badge) | control | map | Own fixed column under Wplace's right rail: `right` and `top` read from Wplace's rail box, `top` stepped past any Wplace button in the column (`ui/rail.ts:366-397`) | top-right, after Wplace's rail | S, M, L (icon-only circle) | none |
| 2 | **Colour mode** (show only the selected colour) | control | map | Same column, second slot | top-right, rail order 2 | S, M, L | none |
| 3 | **Mismatch markers** | control | map | Same column, third slot | top-right, rail order 3 | S, M, L | none |
| 4 | **Other painters** (presence) | control | map | Same column, fourth slot | top-right, rail order 4 | S, M, L | none |
| 5 | **Claim a region** | control | map | Same column, fifth slot; disabled without a server and a Wplace sign-in (`ui/rail.ts:151-173`) | top-right, rail order 5 | S, M, L | none |
| 6 | **More** (kebab) and its tray | control | map | Replaces the last slot when the column is short; the tray opens to the left of it (`ui/rail.ts:308-337`, `:393`) | the dock's overflow menu | M (it is the overflow control) | owned by the dock, not the painter |
| 7 | **Alliance rail**: Caelestis button, colour mode, mismatch markers | control ×3 | alliance editor | `position: absolute` in the editor's stage parent, right edge aligned to Wplace's fullscreen action group, top below it (`ui/rail.ts:402-410`, `ui/panel-scope.ts:67-90`) | top-right of the stage, after Wplace's fullscreen actions | S, M, L | none; no presence or claim button here |
| 8 | **Charge countdown** ("Full in 24:45" / "Charges full") | widget | map | `position: fixed`, centred over Wplace's Paint button, 6px above it (`ui/charge-forecast.ts:56-68`); `pointer-events: none` | bottom-centre, row 2 | one text pill; S, M, L by type size. Today about 24px tall, 12px type. | follows the Paint button; hidden while no Paint button is found (**not checked** live: the guide says the dock button is absent while the drawer is open) |
| 9 | **Capture lobby card** | control (a card of many) | map | `position: fixed`, top 0.5rem, left 3.5rem (clear of Wplace's left button column), 17rem wide, z 31 (`packages/ui/src/elements/CaptureRun.element.svelte`, `capture/DESIGN.md` "Placement") | top-left, row 1 beside Wplace's column | one size: fixed 17rem wide. It collapses to its header bar; that is state, not size. | none, but it dodges Wplace's top-centre scoreboard by media query (below) |
| 10 | **Toast stack** (also hosts the confirm and one-time-secret dialogs) | widget by purpose; its dismiss and action buttons make it interactive | map, alliance editor | `position: fixed`, bottom 0.5rem, right edge beside the open panel (`panel.left - 12px`), else 60px in from the right; up to 384px wide; z 1004 (`ui/notification-host.ts:89-108`) | bottom-right | one size: 384px wide max | none; moves aside for the panel, runs full width along the bottom when under 240px is left |
| 11 | **Claim tools drawer** (tool groups with flyouts) | control group | map | Left edge, vertically centred, 12px in (`ClaimMode.svelte:237-260`) | left-centre | one size | mode-bound: exists only in claim, capture and wall mode |
| 12 | **Claim bar** (tool options, counts, Save/Cancel, hint line) | control + widget mix | map | Top, 12px down, `inset-inline: 8rem` (`ClaimMode.svelte:366-380`) | top-centre | one size | mode-bound |

Rows 11 and 12 are one element, `caelestis-claim-mode`, a full-screen `pointer-events: none`
overlay at z 1003 whose two children are `pointer-events: auto`. Under 40rem wide they become one
bottom sheet above Wplace's bottom bar (`ClaimMode.svelte:556-575`); the drawer and bar do not
exist separately on a phone.

### Sizes today

- Wplace's sizes per `CONTEXT.md`: small = zoom buttons, medium = rail buttons, large = profile
  button. **Not checked:** their pixel values on live Wplace.
- Caelestis has one rail button size: `--caelestis-touch-target` = 2.5rem = 40px
  (`foundations/ThemeDefaults.svelte:23`, `rail/RailControl.svelte:36-37`), the `RAIL_BUTTON`
  constant (`ui/metrics.ts`). It is medium. `RailControlModel` has no size field
  (`packages/ui/src/rail/model.ts`); small and large mean adding one.
- The pixel game UI draws the same button with a bevel (`RailControl.svelte:59-77`), so size has to
  carry through both styles.
- The card, toast stack and claim surfaces have no size knob. Sizes apply to the icon buttons and
  the charge countdown only.

### Rail order and overflow today

`worldButtons()` returns the five buttons in the order 1 to 5 above (`ui/rail.ts:193-243`).
`positionRail` counts the slots between its top and the first Wplace button beneath it
(`wplaceButtonBelow`), and when the buttons do not fit it shows the first `slots - 1` plus `More`
and moves the rest into a tray that opens leftwards (`ui/rail.ts:384-397`). The tray reuses the
same element instances, so state and handlers carry over. This is the behaviour the overflow menu
generalises. Today the tray opens away from the rail's edge, as the decision requires; its trigger
is a kebab icon, not an arrow.

## Not layout items

These are Caelestis drawings, but a painter cannot place them with docks.

| Item | Why it stays out |
| --- | --- |
| **Template gears**, their action rail (finished, freeze timelapse, hide, move, delete), and the **display options menu** | Anchored to a template's top-right corner on the map, re-positioned every map frame; the menu opens right or left of its gear depending on room (`ui/overlay-menu.ts:223-316`, `:899-1024`). Z 28 and 29. They already clamp against the panel and the rail (`localControlsRightEdge`). |
| **Placement Apply and Cancel buttons** | Same map anchor, replace the gear while a template is being moved (`ui/overlay-menu.ts:654-684`, `:962-976`). |
| **Presence labels** (painter name chips) and the claim SVG overlay | Map decorations at z 20 and 18, `pointer-events: none` (`presence-labels.ts:147-160`, `claim-editor.ts:545-559`). |
| **Palette progress badges** | Appended inside Wplace's own palette swatches (`palette-decoration.ts:105-122`). |
| **Erase button for the territory event** | A Caelestis control wearing Wplace's button classes (`btn btn-lg btn-square sm:btn-xl`), inserted before Wplace's Paint and Cancel row while an event's paint panel is open and the painter's eraser key is bound (`event-erase.ts:50-80`). It lives in Wplace's markup. If it is ever movable it must be re-parented, and until Wplace's paint controls can move, treat it as locked to that row. |
| **Wplace settings rows** | Cloned rows inserted into Wplace's Accessibility settings (`wplace-settings.ts:107-117`); settings, not on-screen controls. |
| **The panel** (the main menu: sidebar, pop-out dialog) | A full-height slab: right edge 60px in (`CLEAR_OF_RAIL`), top and bottom 8px, 260 to 720px wide, resizable, z 1002 (`ui/panel.ts:133-137`, `:427-448`). Toasts, template gears and the capture card react to its box. It is the surface edit layout opens from, so it is a stage-level object every right-side dock clears, not an item in a dock. Inside an alliance editor it is `position: absolute` and flush right. |
| **Modals and menus**: template studio (z 1003, full-screen overlay), server details, tags, backfill (`ui/modal-host.ts:84`), shortcut help (`ui/shortcut-help.ts:33-45`), the painter right-click menu (`ui/painter-menu.ts:107-114`), confirm and one-time-secret dialogs (inside the toast element) | Transient, summoned, no resting place. |
| **Extension popup** (`caelestis-extension-settings`) | The browser toolbar popup, a separate page. |

## Facts the layout model depends on

1. **Default positions derive from Wplace's DOM, not from fixed numbers.** The world rail reads
   Wplace's rail box, its measured gap, and the first Wplace button under the column
   (`ui/wplace-rail.ts:13-18`, `:105-145`); the charge countdown reads the Paint button's box; the
   alliance rail reads Wplace's fullscreen action group. A frame-batched `MutationObserver` over the
   document (skipping our own nodes by the `caelestis-` prefix) triggers a re-measure
   (`wplace-rail.ts:27-61`). While painting, Wplace's rail disappears except a Store button, and
   our rail steps down past it (`wplaceFreeTop`). A default layout that "leaves Wplace's interface
   exactly as Wplace draws it" needs docks that stay relative to Wplace's items the same way.
2. **Spacing.** `EDGE` = 8px (Wplace's `top-2 right-2`), `GAP` = 12px between our items, and
   Wplace's own rail gap measured as 12px in the classic UI and 8px in the pixel game UI
   (`ui/metrics.ts`, `wplace-rail.ts:9-12`). The decision "snap to Wplace's 8px gap" matches the
   edge inset and the pixel UI, not the classic rail gap. Decide what floating items snap to in each
   UI style, or measure it as the rail does.
3. **Stacking is a fixed ladder**: presence labels 20, rail 30, charge countdown 30, alliance rail
   40, template gear 28, gear menu 29, capture card 31 (1001 in a short window), panel 1002, editors
   1003, toasts 1004 (`ui/metrics.ts`, `ui/overlay-menu.ts:92-93`, `ui/charge-forecast.ts:26`).
   Docks need a layer of their own that keeps this order.
4. **Responsive behaviour is per-item CSS.** The capture card drops below Wplace's top-centre event
   scoreboard at 1080px wide or less (top 10.5rem), takes the full height over it under 560px tall,
   and moves to the left edge with 5rem spare at 480px or less. The claim surfaces become a bottom
   sheet under 40rem; pointer-coarse targets grow to 44px in the card. A layout has to either keep
   these or replace them.
5. **Conditions that already hide an item**, which "hidden" must not be confused with: the charge
   countdown until Wplace has reported charges (`wplace-charges.ts:95`); the claim button disabled
   without a server and sign-in; the lobby card until the painter can write or the team has a lobby
   (`capture-runs.ts`, "the page decides visibility"); the erase button outside an event's paint
   panel. Panel-driven toggles (colour mode, presence, mismatch markers) change state, not
   visibility.
6. **Chrome ids**: only `caelestis-panel`, `caelestis-alliance-panel` and `caelestis-alliance-rail`
   are in `chrome-ids.ts`. The other ids (`caelestis-rail`, `-rail-button`, `-colour-mode`,
   `-mismatch-mode`, `-presence-mode`, `-claim-tool-mode`, `-rail-more`, `-rail-tray`,
   `-alliance-rail-button`, `-alliance-colour-mode`, `-alliance-mismatch-mode`,
   `-charge-forecast`, `-notifications`, `-capture-run`, `-template-studio`, `-overlay-menu`) are
   private constants in their own modules (`ui/rail.ts:59-69`). A layout that names items needs
   stable item keys; the rail's ids are the obvious ones.
7. **Rail buttons find themselves by id.** Each factory returns the element already in the document
   (`ui/rail.ts:84-85`, `:193-243`), so a button survives Wplace dropping it. Moving the buttons
   into docks must keep that.
8. **Buttons are one element, `caelestis-rail-control`**, themed with `applyWplaceTheme`, model-driven
   (`icon`, `label`, `pressed`, `expanded`, `badge`, `disabled`, `busy`). A size field and a
   `locked` or `hidden` state fit there.

## Open questions for later tickets

- **Which word for the card?** `CONTEXT.md` defines a control as something that does something
  when interacted with and a widget as something that informs and does nothing. The capture lobby
  card and the toast stack are both, so by the definitions the card and arguably the stack are
  controls. Settle it before the layout editor labels them.
- **Which of rows 11 and 12 and 9 are layout items at all?** They are mode- or event-bound and not
  needed on screen the rest of the time. One option: keep the claim drawer and bar fixed and let
  edit layout move only the lobby card.
- **Gap rule** for floating items (point 2 above).
- **Wplace sizes in pixels** for S, M, L, and whether Caelestis rail buttons should match the
  profile button at L: **not checked** on live Wplace.
- **The alliance stage** has no charge countdown, presence or claim button today, and no top-left or
  bottom docks are used there. Which docks fit around the artboard is the open item on the map.

## Sources

Repo paths are relative to the repo root at `abb1b2d0`.

- `apps/userscript/src/ui/rail.ts`, `rail-button.ts`, `wplace-rail.ts`, `metrics.ts`,
  `panel-scope.ts`, `panel.ts`
- `apps/userscript/src/ui/charge-forecast.ts`, `notification-host.ts`, `overlay-menu.ts`,
  `overlay-actions.ts`, `modal-host.ts`, `shortcut-help.ts`, `painter-menu.ts`, `template-studio.ts`
- `apps/userscript/src/chrome-ids.ts`, `claim-editor.ts`, `capture-runs.ts`, `event-erase.ts`,
  `palette-decoration.ts`, `presence-labels.ts`, `wplace-settings.ts`, `wplace-charges.ts`,
  `wplace-dom.ts`, `alliance-editor-dom.ts`
- `packages/ui/src/rail/`, `notifications/`, `claim/ClaimMode.svelte`, `capture/DESIGN.md`,
  `elements/CaptureRun.element.svelte`, `foundations/ThemeDefaults.svelte`
- `apps/docs/wplace/modding/DOM-landmarks.md`, `Reading-the-paint-UI.md`
