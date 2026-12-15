# Review round 2: gemini-4-neon

Reviewed `docs/wiki-rewrite` at `0a15a88d`. Paths are relative to `apps/docs/vault/` unless they start with `apps/` or `packages/`.

## Verdict

**8.5 / 10.** 90 of 96 active stories in `mapping.md` are covered, 6 are partial, none missing (FS26, NS21 and AS27 are archived in Past events).

Biggest remaining problems:

1. Two P0 errors in Reference: Troubleshooting reverses overlap priority, and Settings and the Glossary conflate **Selected colour** with **Target markers**.
2. Traps mid-task: the Cloudflare archive URL lacks `/backend/v1`; **Preview grid view** only exists when the panel is popped out; the alliance editor has **Appearance** in its header, not a rail; the Painters drawer count is described as server-wide.
3. Stale kept images and one impossible capture marker.

## User stories short of covered

| Id | Status | Gap |
| --- | --- | --- |
| FS32, NS30, AS36 | partial | R-9: Cloudflare archive URL omits `/backend/v1`. |
| FS33, AS28 | partial | R-1 and R-2 on Troubleshooting. |
| AS2 | partial | R-18: Android gets one table row and desktop wording. |

## Findings

### Reference/Troubleshooting.md

- **R-1 · P0 · Inaccurate** (line 32). "Check that no visible template above it in the list covers the same pixels." Templates lower in the list draw on top (`apps/userscript/src/templates/catalog.ts:297-331`, `occlusion.ts:299`). Fix: "below it in the list".
- **R-2 · P1 · Inaccurate** (line 114). "Its online total can include people elsewhere on the same server." The drawer shows `{presence.online} nearby`, and `online` is `peers.length` of nearby sessions (`apps/userscript/src/presence-client.ts:823-829`, `packages/ui/src/panel/PanelDrawers.svelte:189`). Fix: the drawer counts and lists painters near your viewport; pan towards a teammate elsewhere.
- **R-3 · P1 · Visual** (line 70). The capture marker asks for the Servers list row behind an open server page, which can't exist: the page replaces the list (`packages/ui/src/settings/SettingsPanel.svelte:217-266`). Fix: drop that part, or ask for two captures.

### Reference/Settings-and-shortcuts.md

- **R-4 · P0 · Inaccurate** (lines 47-49). **Selected colour** is the **Show only the selected colour** filter (`S`, palette button) that hides every other colour, not a marker kind. **Target markers** mark unfinished pixels that need the colour selected in Wplace's paint drawer (`apps/userscript/src/features.ts:110-129`, `packages/ui/src/appearance/AppearanceEditor.svelte:37`, `packages/ui/src/appearance/values.ts:19,100,190`, `apps/userscript/src/ui/rail.ts:135-143`).
- **R-5 · P2 · Structure** (line 43). The **Capture lobby** row links the archived Territory page. Keep the row, drop the link.

### Reference/Glossary.md

- **R-6 · P0 · Inaccurate** (lines 84-86). Same conflation as R-4, and omits **Template markers**. The four kinds: **Template markers** (pixels that still need paint), **Mismatch markers** (wrong colour), **Target markers** (unfinished pixels needing the selected colour), **Overflow markers** (drafted pixels a template doesn't need) (`values.ts:19,604-610`, `AppearanceEditor.svelte:35-38`).
- **R-7 · P2 · Inaccurate** (lines 46, 117). "the foot of Wplace's profile menu": the menu has docks between rows too (`apps/userscript/src/ui/profile-menu.ts:26-46`).
- **R-8 · P2 · Incomplete** (line 62). Favourite: "A server template" → "A template"; Local templates can be favourited (`apps/userscript/src/ui/tree-menu.ts:475`).

### Run a server/Back-up-restore-and-move.md

- **R-9 · P1 · Inaccurate** (line 131). "For Cloudflare, use the backend Worker's address." The self-hosted Worker sets `BASE_PATH = "/backend"` with no `ROOT_HOST`, so the bare address 404s (`apps/backend/wrangler.self-hosted.example.toml:72`, `apps/backend/src/worker.ts:53-64,92-98`). Fix: Worker address followed by `/backend/v1`, here and in Restore step 2.

### Your templates/Organise-your-library.md

- **R-10 · P1 · Incomplete** (line 84). **Preview grid view** only appears after **Pop out menu** (`packages/ui/src/panel/Panel.svelte:128-129`, `packages/ui/src/tree/TreeToolbar.svelte:40`).
- **R-11 · P2 · Incomplete** (line 15). On a server and its folders, **New template** and **New folder** need an **Admin** token (`apps/userscript/src/ui/tree-rows.ts:274,330`, `tree-server-rows.ts:164-169`).

### Paint/Paint-an-alliance-canvas.md

- **R-12 · P1 · Reader context** (line 27). The linked marker section says the rail's foot, but the alliance editor panel has no rail; **Appearance** sits in its header (`apps/userscript/src/ui/panel.ts:170`, `packages/ui/src/panel/Panel.svelte:255-266`).

### Your templates/Bring-templates-in.md

- **R-13 · P1 · Inaccurate** (lines 21-25). The table implies a Blue Marble PNG imports directly. Every PNG opens in the template studio, pre-placed and named, and needs **Save** (`apps/userscript/src/ui/tree-import.ts:202-204`, `template-studio.ts:592-605`).
- **R-14 · P2 · Incomplete** (lines 13, 49). Touch screens hide row hover buttons; press and hold the row (`packages/ui/src/tree/TemplateTree.svelte:653-654`).

### Paint/Make-the-overlay-readable.md

- **R-15 · P2 · Inaccurate** (line 12). **Template markers** has no on/off switch; only Mismatch, Target and Overflow do (`values.ts:604-610`, `AppearanceEditor.svelte:191-197,219`).

### Paint/Prepare-an-image.md

- **R-16 · P1 · Visual** (lines 39, 47, 72). Kept `studio/picker.png`, `crop.png`, `panels.png` show the toolbar without **Opacity** (`packages/ui/src/studio/TemplateStudio.svelte:381-390`). Add recapture markers.

### Start here/iPhone-and-iPad.md

- **R-17 · P1 · Visual** (lines 27-29). `ios/ios-userscripts-05-move.png` circles **Copy**, not **Move**, and shows duplicate downloads. Add a recapture marker.

### Start here/Install.md

- **R-18 · P1 · Incomplete** (lines 16, 25-32). Android gets one table row; add a note that Android painters use Firefox for Android (Chrome on Android has no extensions) and install from Firefox Add-ons there.

## Places that need a visual

1. Make the overlay readable, Set up markers: the **Appearance** editor itself (marker groups, presets including **Diamond**, **Measured in**, **Contrast ring**).
2. Export, back up or move, Save part of the map as an image: **Snapshot from canvas** with its selection toolbar and **Export to PNG**.
3. Manage a template's history, Warnings: a regression or griefing row with ⚠️ and the moon's warning badge.
4. Keep Caelestis up to date, Desktop userscript: the "Caelestis v… is available." toast with **Update userscript**.
5. Find what's left to paint, Paint only what a template needs: a short GIF of `Shift+Space` painting only matching pixels.
