# Every Caelestis setting and where it lives

Answers [#1208](https://github.com/mia-cx/Caelestis/issues/1208) for the wayfinder map
[#1205](https://github.com/mia-cx/Caelestis/issues/1205), overhaul the Caelestis interface. Words
follow `CONTEXT.md` on `feat/layout-editor`. `docs/research/caelestis-surfaces.md` on
`research/caelestis-surfaces` lists the surfaces; this file lists the settings on them.

Read from `main` at `4c89be86`. Nothing was run against live Wplace. Defaults, labels and gates are
read from code. The **Change** column (once, sometimes, while painting) is a judgement from what each
setting does, **not checked** against usage data.

Correction to `caelestis-surfaces.md`: creating a template has three visible entries in the open
panel, not one. Hovering Local (or any folder) shows **New folder**, **Import template** and
**Capture from canvas** as row icons (`apps/userscript/src/ui/tree-rows.ts:47-58`), and an empty
Local also shows an **Import a template** button (`tree-local-rows.ts:181-194`).

## Short answer

- **About 95 settings in six kinds**: 28 global switches, 3 choices, 5 connection and token
  controls, 25 appearance values that exist at three levels, 25 keymap entries, and 8 remembered
  states that no settings screen shows.
- **Five homes, none complete.** The panel's Settings view (world panel only), the panel's
  Appearance view, the template gear menu, the extension popup, and Wplace's own Settings ›
  Accessibility. Rail buttons and keys flip some of the same values.
- **Appearance has three levels.** World defaults, each alliance canvas's own defaults, and each
  template's override per group (Pixels, Markers, Colours) with a "Use defaults" switch. Keys `R`,
  `W`, `X` and `1`–`5` act on the focused template when it owns that group, else on the canvas
  default (`apps/userscript/src/keyboard-shortcuts.ts:53-79`, `:121-133`). Rail buttons always act on
  the canvas default (`apps/userscript/src/ui/rail.ts:211-220`, `:441-450`).
- **Everything else is global.** One value per browser, applied to every tab; the popup writes
  storage and open tabs adopt it (`apps/userscript/src/global-settings.ts:18-23`).
- **Three settings belong to Wplace, not Caelestis**: the light/dark theme (key `N` sets Wplace's own
  theme, `apps/userscript/src/wplace-theme.ts:213`), and the two Accessibility rows that Caelestis
  clones into Wplace's panel.

## Where they appear

| Short name | Place |
| --- | --- |
| **Settings** | Panel › gear › Settings view. World panel only; alliance editors have none (`ui/panel.ts:151`) |
| **Appearance** | Panel › Appearance view: defaults for the canvas the panel belongs to |
| **Gear** | The template gear on the map › display menu (compact Appearance editor, per template) |
| **Popup** | Extension toolbar moon (`packages/ui/src/elements/ExtensionSettings.element.svelte`) |
| **Wplace** | Wplace's Settings › Accessibility (`apps/userscript/src/wplace-settings.ts`) |
| **Rail** | A rail button on the map or an alliance editor (`apps/userscript/src/ui/rail.ts`) |
| **Key** | A keyboard shortcut (`packages/shared/src/shortcuts.ts`) |

"Everyone" means every painter on both builds. Storage: `caelestis.state.v2` is the main record
(`apps/userscript/src/settings.ts:59`); others are named per row.

## 1. Switches (global)

All in `packages/ui/src/settings/GlobalSettings.svelte`, defaults in
`apps/userscript/src/settings.ts:496-511` unless noted. Every row here appears in **Settings** and
**Popup** unless the Places column says otherwise.

### Notifications

| Label | Changes | Default | Who | Places | Change |
| --- | --- | --- | --- | --- | --- |
| Template regressions | Toast when a template loses progress | Off | Everyone | Settings, Popup | Once |
| Sustained griefing | Toast when damage continues | Off | Everyone | Settings, Popup | Once |
| Userscript updates | Toast when a new version is out | On | Userscript only (`ui/settings-controller.ts:126`, `extension/popup.ts:19`) | Settings | Once |
| Action feedback | Progress and success toasts; errors always show | Off | Everyone | Settings, Popup | Once |

### Contribution

| Label | Changes | Default | Who | Places | Change |
| --- | --- | --- | --- | --- | --- |
| Report my activity | Sends paint activity to servers whose templates cover it | On | Everyone | Settings, Popup | Once |
| Share tiles | Sends fetched tiles to servers whose templates cover them | On | Everyone | Settings, Popup | Once |

### Painters

Each row below "Show other painters" is disabled until the row it refines is on
(`GlobalSettings.svelte:48-51`).

| Label | Changes | Default | Who | Places | Change |
| --- | --- | --- | --- | --- | --- |
| Share where I am | Publishes this tab's viewport and drafts to the server | On | Everyone | Settings, Popup | Once |
| Show other painters | Draws painters and claims at all | On | Everyone | Settings, Popup, **Rail**, **Key `Q`** | While painting |
| Show painters' viewports | Their viewports and drafts | On | Everyone | Settings, Popup | Sometimes |
| Fill painters' viewports | Tint inside, not just edges | On; off on touch screens (`settings.ts:220`, `:501`) | Everyone | Settings, Popup | Once |
| Show region claims | Claims, theirs and yours | On | Everyone | Settings, Popup | Sometimes |
| Claims only while painting | Claims only while Wplace's paint drawer is open | Off | Everyone | Settings, Popup | Once |

### Wplace performance

Fixes to Wplace's own client, each on by default, stored as the list switched off in
`caelestis.wplace-patches.v1` (`apps/userscript/src/wplace-switches.ts:13-62`). Everyone; Settings
and Popup; changed once, or when Wplace misbehaves.

| Label | Changes |
| --- | --- |
| Stop idle redraws | Stops Wplace redrawing the map every frame for its hover crosshair |
| Settle event outlines | Stops re-sorting the event outline's layers on every update |
| Download changed tiles only | Checks visible tiles and downloads only changed ones; full refresh about once a minute |
| Reload drafted tiles only | Reloads only tiles whose drafts changed |
| Pick from loaded tiles | Colour picker reads the tile on screen |
| Skip identical tile reads | Skips re-reading identical tile downloads |
| Pause hidden marker animations | Pauses the event marker's animation while hidden |

### Diagnostics

| Label | Changes | Default | Who | Places | Change |
| --- | --- | --- | --- | --- | --- |
| Debug logging | Verbose console output; stored as `caelestisDebug` (`debug.ts:33`) | Off | Everyone | Settings, Popup | Sometimes (bug reports) |
| Performance profiling | Measures CPU, GPU and buffers; `caelestisProfile` (`profile.ts:120`) | Off | Everyone | Settings, Popup. The metrics, **Reset** and **Copy report** appear only in Settings (`SettingsPanel.svelte:247-253`) | Sometimes |

### Accessibility

Stored in `caelestis.wplace-options.v1`, both on (`wplace-switches.ts:80-95`). Applied as opt-out
attributes on `<html>`. In Wplace's panel each row is disabled under Wplace's own Legacy UI or native
cursor setting (`wplace-settings.ts:38-54`).

| Label | Changes | Default | Who | Places | Change |
| --- | --- | --- | --- | --- | --- |
| FalseType font | Wplace's font | On | Everyone | **Wplace**, Popup. Not in Settings (`SettingsPanel.svelte:77-80`) | Once |
| Caelestis cursors | Pointer artwork | On | Everyone | **Wplace**, Popup | Once |

### Dangerous settings

Features that simulate input and trip Pawtect flags. All off; per-switch storage under
`caelestis.setting.simulatedInput.*` (`settings.ts:553`). Table in
`packages/shared/src/simulated-input.ts:48-99`. Everyone; Settings and Popup; changed once. Alliance
canvases ignore these switches (always allowed). The design note says a switch that extends another
is disabled until that one is on (`settings/DESIGN.md`), but no current switch extends another.

| Label | Changes | Flags | Keys it gates |
| --- | --- | --- | --- |
| Keep picking while dragging | Middle-drag picks each template colour it passes | `UntrustedPalette`, `UntrustedPointer` | none |
| Update cursor after flying | Hover square follows the still mouse after a flight | `UntrustedPointer` | none |
| Paint past skipped pixels | Shift+Space keeps painting past skips | `UntrustedPaintHold`, `UntrustedPointer` | none |
| Cycle unfinished colours | Previous/next colour keys click the palette | `UntrustedPalette` | `A`, `D` are greyed out until on |
| Paint key commits drafts | `B` / `Shift+B` click Paint or Swap shade | `UntrustedPaintSubmit` | Committing part of `B`, `Shift+B` |

## 2. Choices

| Label | Options | Default | Who | Places | Change |
| --- | --- | --- | --- | --- | --- |
| Middle-click colour order | Unpainted then mismatched · Mismatched then unpainted | Unpainted first (`settings.ts:466-470`) | Everyone | Settings › Painting only. Not in Popup | Once |
| Visible marker limit | 4,096 · 8,192 · 16,384 · 32,768 · 65,536 · 131,072 | 16,384 (`marker-budget.ts:2-4`) | Everyone | Appearance › Markers (one global value, shown in every canvas's defaults view, not in Gear, `ui/appearance.ts:221`) | Once (a GPU budget) |
| Show everyone's favourites | Own · everyone's | Own | Server admins | Panel › Favourites drawer (`PanelDrawers.svelte:26-35`). **Not stored**: resets on reload (`ui/tree-view.ts:45`) | Sometimes |

The pixel style and colour presets are shortcuts that write appearance values; they are listed in
section 4.

## 3. Connections and tokens

All in Settings › Servers (`SettingsPanel.svelte:143-212`). None in Popup.

| Control | Changes | Who | Change |
| --- | --- | --- | --- |
| Server address + **Add** | Connects a server, up to 32 (`settings.ts:174`) | Everyone | Once per server |
| Your access token + **Connect/Update** | The token this browser sends to that server | Everyone | Once per server |
| **Disconnect** | Forgets the server in this browser | Everyone | Rarely |
| Access tokens: list, label + scope (Read · Report · Admin, default Report) + **Create**, delete, **Load more** | Issues and revokes the server's tokens; a new token shows once in a dialog | Server admins, on an expanded server (`ui/settings-controller.ts:114-116`) | Sometimes |
| **Import from / Send to** the other build | Moves servers and settings between userscript and extension | Painters with both installed (`SettingsPanel.svelte:214-222`) | Once |

## 4. Appearance values

One editor (`packages/ui/src/appearance/AppearanceEditor.svelte`) drawn at three levels:

- **World defaults**: Appearance view of the world panel. World hidden colours are stored apart
  (`settings.ts` `hiddenColours`).
- **Alliance canvas defaults**: Appearance view of an HQ, avatar or banner editor's panel; one record
  per canvas (`allianceSurfaceAppearances`).
- **Per template**: Gear menu. Each group has a **Use defaults** switch; on means the template
  follows its canvas (`ui/overlay-actions.ts:662-677`). Stored per template, local or server
  (`serverTemplatePreferences`).

Defaults from `packages/ui/src/appearance/values.ts:126-155`. Everyone sees all of them. "Rail/Key"
names the rail button or key that flips the same value: a key on the focused template when it owns
the group, else its canvas; a rail button always on the canvas.

### Pixels

| Label | Kind | Default | Rail/Key | Change |
| --- | --- | --- | --- | --- |
| Pixel style | Preset: Small pixel · Full pixel · Corner · Diamond (writes six sliders and the outline) | None active: the default 85% opacity matches no preset (`values.ts:178-258`) | — | Sometimes |
| Contrast outline | Switch | On | Key `R` | While painting |
| Size | Slider | 60% | — | Sometimes |
| Rounding | Slider | 0 | — | Rarely |
| Offset X, Offset Y | Sliders | 0 | — | Rarely |
| Rotation | Slider | 0° | — | Rarely |
| Opacity | Slider | 85% | Keys `1`–`5` set 20–100% | While painting |
| Outline thickness | Slider | 0.4 | — | Rarely |

### Markers

Nested rows are disabled until their parent is on.

| Label | Kind | Default | Rail/Key | Change |
| --- | --- | --- | --- | --- |
| Mark mismatched pixels | Switch | Off | **Rail** (world default on the map; that canvas in an alliance editor), Key `W` | While painting |
| › Size, Thickness | Sliders | 12, 2 | — | Rarely |
| › Colour | Colour | `#ff00ff` | — | Rarely |
| › Include unpainted pixels | Switch | Off | — | Sometimes |
| ›› Only under | Slider, ≤20% of the template | 5% | — | Rarely |
| › Dim other colours | Switch | On | — | Sometimes |
| ›› Faded to | Slider | 100% | — | Rarely |
| ›› Marked in | Colour, or **Same** as the marker | `#ffff00` | — | Rarely |
| Mark selected colour pixels | Switch | Off | Key `X` | While painting |
| › Size, Thickness | Sliders | 12, 2 | — | Rarely |
| › Colour | Colour | `#00e5ff` | — | Rarely |
| Visible marker limit | Choice (section 2) | 16,384 | — | Once |

### Colours

| Label | Kind | Default | Rail/Key | Change |
| --- | --- | --- | --- | --- |
| Colour preset | All · Free · Premium · Owned (writes the visibility list) | All | — | Sometimes |
| Highlight the selected colour | Switch, per canvas; defaults view only, not Gear (`overlay-actions.ts:671`) | Off | **Rail** palette button, Key `S` | While painting |
| Per-colour visibility | One eye per palette colour | All visible | — | Sometimes |

## 5. Keymap

25 rebindable actions in Settings › Keyboard shortcuts, under Painting and Overlay, with one
**Reset** (`SettingsPanel.svelte:226-244`). Defaults from `packages/shared/src/shortcuts.ts:80-166`;
overrides stored as `shortcutOverrides`. Everyone; Settings only (the Popup reads them for the
Dangerous hints but cannot change them); rebound once. `Shift+/` opens a read-only reference with no
pointer path.

| Category | Action | Default |
| --- | --- | --- |
| Painting | Previous / Next unfinished colour | `A` / `D` (inert until Cycle unfinished colours is on) |
| Painting | Open or commit paint draft · shade swap | `B` · `Shift+B` |
| Painting | Cancel paint draft | `Esc` |
| Painting | Jump to selected colour | `F` |
| Painting | Hold to peek at the map | `G` |
| Painting | Undo / Redo drafted pixels (hold) | `Cmd/Ctrl+Z` / `Cmd/Ctrl+Shift+Z` |
| Overlay | Caelestis panel | `C` |
| Overlay | Light / dark theme (Wplace's theme) | `N` |
| Overlay | Claim mode | `M` |
| Overlay | Other painters and claims | `Q` |
| Overlay | Toggle contrast rings | `R` |
| Overlay | Selected colour only | `S` |
| Overlay | Template display menu | `T` |
| Overlay | Template visibility | `V` |
| Overlay | Mismatch markers | `W` |
| Overlay | Selected-colour markers | `X` |
| Overlay | Overlay opacity 20 / 40 / 60 / 80 / 100% | `1`–`5` |
| Overlay | Keyboard shortcuts | `` ` `` or `Shift+/` |

## 6. Remembered state with no settings screen

Stored in `caelestis.state.v2` (`settings.ts:119-170`) and changed by using the interface, not by a
setting row. Listed because a layout or settings overhaul may want to give some of them a home.

| State | Changed by | Default |
| --- | --- | --- |
| Panel width | Dragging the panel's left edge | 320px, clamped 260–720 |
| Tree sort | Sort menu | Custom order |
| Tree filters | Filter menu | None |
| Collapsed rows, custom order | Expanding and dragging rows | — |
| Hidden scopes | Eyes on folders and server rows | All visible |
| Local folders | Tree | — |
| Template studio window positions | Moving the studio's windows | Studio default |
| Wplace theme | Key `N` (stored by Wplace) | Wplace's |

## Proposed category tree

**A proposal for Mia to decide.** Nested like iOS Settings: each line is a row, `›` opens a page.
Appearance stays its own top-level place. Rail buttons and keys stay as quick ways to flip a value,
but every value gets exactly one home in this tree.

```text
Settings
├─ Servers ›                      one row per server, + Add server
│   └─ <server> ›                 status and version · Your access token · Disconnect
│       └─ Access tokens ›        admins only: list, create, revoke
├─ Notifications ›                Template regressions · Sustained griefing ·
│                                 Userscript updates (userscript) · Action feedback
├─ Painters ›                     Show other painters
│                                 ├ Show viewports › Fill viewports
│                                 └ Show region claims › Only while painting
├─ Privacy and sharing ›          Share where I am · Report my activity · Share tiles
├─ Painting ›                     Middle-click colour order
│   └─ Simulated input ›          the five Dangerous switches, intro and flags kept
├─ Keyboard ›                     the 25 bindings by category · Reset ·
│                                 Show keyboard reference (gives it a pointer path)
├─ Wplace ›
│   ├─ Accessibility ›            FalseType font · Caelestis cursors
│   ├─ Theme                      Light · Dark (gives `N` a pointer path)
│   └─ Performance ›              the seven fixes · Visible marker limit
└─ About ›                        version · Import from / Send to the other build ·
    └─ Diagnostics ›              Debug logging · Performance profiling (metrics, Reset, Copy)

Appearance                        per canvas: the world, or this alliance canvas
├─ Pixels ›                       style · contrast outline · size … opacity
├─ Markers ›                      mismatched › … · selected colour › …
└─ Colours ›                      preset · highlight the selected colour · per-colour eyes
    (per template: the gear menu keeps the same three groups with Use defaults)
```

What the tree changes, and the choices it leaves open:

1. **Painters is split from sharing.** "Share where I am" sends, the rest shows; sending sits with
   the other two things Caelestis sends to servers. Open: keep them together as today.
2. **Dangerous settings move under Painting** as "Simulated input", since every switch is a painting
   helper. Open: keep them top level so the warning stays prominent.
3. **Visible marker limit moves from Appearance to Wplace › Performance.** It is a GPU budget shared
   by every canvas, not a look. Open: keep it under Markers.
4. **Accessibility rows and the theme get a Caelestis home** while staying in Wplace's panel. Open:
   whether Caelestis should list Wplace-owned settings at all.
5. **The popup shows the same tree.** Rows that need a tab (Servers, Painting, Keyboard, profiling
   metrics) either appear disabled with a note or are left out. Open: which.
6. **Alliance editors.** Settings is world-only today. Open: whether an alliance panel shows the
   whole tree or only Appearance.

## Sources

Repo paths at `4c89be86`.

- `packages/ui/src/settings/`: `DESIGN.md`, `model.ts`, `GlobalSettings.svelte`, `SettingsPanel.svelte`
- `packages/ui/src/appearance/`: `AppearanceEditor.svelte`, `model.ts`, `values.ts`, `DESIGN.md`
- `packages/ui/src/elements/ExtensionSettings.element.svelte`, `packages/ui/src/panel/PanelDrawers.svelte`
- `packages/shared/src/shortcuts.ts`, `packages/shared/src/simulated-input.ts`
- `apps/userscript/src/`: `settings.ts`, `shortcuts.ts`, `keyboard-shortcuts.ts`, `global-settings.ts`,
  `wplace-settings.ts`, `wplace-switches.ts`, `wplace-theme.ts`, `debug.ts`, `profile.ts`,
  `marker-budget.ts`, `extension/popup.ts`
- `apps/userscript/src/ui/`: `rail.ts`, `appearance.ts`, `overlay-actions.ts`, `settings-controller.ts`,
  `tree-rows.ts`, `tree-local-rows.ts`, `tree-view.ts`, `panel.ts`
- `apps/docs/vault/Use Caelestis/Settings-and-shortcuts.md`
- `docs/research/caelestis-surfaces.md` on `research/caelestis-surfaces`
