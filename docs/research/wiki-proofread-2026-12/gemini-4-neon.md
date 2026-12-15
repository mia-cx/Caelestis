# Caelestis Wiki Proofread — `gemini-4-neon`

## 1. Verdict

The wiki already reads more cleanly than most technical docs and covers the core solo-painter and Docker self-hosting journeys, but recent releases (userscript 1.14–1.17+, frontend 1.2–1.3, backend 2.0–2.1, and pending changesets) have broken key instructions and left major shipped features undocumented. Most critically, **Settings** was redesigned into nested pages (moving **Servers**, **Accessibility**, **Performance**, **About → Diagnostics**, and **Painting → Danger zone**), yet almost every page and screenshot still describes the old single-page accordion layout; Cloudflare self-hosting omits the required `SOCIAL_REFRESH` queue; Helm docs omit the restored SQLite + filesystem option; and `Template-studio.md` still claims server replacements lock dimensions. Three whole user-facing features — **Friends**, **Finish calendar**, and the **World timelapse** (`archive.caelest.is`) — plus **folder ZIP export**, **overlapping template priority**, and **macOS Safari** have no documentation at all. Visually, over 25 referenced screenshots predate the pixel-UI, panel-rail, nested-Settings, condensed-tree-buttons, and calendar-backfill updates (including several that directly contradict the text beside them), and 13 more stale PNGs sit orphaned in `apps/docs/vault/images/`. Structurally, group-admin workflows (publishing, backfill, banning, linked accounts, tokens, server branding) are scattered across five pages in two sections, including a general moderation tool (**Linked accounts**) buried inside the expired Territory Weekend `Event-servers.md` page.

---

## 2. User stories

| Reader | Task ("I want to…") | Status | Where it breaks |
| --- | --- | --- | --- |
| Solo painter | Install Caelestis on Chrome or Firefox | Partly covered | Desktop install reuses an iOS screenshot showing an old rail position and an alarm badge; no path for Safari on macOS. |
| Solo painter | Install Caelestis on Safari (macOS) | Missing | `Install.md` links only Firefox, Chrome, and iPhone/iPad; `apps/safari` macOS 13+ TestFlight setup is undocumented. |
| Solo painter | Install Caelestis on iPhone or iPad | Partly covered | Official TestFlight app gets two lines and zero screenshots, buried above a 7-screenshot legacy Userscripts guide; doesn't explain TestFlight. |
| Solo painter | Move settings from the userscript to the extension | Partly covered | `Install.md` tells readers to open **Settings** without telling them the transfer buttons live under **Settings → About**. |
| Solo painter | Turn an image into a template and place it on Wplace | Covered | Works end-to-end, though `Getting-started.md` screenshot shows a connected server and old UI, and `Template-studio.md` leans on unexplained colour-science jargon. |
| Solo painter | Import `.wplace`, Blue Marble, or ZIP batches | Covered | Accurate for single files and ZIPs, though the screenshot beside Local shows a removed row icon. |
| Solo painter | Capture or snapshot existing canvas art to PNG/template | Covered | Steps and labels match current code. |
| Solo painter | Organise, filter, sort, and stack overlapping templates | Partly covered | `Templates.md` misnames **Fly to** as **Go to**, misnames the **Lifecycle** filter as "states", omits **overlapping template z-order** (1.15.0), and shows pre-condensation row icons. |
| Solo painter | Export a template or an entire folder as a ZIP | Partly covered | Individual export is covered; exporting a folder, Local, or server as one ZIP of `.wplace` or `.png` files is missing. |
| Solo painter | Back up and restore my Local template library | Covered | Documented in `Templates.md`, though archive size/entry limits are omitted. |
| Solo painter | Style overlay pixels, markers, and colours while painting | Partly covered | `Overlay-and-painting.md` calls the map `⋮` button a "gear", omits the **Diamond** pixel preset, links to **Dangerous settings** instead of **Settings → Painting → Danger zone**, and lacks visuals for the new Appearance editor, overflow markers, hide-art, and Measure. |
| Solo painter | Customise map controls, panel rail, and profile menu (**Edit layout**) | Partly covered | Buried inside `Wplace-panel.md`, Default layout list omits **Friends** and **Finish calendar**, and has zero screenshots. |
| Solo painter | Estimate time to a Wplace level / set a charges-full reminder | Partly covered | Level calculator is buried at the end of `Wplace-panel.md` with no visual; charge countdown has no visual on desktop or iOS. |
| Solo painter | Place a template on an alliance HQ, avatar, or banner | Partly covered | Works, though `Alliance-canvases.md` omits the selected-colour rail toggle, links to old "Dangerous settings", and its 2026-11-19 captures predate the alliance target-marker button. |
| Solo painter | Keep a **Friends** list with notes, tags, CSV sync, and pixel-card shortcuts | Missing | Entire feature (`.changeset/friends-list.md`) has no docs anywhere in the wiki. |
| Solo painter | Browse the archived world canvas timelapse (`archive.caelest.is`) | Missing | Entire app (`.changeset/timelapse-first-release.md`) has no docs or link anywhere in the wiki. |
| Group painter | Connect to a group's server (invite link or manual address + token) | Partly covered | Invite link works; manual steps break because Settings is now nested (**Settings → Servers → `<server>`**), there is no accordion or **Back to templates** button, and screenshots show old UI and `caelestis.mia.cx`. |
| Group painter | Track shared progress, pace graphs, and when templates finish | Partly covered | **Finish calendar** is completely missing; `Progress-and-collaboration.md` screenshot shows a Local template without the new progress graph. |
| Group painter | See nearby painters, share my viewport, and claim regions | Partly covered | Sharing settings path is outdated (split into **Other painters** and **Privacy and sharing**); doesn't mention the map-edge **Claims** button. |
| Group painter | Browse shared templates, timelapses, and stats on the web dashboard | Partly covered | Text is mostly current, but 6 of 11 dashboard screenshots show the pre-pixel UI and the old **Install the userscript** header button. |
| Group painter | Join or host a Territory Weekend capture lobby | Partly covered | Detailed, but cites 30 November 2026 in future tense (past as of 15 December 2026) and uses stale `"this version of Caelestis"` phrasing. |
| Group lead / admin | Manage shared templates (publish, replace, resize, move, progress dates, Finished/Frozen) | Partly covered | `Template-studio.md` falsely claims replacing a server template locks its dimensions; admin actions are split across `Templates.md`, `Template-studio.md`, and `Progress-and-collaboration.md`. |
| Group lead / admin | Backfill template or folder history from Eralyon | Partly covered | Text describes the new dotted calendar, but the screenshot beside it shows the old dropdown; Eralyon and "season 0" are undefined. |
| Group lead / admin | Create and revoke access tokens / invite links | Partly covered | Path says "expand the server" instead of **Settings → Servers → `<server>`**; screenshots show the old accordion and rounded UI. |
| Group lead / admin | Customise server name, branding, home copy, and Discord link | Partly covered | `Self-hosting.md` says to click **Edit server details** directly on the server row and shows a stale cropped screenshot; the action now lives inside the server's `⋮` menu. |
| Group lead / admin | Moderate painters (ban/unban and inspect **Linked accounts**) | Partly covered | Split across two unrelated pages: banning is nested under `Nearby painters` in `Progress-and-collaboration.md`, while **Linked accounts** is buried inside the temporary `Event-servers.md` page even though it works on every server. |
| Self-hoster | Deploy with Docker Compose (SQLite, PostgreSQL, CNPG, S3/RustFS) | Partly covered | Compose steps are solid, but Wplace connection steps and screenshots are outdated, and `Troubleshooting.md` mixes Docker failures into painter docs. |
| Self-hoster | Deploy on Cloudflare Workers | Partly covered | Blocked at deploy: `Deploy-on-Cloudflare.md` omits creating the `SOCIAL_REFRESH` Cloudflare Queue and updating its producer/consumer names in `wrangler.self-hosted.toml`. |
| Self-hoster | Deploy on Kubernetes with Helm | Partly covered | Says Helm only supports PostgreSQL + S3, omitting the restored SQLite + filesystem on PersistentVolumeClaim support. |
| Self-hoster | Back up, upgrade, roll back, or migrate a server with server archives | Partly covered | `Storage-and-backups.md` archive CLI build command omits `...` (`pnpm --filter @caelestis/backend... build`) and `pnpm install`; Helm SQLite backup/upgrade notes are missing. |

---

## 3. Findings

### `apps/docs/vault/index.md`

#### 1. Landing-page hero screenshot shows pre-pixel UI and old panel layout
- **Category**: Missing or wrong visual
- **Severity**: P1
- **Location**: `apps/docs/vault/index.md`, line 9 (`images/overview/templates-and-overlay.png`)
- **Problem**: The first visual on the entire docs site shows the old rounded UI, puts Appearance and Settings in the panel header, lacks the Caelestis moon logo and **Reload tiles** button, and has no panel rail.
- **Evidence**: `packages/ui/src/panel/Panel.svelte:239-277` renders `<Logo />`, **Reload tiles**, **Pop out menu**, and moves **Appearance**, **Settings**, and **Edit layout** to the panel rail (`apps/userscript/src/ui/panel.ts:213-271`).
- **Fix**: Recapture `images/overview/templates-and-overlay.png` in the current pixel UI with the panel rail visible and the Default layout on the map.

#### 2. Landing-page task table omits Friends, Finish calendar, and World timelapse
- **Category**: Incomplete
- **Severity**: P1
- **Location**: `apps/docs/vault/index.md`, "Start painting" table (lines 15–25)
- **Problem**: Readers arriving to manage friends, check when server templates will finish, or browse the world timelapse have no route from the home page.
- **Evidence**: Shipped/pending in `.changeset/friends-list.md`, `.changeset/finish-calendar.md`, `.changeset/timelapse-first-release.md`, and `apps/userscript/src/features.ts:94-108`.
- **Fix**: Add task rows for Friends, Finish calendar, and the world timelapse (`archive.caelest.is`), and add a brief row or section for group admins managing a shared server.

#### 3. Landing page exposes storage backends while omitting Kubernetes
- **Category**: Structure
- **Severity**: P2
- **Location**: `apps/docs/vault/index.md`, "Run a server" (lines 29–31)
- **Problem**: Line 29 names Docker and Cloudflare but leaves out Kubernetes (`Kubernetes-with-Helm`), while line 31 lists internal storage acronyms (`SQLite, PostgreSQL, CNPG, and S3`) before the reader has even opened `Self-hosting`.
- **Evidence**: `apps/docs/vault/Run a server/Kubernetes-with-Helm.md` is a peer deployment path in `Run a server/index.md:8`.
- **Fix**: Mention Docker, Cloudflare, and Kubernetes on line 29 and drop the storage-adapter list from the landing page (leave it in `Self-hosting`).

---

### `apps/docs/vault/Start here/index.md`

#### 4. Duplicate `order: 2` in `Start here/` frontmatter
- **Category**: Structure
- **Severity**: P2
- **Location**: `apps/docs/vault/Start here/iPhone-and-iPad.md:3` and `apps/docs/vault/Start here/Getting-started.md:3`
- **Problem**: Both pages declare `order: 2`, leaving sidebar order between "Getting started" and "Caelestis on iPhone and iPad" unspecified.
- **Evidence**: `Install.md` (`order: 1`), `iPhone-and-iPad.md` (`order: 2`), `Getting-started.md` (`order: 2`), `Connect-to-a-server.md` (`order: 3`).
- **Fix**: Sequence uniquely (`Install`: 1, `iPhone-and-iPad`: 2, `Getting-started`: 3, `Connect-to-a-server`: 4) or put Getting started at 2 and iPhone/iPad under Install or at 4.

---

### `apps/docs/vault/Start here/Install.md`

#### 5. Build-transfer instructions omit **Settings → About**
- **Category**: Inaccurate
- **Severity**: P0
- **Location**: `apps/docs/vault/Start here/Install.md`, "Move from the userscript to the extension" (line 29): `"open **Settings** on Wplace with both enabled. In the extension, **Import from userscript** replaces the extension's settings..."`
- **Problem**: Opening **Settings** shows a category list, not the transfer buttons. Readers won't find **Import from userscript** or **Send to userscript** unless told to open **About**.
- **Evidence**: `packages/ui/src/settings/SettingsPanel.svelte:226-237, 329-340` renders `Import from ${other}` and `Send to ${other}` only on `page === 'about'`.
- **Fix**: Change to `"open **Settings → About** on Wplace with both enabled."`

#### 6. No installation path for Safari on macOS
- **Category**: Incomplete
- **Severity**: P1
- **Location**: `apps/docs/vault/Start here/Install.md`, lines 8–22
- **Problem**: `Install.md` links Firefox, Chrome, and "Safari on iPhone or iPad", leaving macOS Safari users with no instructions even though Caelestis ships a macOS 13+ Safari extension app on TestFlight.
- **Evidence**: `apps/safari/README.md:3, 11-14, 33-34` and `DIRECTION.md:21` ("Safari gets the same extension build through the Xcode wrapper in `apps/safari`, for macOS, iOS, and iPadOS").
- **Fix**: Add a Safari (macOS) option alongside Chrome and Firefox (linking TestFlight and Safari → Settings → Extensions), or broaden `iPhone-and-iPad.md` to Safari on Apple devices with clear macOS vs iOS/iPadOS sections.

#### 7. Desktop install reuses an iOS screenshot with a stale rail position and alarm badge
- **Category**: Missing or wrong visual
- **Severity**: P1
- **Location**: `apps/docs/vault/Start here/Install.md`, step 2 (line 19, `images/ios/ios-caelestis-button.png`)
- **Problem**: Reuses a mobile capture showing messy background scribbles, a red `1` alarm badge on the moon (confusing for a brand-new user with no server), and the moon in the old top-right rail below Wplace's Overlays button. In the Default layout, Wplace's Overlays is hidden and the Caelestis moon sits at bottom-right beside **Favorite places**.
- **Evidence**: `apps/userscript/src/ui/layout-items.ts:255, 274` (`br: [['c-menu', 'w-favourites']]`, `hidden: ['w-overlays']`); `apps/docs/vault/Development/Documentation-screenshots.md:13`.
- **Fix**: Capture a clean desktop screenshot of the Wplace map controls showing the Caelestis moon (with no alarm badge) in its Default bottom-right position beside Favorite places.

#### 8. Passive, wordy migration sentence
- **Category**: Phrasing
- **Severity**: P2
- **Location**: `apps/docs/vault/Start here/Install.md`, step 2 (line 26): `"An extension without saved settings takes over the userscript's server connections, tokens and settings. The page reloads after the transfer."`
- **Problem**: "An extension without saved settings" reads like an internal condition rather than what happens to the reader.
- **Evidence**: `apps/docs/vault/Start here/Install.md:26`.
- **Fix**: `"On reload, a fresh extension copies your server connections, tokens and settings from the userscript and reloads the page."`

---

### `apps/docs/vault/Start here/iPhone-and-iPad.md`

#### 9. Legacy Userscripts workaround overshadows the official Safari app
- **Category**: Structure
- **Severity**: P1
- **Location**: `apps/docs/vault/Start here/iPhone-and-iPad.md`, lines 6–52
- **Problem**: The recommended Caelestis TestFlight app gets one 2-sentence paragraph and zero visuals, while the fallback **Userscripts** extension takes 38 lines and 7 screenshots. Readers skimming the page see the Userscripts screenshots first and assume that's the main install path.
- **Evidence**: `apps/safari/README.md:14-34` documents the native SwiftUI setup guide (including the picture-in-picture walkthrough) and Charges-full notifications.
- **Fix**: Make the native Caelestis app a clear numbered section with screenshots (install TestFlight → join link → enable in Safari → allow on `wplace.live` → optional notifications), and demote **Install with Userscripts** to an "Alternative: older iOS or without TestFlight" section.

#### 10. Missing screenshots for the native iOS app and stale moon button capture
- **Category**: Missing or wrong visual
- **Severity**: P1
- **Location**: `apps/docs/vault/Start here/iPhone-and-iPad.md`, lines 6–12 and line 46 (`images/ios/ios-caelestis-button.png`)
- **Problem**: Neither the native iOS app setup nor **Notifications → Charges full** (nor the countdown bell icon) has a screenshot, and step 7 uses `images/ios/ios-caelestis-button.png` with an alarm badge and old button placement.
- **Evidence**: `apps/safari/README.md:15-28`, `apps/userscript/src/ui/layout-items.ts:255`.
- **Fix**: Add screenshots of the Caelestis iOS app's Notifications toggle and the countdown bell in Safari, and replace `ios-caelestis-button.png` with a clean capture in the Default layout.

#### 11. TestFlight is not explained to first-time iOS painters
- **Category**: Reader context
- **Severity**: P2
- **Location**: `apps/docs/vault/Start here/iPhone-and-iPad.md`, line 6: `"On iOS or iPadOS 18 or later, install the Caelestis app through [TestFlight](...)"`
- **Problem**: Painters who have never beta-tested an iOS app don't know TestFlight is a free Apple app they install from the App Store first.
- **Evidence**: `apps/docs/vault/Start here/iPhone-and-iPad.md:6`.
- **Fix**: `"Install Apple's free TestFlight app from the App Store, then open the [Caelestis TestFlight invite](https://testflight.apple.com/join/7fCg824A) to install Caelestis."`

---

### `apps/docs/vault/Start here/Getting-started.md`

#### 12. First-run screenshot contradicts the "no server needed" promise and shows old UI
- **Category**: Missing or wrong visual
- **Severity**: P1
- **Location**: `apps/docs/vault/Start here/Getting-started.md`, line 13 (`images/getting-started/placed-template.png`)
- **Problem**: The screenshot shows the pre-pixel rounded panel (no logo, no Reload tiles, no panel rail) AND displays `"Wiki example server"` underneath Local, contradicting line 6 (`"Local templates work without a server"`). Step 1 also has no visual showing where **Local → Create from image** lives.
- **Evidence**: `apps/docs/vault/Development/Documentation-screenshots.md:27` (don't substitute populated/extra state for first-run results); `packages/ui/src/panel/Panel.svelte:239-277`.
- **Fix**: Recapture `placed-template.png` in the current pixel UI with only **Local** present and the panel rail visible, and add a small capture of Local's menu showing **Create from image**.

#### 13. Touch/mobile readers have no way to "Right-click Local"
- **Category**: Incomplete
- **Severity**: P1
- **Location**: `apps/docs/vault/Start here/Getting-started.md`, step 1 (line 8): `"Right-click **Local** and choose **Create from image**."`
- **Problem**: `iPhone-and-iPad.md:44` sends mobile painters directly here, where step 1 assumes a desktop right-click and omits both press-and-hold and the `⋮` Actions menu button (and **New template** button).
- **Evidence**: `packages/ui/src/tree/TemplateTree.svelte:166-204, 340-344` (press-and-hold on touch, kebab `Actions for Local` button on hover/desktop).
- **Fix**: Say `"Open **Local**'s menu (right-click, press and hold on touch, or click its **⋮** button) and choose **Create from image**."`

#### 14. First-time painter context gap when placing pixels
- **Category**: Reader context
- **Severity**: P2
- **Location**: `apps/docs/vault/Start here/Getting-started.md`, "Paint a pixel" (lines 17–18)
- **Problem**: Tells a brand-new painter to `"Place a draft pixel where the template asks for that colour"` without explaining that each small coloured square inside a map cell is the template colour to paint, or mentioning `Shift` painting / middle-click picking as the immediate next win.
- **Evidence**: `packages/ui/src/appearance/values.ts:137-162` (default template marker is a 0.6 art-pixel square in each cell).
- **Fix**: Add one clause explaining what the coloured squares in each cell mean, and add a one-line pointer to holding `Shift` to stay inside the selected colour.

---

### `apps/docs/vault/Start here/Connect-to-a-server.md`

#### 15. Manual connection steps describe the removed Settings accordion and non-existent **Back to templates** button
- **Category**: Inaccurate
- **Severity**: P0
- **Location**: `apps/docs/vault/Start here/Connect-to-a-server.md`, steps 1–4 and "Change or remove a connection" (lines 13–49)
- **Problem**: Three breaks block the manual connection flow:
  1. Step 1 says to open **Settings**, then Step 2 jumps straight into entering a server address — skipping the mandatory click on **Servers** in the Settings list.
  2. Step 3 and "Change or remove a connection" tell the reader to `"click the name to expand them"` / `"expand the connected server"`, but servers are no longer accordions — clicking a server row opens a dedicated subpage.
  3. Step 4 (line 41) says `"click **Back to templates** in the header"`. There is no such button; the header back link steps back one level at a time (**Servers** → **Settings** → **Caelestis**).
- **Evidence**: `packages/ui/src/settings/SettingsPanel.svelte:226-260` (root nav list → `Servers` page → `server:<url>` subpage); `packages/ui/src/panel/Panel.svelte:187-208, 301-305` (`previousTitle` returns the parent page title or `'Caelestis'`).
- **Fix**: Update steps 1–4 to: Open **Settings** (bottom of panel rail) → open **Servers** → add address → click the server row to open its page → enter token and click **Connect** → step back via the header (or click **Settings** on the rail again to toggle back to the template tree, `Panel.svelte:147`).

#### 16. All four connection screenshots are stale, and one shows the retired `caelestis.mia.cx` domain
- **Category**: Missing or wrong visual
- **Severity**: P1
- **Location**: `apps/docs/vault/Start here/Connect-to-a-server.md`, lines 23, 31, 37, 43 (`connection-add-address.png`, `connection-expand-server.png`, `connection-enter-token.png`, `server-connection.png`)
- **Problem**: `connection-add-address.png` shows the old rounded UI AND types `https://caelestis.mia.cx` (retired in frontend 1.0.1 in favour of `caelest.is`). `connection-expand-server.png`, `connection-enter-token.png`, and `server-connection.png` all show the old left-arrow accordion under `Servers` instead of the nested-page rows with right chevrons and dedicated server subpage. Step 1 also lacks a visual of **Settings** on the panel rail.
- **Evidence**: `packages/ui/src/settings/SettingsPanel.svelte:238-298`; `apps/frontend/CHANGELOG.md:70` (`caelestis.mia.cx` redirects to `caelest.is`).
- **Fix**: Recapture all four images in the current pixel UI using an example domain (`https://templates.example.org`), showing the **Servers** page with right-chevron rows and the opened server subpage, plus a rail capture for step 1.

#### 17. Developer jargon ("complete endpoint") in a painter guide
- **Category**: Reader context
- **Severity**: P2
- **Location**: `apps/docs/vault/Start here/Connect-to-a-server.md`, step 2 (line 21): `"For a normal site address, Caelestis adds /backend automatically. If the owner gave you a complete endpoint, enter that instead."`
- **Problem**: A painter joining a group's server does not know what "a complete endpoint" means or whether their URL is one.
- **Evidence**: `apps/docs/vault/Start here/Connect-to-a-server.md:21`.
- **Fix**: `"Paste the address your server owner gave you (such as https://templates.example.org or a full URL ending in /backend). For a plain site address, Caelestis adds /backend automatically."`

---

### `apps/docs/vault/Use Caelestis/index.md`

#### 18. Territory Weekend removal date has passed but is written in the future tense
- **Category**: Inaccurate
- **Severity**: P1
- **Location**: `apps/docs/vault/Use Caelestis/index.md`, line 16: `"Territory Weekend only; removed after the event ends on 30 November 2026 at 16:00 UTC."`
- **Problem**: As of 15 December 2026, 30 November 2026 is two weeks in the past, yet the wording says "ends on" and "removed after" while the feature remains in the codebase.
- **Evidence**: Current date `2026-12-15`; `apps/userscript/src/features.ts:77-83` still registers `capture-lobby`.
- **Fix**: Confirm with the owner whether Territory Weekend docs should be removed/archived now or reworded to reflect the event's current status.

#### 19. Section task table omits Friends, Finish calendar, folder ZIP export, and World timelapse
- **Category**: Incomplete
- **Severity**: P1
- **Location**: `apps/docs/vault/Use Caelestis/index.md`, lines 8–19
- **Problem**: None of the new user stories (**Friends**, **Finish calendar**, **Export folder as ZIP**, **World timelapse**) appear in the `Use Caelestis` router table.
- **Evidence**: `.changeset/friends-list.md`, `.changeset/finish-calendar.md`, `.changeset/export-folder-zip.md`, `.changeset/timelapse-first-release.md`.
- **Fix**: Add task rows for Friends, Finish calendar, folder export/backup, and World timelapse once their pages/sections are added.

---

### `apps/docs/vault/Use Caelestis/Wplace-panel.md`

#### 20. Default layout description omits Friends and Finish calendar on the right edge
- **Category**: Inaccurate
- **Severity**: P1
- **Location**: `apps/docs/vault/Use Caelestis/Wplace-panel.md`, "Save and switch layouts" (line 45): `"**Measure**, **Claims** and **Other painters** sit on the right."`
- **Problem**: In the Default layout, the right-edge dock holds five controls, not three: **Measure**, **Claims**, **Other painters**, **Friends**, and **Finish calendar**. Also doesn't note that the Caelestis moon starts at bottom-right beside **Favorite places**.
- **Evidence**: `apps/userscript/src/ui/layout-items.ts:252, 255` (`r: [['c-measure', 'c-claims', 'c-painters', 'c-friends', 'c-finish-calendar']]`, `br: [['c-menu', 'w-favourites']]`).
- **Fix**: Update line 45 to list all five right-edge controls and note the Caelestis moon's default bottom-right spot.

#### 21. Panel overview omits the Favourites/Painters drawers and panel resizing
- **Category**: Incomplete
- **Severity**: P1
- **Location**: `apps/docs/vault/Use Caelestis/Wplace-panel.md`, lines 8–21
- **Problem**: The table skips the collapsible **Favourites** and **Painters** drawers pinned to the bottom of the panel, the panel's own rail toggles (**Tile borders**, **Art outside templates**), and dragging the panel's inner edge to resize it.
- **Evidence**: `packages/ui/src/panel/PanelDrawers.svelte:22-195`; `packages/ui/src/panel/Panel.svelte:215-234`.
- **Fix**: Add rows or brief bullets for the **Favourites** and **Painters** drawers, the panel rail, and resizing the docked panel.

#### 22. Popout screenshot shows old header; Edit layout and Level calculator have no visuals
- **Category**: Missing or wrong visual
- **Severity**: P1
- **Location**: `apps/docs/vault/Use Caelestis/Wplace-panel.md`, line 19 (`images/panel/popout-preview-grid.png`), lines 23–49
- **Problem**: `popout-preview-grid.png` shows the pre-rail popout header (Appearance and Settings icons at top right instead of on the panel rail, and no moon logo). Meanwhile, **Edit layout** (a purely spatial drag-and-drop workflow with docks, Hidden tray, size popover, and profile-menu stage) and **Level calculator** have zero screenshots.
- **Evidence**: `packages/ui/src/panel/Panel.svelte:239-277`; `packages/ui/src/layout/EditLayout.svelte:202-296`; `apps/userscript/src/ui/level-calculator.ts:114-140`.
- **Fix**: Recapture `popout-preview-grid.png` with the current header and panel rail; add screenshots of Edit layout active on the map (showing docks, the Layout/Hidden dialog, and the size/Hide popover) and the Level calculator inside Wplace's profile menu.

#### 23. Three unrelated tasks are bundled into `Wplace-panel.md`
- **Category**: Structure
- **Severity**: P1
- **Location**: `apps/docs/vault/Use Caelestis/Wplace-panel.md`, lines 23–49 ("Edit layout", "Estimate the time to a level")
- **Problem**: A painter wanting to rearrange Wplace buttons or check how long until level 100 won't expect those guides inside a page titled "Wplace panel".
- **Evidence**: `Wplace-panel.md` is 60% Edit layout + Level calculator and only 40% panel overview.
- **Fix**: Give **Customise your Wplace layout** (Edit layout + named layouts + profile-menu widgets like the Level calculator) its own task page, or make `Wplace-panel.md` a concise panel tour that links out.

---

### `apps/docs/vault/Use Caelestis/Templates.md`

#### 24. Action is misnamed **Go to** instead of **Fly to**
- **Category**: Inaccurate
- **Severity**: P0
- **Location**: `apps/docs/vault/Use Caelestis/Templates.md`, lines 58 and 80 (`**Go to**`)
- **Problem**: Both the action table and the Seven Seals Events section tell readers to choose **Go to**, but the tree row button and context menu say **Fly to**.
- **Evidence**: `apps/userscript/src/ui/tree-rows.ts:79` (`label: 'Fly to'`), `apps/userscript/src/ui/tree-menu.ts:395, 468` (`label: 'Fly to'`), `apps/userscript/src/ui/tree-wplace-rows.ts:156, 204` (`flyToAction`).
- **Fix**: Replace **Go to** with **Fly to** on lines 58 and 80.

#### 25. Folder / Local / server ZIP export is completely missing
- **Category**: Incomplete
- **Severity**: P1
- **Location**: `apps/docs/vault/Use Caelestis/Templates.md`, "Move, replace or export artwork" (lines 54–65)
- **Problem**: Only single-template **Export .png** and **Export .wplace** are documented. Exporting an entire folder, Local, or a server as one ZIP of `.wplace` or `.png` files (with subfolders preserved as directories) is missing.
- **Evidence**: `.changeset/export-folder-zip.md`, `apps/userscript/src/ui/tree-menu.ts:450-460`, `apps/userscript/src/application/folder-export.ts:38-58`.
- **Fix**: Document that **Export .wplace** and **Export .png** also appear on **Local**, servers, and folders, downloading one ZIP whose directories match the folder tree (and skipping unplaced templates with a warning).

#### 26. Overlapping template priority (z-order) is undocumented
- **Category**: Incomplete
- **Severity**: P1
- **Location**: `apps/docs/vault/Use Caelestis/Templates.md`, "Organise your library" (lines 39–49)
- **Problem**: Nowhere in the wiki does it explain that when two visible templates overlap, only the higher one in the tree draws, shows mismatches, and counts toward progress. Painters who drag templates to reorder them don't know tree order controls overlap priority.
- **Evidence**: `apps/userscript/CHANGELOG.md` 1.15.0 (`7bac00a`: `"Where templates overlap, only the top one is drawn and checked: a template's pixels under a visible template above it no longer draw, show mismatches or count toward its progress."`).
- **Fix**: Add a clear note in "Organise your library" (and cross-reference from `Overlay-and-painting.md`) explaining that dragging a template higher puts it on top where templates overlap.

#### 27. Outdated row-control description and wrong filter category name ("states")
- **Category**: Inaccurate
- **Severity**: P1
- **Location**: `apps/docs/vault/Use Caelestis/Templates.md`, lines 41 and 46
- **Problem**: Line 41 (`"Hover a row for its controls. Right-click to open its menu..."`) omits the new condensed row buttons — specifically the `⋮` Actions menu button on every row and the **New template** dropdown button on folders/roots. Line 46 lists `"states"` as a filter category, whereas the UI labels it **Lifecycle**.
- **Evidence**: `.changeset/tree-row-buttons.md`; `apps/userscript/src/ui/tree-rows.ts:50-82`; `packages/ui/src/tree/TemplateTree.svelte:334-345`; `packages/ui/src/tree/FilterMenu.svelte:18` (`lifecycle: 'Lifecycle'`).
- **Fix**: Describe the visible row buttons (**New template**, **New folder**, **Fly to**, **⋮** menu, **Expand progress**, eye) and change `"states"` to **Lifecycle**.

#### 28. Six screenshots on `Templates.md` are stale and show removed controls
- **Category**: Missing or wrong visual
- **Severity**: P1
- **Location**: `apps/docs/vault/Use Caelestis/Templates.md`, lines 13, 43, 50, 52, 66, 68
- **Problem**:
  - `images/getting-started/import-template.png` (line 13): old rounded UI; circles a direct upload-file icon on the Local row that no longer exists (replaced by **New template** menu).
  - `images/templates/row-actions.png` (line 43): old rounded UI; shows old row icons (magnifying glass, tag, copy-to-server) instead of **Fly to** + `⋮` menu + expand progress.
  - `images/templates/filters.png` (line 50): old rounded UI; omits **Lifecycle** and **Alarms** sections.
  - `images/templates/sort-and-filter.png` (line 52): old rounded UI.
  - `images/templates/export-menu.png` (line 66): shows **`Go to`** instead of **`Fly to`** and lacks the kebab button on the row.
  - `images/getting-started/placement-controls.png` (line 68): old rounded circular confirm/cancel buttons.
- **Evidence**: `apps/userscript/src/ui/tree-rows.ts:50-82`, `apps/userscript/src/ui/tree-menu.ts:395, 468`, `packages/ui/src/tree/FilterMenu.svelte:17-18`.
- **Fix**: Recapture all six screenshots in the current pixel UI; also add a capture showing **Back up** / **Restore backup** and folder ZIP export in a folder/root menu.

#### 29. Server-admin template management is mixed into the painter's library page
- **Category**: Structure
- **Severity**: P1
- **Location**: `apps/docs/vault/Use Caelestis/Templates.md`, "Manage shared artwork" (lines 70–75)
- **Problem**: Solo and group painters don't see **Publish**, **Unpublish**, **Move to folder**, **Replace artwork**, or **Replace from image**; meanwhile group admins must jump between `Templates.md`, `Template-studio.md`, and `Progress-and-collaboration.md` to manage shared templates.
- **Evidence**: `apps/userscript/src/ui/tree-menu.ts:296-347` gates all of those actions on `hasServerAdminToken(target.server)`.
- **Fix**: Move shared-template administration into a dedicated **Manage a shared library** (group-admin) guide, keeping a one-line link from `Templates.md`.

#### 30. Minor omissions on backups, confirmations, and Replace artwork
- **Category**: Incomplete
- **Severity**: P2
- **Location**: `apps/docs/vault/Use Caelestis/Templates.md`, lines 25–27, 41, 72
- **Problem**: Backup section doesn't note backup limits (`apps/userscript/src/application/environment-backup.ts:30-44, 97-100`: max entries, pixels, and file size) or that backups are per-canvas (world vs alliance); Delete confirmations now confirm on `Enter` and cancel on `Escape` (`.changeset/confirm-on-enter.md`); and **Replace artwork** (line 72) accepts any Local template on the same surface regardless of dimensions (`apps/userscript/CHANGELOG.md` 1.14.0 `3eeb3b5`).
- **Evidence**: `apps/userscript/src/application/environment-backup.ts:30-100`; `.changeset/confirm-on-enter.md`; `apps/userscript/CHANGELOG.md:99`.
- **Fix**: Add one sentence each where relevant when rewriting.

---

### `apps/docs/vault/Use Caelestis/Template-studio.md`

#### 31. False claim that replacing a server template keeps its dimensions
- **Category**: Inaccurate
- **Severity**: P0
- **Location**: `apps/docs/vault/Use Caelestis/Template-studio.md`, "Revise server artwork" (line 65): `"A replacement keeps the template's dimensions."`
- **Problem**: Directly contradicts current behaviour. Server template replacements no longer lock size; a new image starts fitted inside the existing template's footprint, and the admin is free to resize, stretch, crop, or grow/shrink it.
- **Evidence**: `apps/userscript/src/ui/template-studio.ts:96, 580-588` (`/** The template's current size, which a new image starts inside. */`, `setScale(...)`); `apps/userscript/CHANGELOG.md` 1.14.0 (`aa83344`, `3eeb3b5`).
- **Fix**: Replace with: `"A new image starts fitted inside the template's current footprint, and you can resize, crop, or reposition it freely before clicking **Replace template**."`

#### 32. Unexplained colour-science jargon in "Adjust tones and dither"
- **Category**: Reader context
- **Severity**: P1
- **Location**: `apps/docs/vault/Use Caelestis/Template-studio.md`, lines 36–55
- **Problem**: A painter preparing pixel art hits unexplained terms — `OKLab`, `OKLCH lightness`, `Serpentine scan`, `Palette fit`, `Histogram`, `Waveform`, `Parade`, `Vectorscope`, `CIE chromaticity` — with no guidance on when or why to use them.
- **Evidence**: `apps/docs/vault/Use Caelestis/Template-studio.md:36, 46, 48-55`.
- **Fix**: Frame each control by the problem it solves (e.g., "If skin tones or gradients look banded, add a **Dither** algorithm; if dark areas crush to black, adjust **Levels** or **Curves**; open **Scopes** only when comparing how closely output colours match the source").

#### 33. Dense combined step for Levels and Curves
- **Category**: Phrasing
- **Severity**: P2
- **Location**: `apps/docs/vault/Use Caelestis/Template-studio.md`, step 1 (line 42)
- **Problem**: Packs two separate effects (**Levels** and **Curves**) and six control names into a single five-sentence step.
- **Evidence**: `apps/docs/vault/Use Caelestis/Template-studio.md:42`.
- **Fix**: Split into concise bullets per effect so painters only read the adjustment they need.

#### 34. Missing visuals for Studio Opacity popover and phone bottom sheet
- **Category**: Missing or wrong visual
- **Severity**: P2
- **Location**: `apps/docs/vault/Use Caelestis/Template-studio.md`, lines 28 and 59
- **Problem**: Line 28 introduces the toolbar **Opacity** control and line 59 describes the phone bottom sheet, neither of which appears in the existing 11 studio captures.
- **Evidence**: `packages/ui/src/studio/TemplateStudio.svelte:389-406, 496-514`.
- **Fix**: Add a compact capture of the **Opacity** popover on the toolbar (and optionally a phone-width studio sheet).

---

### `apps/docs/vault/Use Caelestis/Overlay-and-painting.md`

#### 35. Calls the map overlay menu button a "gear" instead of the three-dot (`⋮`) button
- **Category**: Inaccurate
- **Severity**: P0
- **Location**: `apps/docs/vault/Use Caelestis/Overlay-and-painting.md`, "Change one template" (line 31): `"Open the template’s display menu with its gear on the map."`
- **Problem**: Readers look for a gear icon beside their template on the map, but the button displays a three-dot kebab (`⋮`) icon.
- **Evidence**: `apps/userscript/src/ui/overlay-menu.ts:761-768` (`icon: 'kebab'`, `label: '${template.name} display options'`).
- **Fix**: Change to `"Open the template's display menu with its **⋮** button beside the template on the map (or press \`T\`)."`

#### 36. Template marker presets omit **Diamond**
- **Category**: Inaccurate
- **Severity**: P1
- **Location**: `apps/docs/vault/Use Caelestis/Overlay-and-painting.md`, "Set up markers" table (line 13): `"Use **Presets** to try full, corner or small pixels."`
- **Problem**: Misses the **Diamond** preset shipped in 1.15.0 (which also sets a contrast outline by default, unlike Full pixel and Corner).
- **Evidence**: `packages/ui/src/appearance/values.ts:441-472` (`Small pixel`, `Full pixel`, `Corner`, `Diamond`); `apps/userscript/CHANGELOG.md:74`.
- **Fix**: List all four presets: **Small pixel**, **Full pixel**, **Corner**, and **Diamond**.

#### 37. Outdated **Dangerous settings** links
- **Category**: Inaccurate
- **Severity**: P1
- **Location**: `apps/docs/vault/Use Caelestis/Overlay-and-painting.md`, lines 45, 49, 71
- **Problem**: Points readers to **Dangerous settings**, whereas in Wplace's Settings panel the page is **Settings → Painting → Danger zone**.
- **Evidence**: `packages/ui/src/settings/SettingsPanel.svelte:108, 357`.
- **Fix**: Update label and anchor to **Danger zone** (`Settings → Painting → Danger zone`).

#### 38. Omits default marker states, overlapping templates, and opacity-key fallback
- **Category**: Incomplete
- **Severity**: P1
- **Location**: `apps/docs/vault/Use Caelestis/Overlay-and-painting.md`, lines 11–18, 41–53, 69–71
- **Problem**: Doesn't tell painters that **Overflow markers** start **on** while Mismatch and Target start **off** (`values.ts:194-198`); omits that where templates overlap, only the top visible template draws and shows markers (`CHANGELOG.md` 1.15.0 `7bac00a`); and omits that opacity keys `1`–`5` adjust the default opacity when the active template uses defaults or none is in view (`CHANGELOG.md` 1.15.0 `ae0a480`).
- **Evidence**: `packages/ui/src/appearance/values.ts:194-198`; `apps/userscript/CHANGELOG.md:78, 84`.
- **Fix**: Note default on/off states in the marker table and add one sentence on overlapping templates and opacity keys.

#### 39. Stale screenshots and missing visuals for the new Appearance editor, Overflow markers, Hide art, Measure, Tile borders, and Charge countdown
- **Category**: Missing or wrong visual
- **Severity**: P1
- **Location**: `apps/docs/vault/Use Caelestis/Overlay-and-painting.md`, lines 20–68
- **Problem**:
  - `images/overlay/colour-visibility.png` (line 39) shows the old rounded UI.
  - `images/painting/colour-work.png` (line 53) shows the old rounded UI and a distant map view where markers are barely visible (violates `Documentation-screenshots.md:19`).
  - Zero visuals for the redesigned **Appearance** editor (with shape picker and two-zoom **Zoomed out / Zoomed in** preview), **Overflow markers**, **Hide art outside templates**, **Measure a distance**, **Tile borders**, and the **Charge countdown** chip.
- **Evidence**: `packages/ui/src/appearance/AppearanceEditor.svelte:183-228`, `apps/userscript/src/ui/rail.ts:173-221`, `apps/userscript/src/ui/charge-forecast.ts:17-55`.
- **Fix**: Replace the two stale screenshots and add targeted captures for the unified Appearance editor, Overflow markers, Hide art outside templates, Measure, and Charge countdown.

#### 40. Convoluted colour-picking exception sentence
- **Category**: Phrasing
- **Severity**: P2
- **Location**: `apps/docs/vault/Use Caelestis/Overlay-and-painting.md`, line 43: `"On a pixel you drafted, Wplace picks your draft's colour, unless you middle-click with **Keep picking while dragging** on."`
- **Problem**: Stacked clauses make a simple rule hard to parse on first read.
- **Evidence**: `apps/docs/vault/Use Caelestis/Overlay-and-painting.md:43`.
- **Fix**: `"On a pixel you already drafted, Wplace picks your draft colour instead of the template colour (unless **Keep picking while dragging** is on and you middle-click)."`

---

### `apps/docs/vault/Use Caelestis/Alliance-canvases.md`

#### 41. Outdated **Dangerous settings** reference and missing selected-colour toggle on the alliance rail
- **Category**: Inaccurate
- **Severity**: P1
- **Location**: `apps/docs/vault/Use Caelestis/Alliance-canvases.md`, lines 18 and 20
- **Problem**: Line 20 links to **Dangerous settings** instead of **Danger zone** (`SettingsPanel.svelte:108, 357`). Line 18 says `"Use the editor rail to toggle mismatch markers or target markers for that canvas"` but omits the **Show only the selected colour** button, which is the first toggle on the alliance rail.
- **Evidence**: `apps/userscript/src/ui/rail.ts:519-551` (`selected-colour`, `mismatch-markers`, `target-markers`).
- **Fix**: Include the selected-colour toggle on line 18 and update line 20 to **Danger zone**.

#### 42. Alliance editor captures predate the target-marker rail button
- **Category**: Missing or wrong visual
- **Severity**: P2
- **Location**: `apps/docs/vault/Use Caelestis/Alliance-canvases.md`, lines 12–16 (`hq-editor.png`, `avatar-editor.png`, `banner-editor.png`)
- **Problem**: All three screenshots were captured on 2026-11-19, before userscript 1.17.0 added the target-marker toggle to the alliance editor rail, and stacking three full-editor screenshots in a row adds weight without showing a distinct step each.
- **Evidence**: `apps/userscript/CHANGELOG.md:52` (1.17.0: `"the alliance editor's rail switches its target markers"`).
- **Fix**: Keep one crisp updated HQ capture showing the full alliance rail (panel, selected colour, mismatch, target), plus smaller crops of avatar/banner only if they highlight a real difference.

---

### `apps/docs/vault/Use Caelestis/Progress-and-collaboration.md`

#### 43. Completely omits **Finish calendar** and **Friends**
- **Category**: Incomplete
- **Severity**: P1
- **Location**: `apps/docs/vault/Use Caelestis/Progress-and-collaboration.md` (entire page)
- **Problem**: Two major collaboration/progress tools placed directly on the Default layout's right edge — **Finish calendar** and **Friends** — have zero mention here or anywhere else in the wiki.
- **Evidence**: `.changeset/finish-calendar.md` (`packages/ui/src/finish-calendar/FinishCalendar.svelte`), `.changeset/friends-list.md` & `.changeset/friends-reconcile-sync.md` (`packages/ui/src/friends/FriendsMenu.svelte`, `apps/userscript/src/ui/friend-card.ts`).
- **Fix**: Add a **Finish calendar** section to progress tracking and either a dedicated **Friends** page or section covering adding/editing from Wplace's pixel card, notes/tags, flying to an alliance friend's last pixel, CSV import/export, and browser sync (`Not synced` badge).

#### 44. Outdated sharing settings link and omits map-edge **Claims** button
- **Category**: Inaccurate
- **Severity**: P1
- **Location**: `apps/docs/vault/Use Caelestis/Progress-and-collaboration.md`, lines 77 and 85
- **Problem**: Line 77 links to `[Sharing settings](Settings-and-shortcuts#sharing-and-painters)` — Settings now splits those into **Other painters** and **Privacy and sharing** (`SettingsPanel.svelte:105-106`). Line 85 tells readers to open **Claim a region** from the Painters drawer or press `M`, omitting the **Claims** button on the right edge of the map in the Default layout (`layout-items.ts:252`).
- **Evidence**: `packages/ui/src/settings/SettingsPanel.svelte:105-106`, `apps/userscript/src/ui/layout-items.ts:252`, `apps/userscript/src/ui/rail.ts:223-245`.
- **Fix**: Update the settings reference to **Settings → Other painters** and **Settings → Privacy and sharing**, and mention the **Claims** button on the map's right edge.

#### 45. Four screenshots are stale — and `backfill-running.png` directly contradicts the text beside it
- **Category**: Missing or wrong visual
- **Severity**: P1
- **Location**: `apps/docs/vault/Use Caelestis/Progress-and-collaboration.md`, lines 13, 33, 48, 89
- **Problem**:
  - `images/progress/template-progress.png` (line 13): old rounded UI, shows a Local template (`Strawberry`) without the progress-over-time graph or **Pace window** selector described in line 11 right above it.
  - `images/templates/lifecycle.png` (line 33): old rounded UI, shows **`Go to`** instead of **`Fly to`**, and omits `Progress dates`, `Replace from image`, `Update an area`, and `Export .png`.
  - `images/progress/backfill-running.png` (line 48): shows the old `<select>` dropdown under `Backfill from` (`2025-08-09 22:00 UTC`), directly contradicting step 2 (line 44: `"choose a dotted day on the calendar"`).
  - `images/collaboration/claim-editor.png` (line 89): old rounded UI.
  - Missing visuals for **Progress dates** calendar dialog and the **Painters** drawer (nearby painters, claims, Ban/Banned).
- **Evidence**: `apps/userscript/CHANGELOG.md:19, 28, 50-51`; `packages/ui/src/backfill/Backfill.svelte`; `packages/ui/src/progress-dates/ProgressDates.svelte`; `packages/ui/src/panel/PanelDrawers.svelte:65-195`.
- **Fix**: Recapture all four images in the current pixel UI (using a published server template for `template-progress.png` so the graph shows, and the dotted calendar for backfill), and add captures for **Progress dates** and the **Painters** drawer.

#### 46. Mixes everyday painter tasks with server-admin tools and splits moderation across two sections
- **Category**: Structure
- **Severity**: P1
- **Location**: `apps/docs/vault/Use Caelestis/Progress-and-collaboration.md`, lines 19–51 ("Set progress dates", "Finished, frozen, and warnings", "Backfill") and lines 64–75 ("Ban a painter")
- **Problem**: Half this page is admin-only (progress dates, Finished/Frozen, grief alerts, Eralyon backfill, banning painters), while the other half of moderation (**Linked accounts**) lives in `Run a server/Event-servers.md`. Painters wade through admin workflows; admins can't find all moderation tools in one place.
- **Evidence**: `apps/userscript/src/ui/tree-menu.ts:266-346`, `packages/ui/src/panel/PanelDrawers.svelte:108-134`, `apps/docs/vault/Run a server/Event-servers.md:22-33`.
- **Fix**: Keep painter progress, Favourites, Finish calendar, Nearby painters, and Claims in painter guides; move template lifecycle, progress dates, backfill, banning, and **Linked accounts** into a dedicated group-admin guide.

#### 47. Undefined terms: "Eralyon archive" and "season 0"
- **Category**: Reader context
- **Severity**: P2
- **Location**: `apps/docs/vault/Use Caelestis/Progress-and-collaboration.md`, line 41: `"Import older world-map history from the Eralyon archive on a season 0 server you administer."`
- **Problem**: A group admin who just set up Caelestis doesn't know what the Eralyon archive is (a third-party public archive of historical Wplace canvas snapshots) or how to check whether their server is on season 0.
- **Evidence**: `apps/docs/vault/Use Caelestis/Progress-and-collaboration.md:41`.
- **Fix**: Define both in one clause: `"the Eralyon archive (a public archive of past Wplace canvas snapshots) on a season 0 server (the original Wplace canvas, set by \`SEASON=0\`)"`.

---

### `apps/docs/vault/Use Caelestis/Settings-and-shortcuts.md`

#### 48. Settings menu paths and section names contradict the nested Settings UI
- **Category**: Inaccurate
- **Severity**: P0
- **Location**: `apps/docs/vault/Use Caelestis/Settings-and-shortcuts.md`, lines 7–105
- **Problem**: Nearly every path and section title in the guide is wrong after the iOS-style Settings redesign:
  - **Servers** (line 9): says `"Expand its entry to see the backend version"` — the backend version sits on the list row inside **Settings → Servers**, and clicking a server opens a subpage rather than expanding inline.
  - **Sharing and painters** (lines 38–55): does not exist as one section in the Wplace panel; split into **Other painters** and **Privacy and sharing**.
  - **Keyboard shortcuts** (line 63): page title is **Settings → Keyboard**, not `Settings → Keyboard shortcuts`.
  - **Wplace appearance and performance** (lines 71–77): split into **Settings → Accessibility** (not just Wplace's own accessibility settings) and **Settings → Performance** (not `Wplace performance`).
  - **Diagnostics** (lines 79–87): nested under **Settings → About → Diagnostics**, not top-level `Settings → Diagnostics`.
  - **Dangerous settings** (lines 89–105): nested under **Settings → Painting → Danger zone** in Wplace's panel (only the browser toolbar popup titles it `Dangerous settings`).
- **Evidence**: `packages/ui/src/settings/SettingsPanel.svelte:98-114, 226-237, 308-358`; `packages/ui/src/settings/GlobalSettings.svelte:49-80`.
- **Fix**: Realign every heading and path to the actual nested Settings structure, noting briefly where the extension toolbar popup groups the same switches flat.

#### 49. Missing Settings controls: Visible marker limit, Dark theme, Tile borders, About, and Features inventory
- **Category**: Incomplete
- **Severity**: P1
- **Location**: `apps/docs/vault/Use Caelestis/Settings-and-shortcuts.md`, lines 17–26, 71–78
- **Problem**: Five shipped Settings items are undocumented here:
  1. **Visible marker limit** dropdown under **Settings → Performance** (`SettingsPanel.svelte:323-328`).
  2. **Dark theme** toggle under **Settings → Accessibility** (`SettingsPanel.svelte:317-319`).
  3. **Tile borders** switch under **Settings → Painting** (`SettingsPanel.svelte:352`, `GlobalSettings.svelte:57`) — even though `Overlay-and-painting.md:63` explicitly sends readers to `Settings → Painting` for it!
  4. **Settings → About** (Caelestis version and extension ↔ userscript transfer buttons, `SettingsPanel.svelte:329-341`).
  5. What **Settings → Features** actually controls (19 switches across **Map**, **Markers**, **Painting**, and **Charges**, including **Friends** and **Finish calendar**, `apps/userscript/src/features.ts:58-189`).
- **Evidence**: `packages/ui/src/settings/SettingsPanel.svelte:299-358`; `apps/userscript/src/features.ts:45-189`.
- **Fix**: Document all five in their matching Settings pages.

#### 50. Seven screenshots on `Settings-and-shortcuts.md` are stale, and Settings root / Features have no visuals
- **Category**: Missing or wrong visual
- **Severity**: P1
- **Location**: `apps/docs/vault/Use Caelestis/Settings-and-shortcuts.md`, lines 11, 51, 61, 67, 77, 83, 103
- **Problem**:
  - `server-connection.png` (line 11): old left-arrow accordion rows.
  - `sharing.png` (line 51): old combined Contribution + Painters layout, missing **Fill painters' viewports** (1.16.0).
  - `shortcut-reference.png` (line 61): old rounded UI, missing `Shift+B` (`Open or commit shade swap`), and shows a stray `"Blue"` label peeking in the bottom-left corner.
  - `rebinding.png` (line 67): old `Keyboard shortcuts` heading, missing `Shift+B`.
  - `wplace-performance.png` (line 77): shows extension-popup `Wplace performance` heading and omits **Visible marker limit**.
  - `diagnostics.png` (line 83): old rounded UI and completely omits **Performance profiling**.
  - `dangerous-settings.png` (line 103): shows `Dangerous settings` heading rather than the panel's `Danger zone` page.
- **Evidence**: `packages/ui/src/settings/SettingsPanel.svelte:226-394`; `packages/shared/src/shortcuts.ts:96-100`; `apps/userscript/CHANGELOG.md:68`.
- **Fix**: Capture the new Settings root list, **Features**, **Other painters** / **Privacy and sharing**, updated **Keyboard** & shortcut reference (with `Shift+B`), **Performance** (including Visible marker limit), **About → Diagnostics** (including Performance profiling), and **Painting → Danger zone**.

#### 51. "Pawtect" is used without defining what it is
- **Category**: Reader context
- **Severity**: P1
- **Location**: `apps/docs/vault/Use Caelestis/Settings-and-shortcuts.md`, "Dangerous settings" (line 91): `"Wplace records the listed Pawtect flags with paint submissions."`
- **Problem**: A painter reading this warning has no idea what Pawtect is or why flagging matters, even though the UI itself explains it clearly in one sentence.
- **Evidence**: `packages/ui/src/settings/GlobalSettings.svelte:81` (`"Pawtect, Wplace's anticheat, which are sent with every paint"`).
- **Fix**: Define Pawtect on first mention: `"Pawtect (Wplace's anti-cheat)"` and keep the plain explanation that flags don't auto-ban high-trust accounts but Caelestis can't guarantee safety, so all five start off.

---

### `apps/docs/vault/Use Caelestis/Dashboard.md`

#### 52. Six of eleven dashboard screenshots show the retired rounded UI and old **Install the userscript** button
- **Category**: Missing or wrong visual
- **Severity**: P1
- **Location**: `apps/docs/vault/Use Caelestis/Dashboard.md`, lines 15, 17, 27, 44, 56, 60 (`home.png`, `template.png`, `timelapse.png`, `pace.png`, `colour-progress.png`, `contributions.png`)
- **Problem**: Half the page shows the pre-0.7.0 rounded dashboard right beside newer pixel-UI captures (`timelapse-playhead.png`, `pace-who.png`, `based-on.png`, `contributions-who.png`). Worse:
  - `home.png` and `template.png` show **`Install the userscript`** in the header, contradicting line 9 (`"choose **Install Caelestis** in the dashboard header"`).
  - `template.png` shows `based on: last 30 days`, contradicting line 40 (`"The default is seven days"`).
  - `contributions.png` lacks the **`who`** selector described in line 58.
- **Evidence**: `apps/frontend/src/routes/+layout.svelte:132` (`Install Caelestis`); `apps/frontend/CHANGELOG.md:11, 149` (pixel-grid redesign in 0.7.0, Install Caelestis in 1.3.1).
- **Fix**: Recapture all six images from the current pixel-grid dashboard.

#### 53. Dashboard page omits Linked accounts, theme toggle, timelapse duration presets, and the World timelapse
- **Category**: Incomplete
- **Severity**: P1
- **Location**: `apps/docs/vault/Use Caelestis/Dashboard.md`, lines 19–69
- **Problem**: Does not mention the admin **linked accounts** link in the footer (`+layout.svelte:159-161`, `/admin/accounts`), the light/dark theme toggle in the header (`+layout.svelte:135-138`), the timelapse speed presets (play full history in 10s, 30s, or 1m, `apps/frontend/CHANGELOG.md:99`), or a cross-link to the archived world timelapse at `archive.caelest.is` (`.changeset/timelapse-first-release.md`).
- **Evidence**: `apps/frontend/src/routes/+layout.svelte:135-138, 159-161`; `apps/frontend/CHANGELOG.md:36, 99`; `.changeset/timelapse-first-release.md`.
- **Fix**: Document the timelapse presets and theme toggle in `Dashboard.md`, link to the admin moderation guide for **linked accounts**, and link to `archive.caelest.is` for the full-world archive timelapse.

#### 54. Opening paragraph leads with domain-migration history
- **Category**: Phrasing
- **Severity**: P2
- **Location**: `apps/docs/vault/Use Caelestis/Dashboard.md`, line 5: `"Opening a saved link on caelestis.mia.cx carries your server, token and view settings to caelest.is/frontend. Anything you already saved on caelest.is takes precedence, and the server and token move only together. Links to the official dashboard from before it moved to /frontend still work."`
- **Problem**: Three sentences of migration trivia sit at the very top of the page before telling the reader how to browse artwork.
- **Evidence**: `apps/docs/vault/Use Caelestis/Dashboard.md:5`.
- **Fix**: Keep only the first two sentences in the intro and move the `caelestis.mia.cx` redirect note to the bottom (or drop it once redirects are invisible to users).

---

### `apps/docs/vault/Use Caelestis/Territory-event-capture-lobbies.md`

#### 55. Past event end date still written in future tense, plus stale `"this version of Caelestis"` phrasing
- **Category**: Inaccurate
- **Severity**: P1
- **Location**: `apps/docs/vault/Use Caelestis/Territory-event-capture-lobbies.md`, lines 5 and 82
- **Problem**: Line 5 says `"The event ends on 30 November 2026 at 16:00 UTC."` (two weeks past as of 15 December 2026). Line 82 says `"A one-ended wall needs an event server on this version of Caelestis or later"` — `"this version"` was backend 1.7.10, while the current backend is 2.1.0.
- **Evidence**: Current date `2026-12-15`; `apps/backend/CHANGELOG.md:102` (1.7.10); `apps/backend/package.json:3` (`2.1.0`).
- **Fix**: Either remove/archive the Territory Weekend docs now that the event has ended, or update the date wording and replace `"this version of Caelestis"` with `backend 1.7.10`.

#### 56. Version-compatibility caveats interrupt painter steps
- **Category**: Reader context
- **Severity**: P2
- **Location**: `apps/docs/vault/Use Caelestis/Territory-event-capture-lobbies.md`, lines 28, 54, 59, 80, 82, 95
- **Problem**: Six separate inline notes cite old backend/client versions (`backend 1.11`, `Caelestis 1.9.1 or older`, `backend 1.9`, `"No Ready button"`), cluttering time-sensitive instructions for painters who are almost all on 1.17+.
- **Evidence**: `apps/docs/vault/Use Caelestis/Territory-event-capture-lobbies.md:28, 54, 59, 80, 82, 95`.
- **Fix**: Collapse legacy version compatibility into one short footnote or remove it if the page is kept for future territory events.

---

### `apps/docs/vault/Use Caelestis/Troubleshooting.md`

#### 57. Outdated Settings paths, accordion wording, and obsolete 1.1.0 version note
- **Category**: Inaccurate
- **Severity**: P1
- **Location**: `apps/docs/vault/Use Caelestis/Troubleshooting.md`, lines 16, 28, 89
- **Problem**:
  - Line 16 tells readers to `"Check your Caelestis version in **Settings**"` and `"expand the connection to see the backend version"`, and says `"**Export .png** and the **Dangerous settings** switches require version 1.1.0 or later"` (obsolete — current version is 1.17.1+, and the panel calls it **Danger zone**).
  - Line 28 says `"paste it into the expanded connection"`.
  - Line 89 says `"**Settings → Diagnostics → Debug logging**"` instead of **Settings → About → Diagnostics → Debug logging**.
- **Evidence**: `packages/ui/src/settings/SettingsPanel.svelte:236, 248-253, 330-343`.
- **Fix**: Update to **Settings → About** (client version and **Diagnostics**), **Settings → Servers** (backend version on row; click to open server page), and remove the obsolete 1.1.0 caveat.

#### 58. Stale rounded-UI screenshots (missing Performance profiling)
- **Category**: Missing or wrong visual
- **Severity**: P1
- **Location**: `apps/docs/vault/Use Caelestis/Troubleshooting.md`, lines 30 and 91 (`connection-enter-token.png`, `diagnostics.png`)
- **Problem**: Both screenshots show the pre-pixel UI; `connection-enter-token.png` shows the removed accordion, and `diagnostics.png` omits **Performance profiling**.
- **Evidence**: `packages/ui/src/settings/SettingsPanel.svelte:259-298, 342-350`.
- **Fix**: Reuse the refreshed captures from `Connect-to-a-server.md` and `Settings-and-shortcuts.md`.

#### 59. Self-hoster Docker/database failures sit inside the painter Troubleshooting page
- **Category**: Structure
- **Severity**: P1
- **Location**: `apps/docs/vault/Use Caelestis/Troubleshooting.md`, lines 40–48 and 66–84 ("A container fails to start", "An upgrade failed")
- **Problem**: Painters looking for help inside `Use Caelestis/` hit Docker commands, POSIX lock errors, PostgreSQL pooling, and migration checksums. Meanwhile self-hosters browsing `Run a server/` have no troubleshooting page there.
- **Evidence**: `apps/docs/vault/Use Caelestis/Troubleshooting.md:40-48, 66-84`.
- **Fix**: Move server/container/upgrade troubleshooting into `Run a server/` (or `Deployment-and-upgrades.md`) and link to it with one line at the bottom of the painter `Troubleshooting.md`.

---

### `apps/docs/vault/Run a server/index.md`

#### 60. Expired Territory Weekend date in future tense
- **Category**: Inaccurate
- **Severity**: P1
- **Location**: `apps/docs/vault/Run a server/index.md`, line 10: `"Event-server support will be removed after the event ends on 30 November 2026 at 16:00 UTC."`
- **Problem**: Same expired future-tense date as `Use Caelestis/index.md` (15 December 2026 is past 30 November 2026).
- **Evidence**: Current date `2026-12-15`.
- **Fix**: Update or archive alongside `Event-servers.md` and `Territory-event-capture-lobbies.md`.

#### 61. Section intro skips server branding and moderation guides
- **Category**: Incomplete
- **Severity**: P2
- **Location**: `apps/docs/vault/Run a server/index.md`, lines 6–12
- **Problem**: Points new operators to tokens, upgrades, and backups, but doesn't point them to server branding (**Edit server details**) or moderation (**Linked accounts**, banning painters).
- **Evidence**: `apps/docs/vault/Run a server/index.md:12`.
- **Fix**: Add a link to the group-admin / moderation guide once split out.

---

### `apps/docs/vault/Run a server/Self-hosting.md`

#### 62. **Edit server details** is no longer a button on the server row, and its screenshot is stale and clipped
- **Category**: Inaccurate
- **Severity**: P0
- **Location**: `apps/docs/vault/Run a server/Self-hosting.md`, "Set up the dashboard for your group" step 1 (lines 45–47, `images/self-hosting/edit-server-details-button.png`)
- **Problem**: Step 1 tells admins `"On the server row, choose **Edit server details**"` and shows a screenshot circling a sliders icon directly on the server row. That row button was removed when tree row actions were condensed; **Edit server details** now lives inside the server's `⋮` menu. The screenshot also clips the right-hand eye button in half, violating `Documentation-screenshots.md:17`.
- **Evidence**: `.changeset/tree-row-buttons.md`; `apps/userscript/src/ui/tree-rows.ts:50-74, 330` (server row has only `New template`, `New folder`, and `⋮` menu); `apps/userscript/src/ui/tree-menu.ts:192-199` (`label: 'Edit server details'`).
- **Fix**: Change step 1 to `"Open the server row's menu (right-click or click **⋮**) and choose **Edit server details**"` and replace `edit-server-details-button.png` with an unclipped capture of that menu.

#### 63. Deployment comparison table omits Helm SQLite and filesystem storage
- **Category**: Inaccurate
- **Severity**: P0
- **Location**: `apps/docs/vault/Run a server/Self-hosting.md`, "Choose a deployment" table (line 16): `"Kubernetes | Helm chart with PostgreSQL, such as CNPG, and S3"`
- **Problem**: Falsely restricts Kubernetes to PostgreSQL + S3 even though the Helm chart now supports SQLite and filesystem storage on a PersistentVolumeClaim.
- **Evidence**: `.changeset/helm-sqlite-filesystem.md`; `deploy/helm/caelestis/values.yaml:29-59`.
- **Fix**: Update to `"Helm chart with PostgreSQL + S3, or SQLite + filesystem on a persistent volume"`.

#### 64. Dashboard result screenshot shows old **Install the userscript** button and an active warning banner
- **Category**: Missing or wrong visual
- **Severity**: P1
- **Location**: `apps/docs/vault/Run a server/Self-hosting.md`, line 54 (`images/self-hosting/dashboard-result.png`)
- **Problem**: Shows the retired **`Install the userscript`** header button (now **`Install Caelestis`**) and a bright red `"1 active template warning"` banner that distracts from the custom branding being demonstrated.
- **Evidence**: `apps/frontend/src/routes/+layout.svelte:132`; `apps/docs/vault/Development/Documentation-screenshots.md:19`.
- **Fix**: Recapture `dashboard-result.png` with the current **Install Caelestis** header and no warning banner (and optionally with a custom Discord button visible to illustrate step 2).

#### 65. Acronym "CNPG" used before definition
- **Category**: Reader context
- **Severity**: P2
- **Location**: `apps/docs/vault/Run a server/Self-hosting.md`, lines 14 and 16
- **Problem**: A self-hoster evaluating Docker vs Kubernetes sees `CNPG` twice in the first table before it is ever spelled out as `CloudNativePG` (which only happens in `Docker-Compose-with-CNPG.md`).
- **Evidence**: `apps/docs/vault/Run a server/Self-hosting.md:14, 16, 35`.
- **Fix**: Spell out `CloudNativePG (CNPG)` on first mention.

---

### `apps/docs/vault/Run a server/Authentication-and-tokens.md`

#### 66. Token management path uses old "expand the server" accordion wording
- **Category**: Inaccurate
- **Severity**: P1
- **Location**: `apps/docs/vault/Run a server/Authentication-and-tokens.md`, "Create a token" step 2 (line 20): `"In **Settings**, expand the server and find **Access tokens**."`
- **Problem**: Skips opening **Servers** inside **Settings** and tells the admin to expand an accordion instead of opening the server's page.
- **Evidence**: `packages/ui/src/settings/SettingsPanel.svelte:227, 248, 267-296`.
- **Fix**: `"In **Settings → Servers**, open the server and scroll to **Access tokens**."`

#### 67. Three token-management screenshots are stale
- **Category**: Missing or wrong visual
- **Severity**: P1
- **Location**: `apps/docs/vault/Run a server/Authentication-and-tokens.md`, lines 23, 25, 35 (`create-read-token.png`, `access-tokens.png`, `revoke-token.png`)
- **Problem**: `create-read-token.png` and `revoke-token.png` show the old rounded UI; `access-tokens.png` shows the old expanded accordion inside the Servers list rather than the dedicated server subpage.
- **Evidence**: `packages/ui/src/settings/SettingsPanel.svelte:259-298`.
- **Fix**: Recapture all three from the current pixel-UI server subpage.

#### 68. Admin token scope omits moderation permissions and ban immunity
- **Category**: Incomplete
- **Severity**: P2
- **Location**: `apps/docs/vault/Run a server/Authentication-and-tokens.md`, "Token scopes" table (line 13)
- **Problem**: Does not mention that **Admin** tokens also unlock **Linked accounts** on the dashboard and banning/unbanning painters (and that admin tokens are never blocked by bans).
- **Evidence**: `DIRECTION.md:53-54`; `apps/frontend/src/routes/+layout.svelte:159-161`.
- **Fix**: Add `"moderation (banning and linked accounts)"` to the Admin scope row.

---

### `apps/docs/vault/Run a server/Run-with-Docker.md`

#### 69. Wplace connection instructions skip **Settings → Servers** and use old accordion wording
- **Category**: Inaccurate
- **Severity**: P1
- **Location**: `apps/docs/vault/Run a server/Run-with-Docker.md`, "Connect from Wplace" (lines 75–81)
- **Problem**: Tells the operator to open Settings, enter `http://localhost:3000`, and `"Expand the server if needed"`, skipping **Settings → Servers** and the server subpage.
- **Evidence**: `packages/ui/src/settings/SettingsPanel.svelte:227, 238-298`.
- **Fix**: Update to **Settings → Servers** and link directly to `Connect-to-a-server` rather than duplicating the connection walkthrough.

#### 70. Three screenshots on `Run-with-Docker.md` show the old rounded UI
- **Category**: Missing or wrong visual
- **Severity**: P1
- **Location**: `apps/docs/vault/Run a server/Run-with-Docker.md`, lines 69, 79, 83 (`empty-server.png`, `connection-add-local-address.png`, `connection-enter-token.png`)
- **Problem**: `empty-server.png` shows the old rounded dashboard and **`Install the userscript`** button; the two Settings captures show the old rounded UI and accordion layout.
- **Evidence**: `apps/frontend/src/routes/+layout.svelte:132`; `packages/ui/src/settings/SettingsPanel.svelte:238-298`.
- **Fix**: Recapture all three in the current pixel UI.

#### 71. Missing link to HTTPS reverse-proxy setup when hosting remotely
- **Category**: Incomplete
- **Severity**: P2
- **Location**: `apps/docs/vault/Run a server/Run-with-Docker.md`, line 77 (`"For a server on another machine, use its public HTTPS address instead."`)
- **Problem**: Doesn't mention setting `ORIGIN`, binding behind a reverse proxy, or forwarding WebSockets (only mentioned on `Self-hosting.md:27`), nor linking to `cloudflared` quick-tunnel testing in `Docker-Compose-stacks.md:53`.
- **Evidence**: `compose.yaml:44, 49`; `apps/docs/vault/Run a server/Self-hosting.md:27`.
- **Fix**: Add a brief cross-link to the remote-HTTPS requirements in `Self-hosting.md` and quick-tunnel testing in `Docker-Compose-stacks.md`.

---

### `apps/docs/vault/Run a server/Deploy-on-Cloudflare.md`

#### 72. Omits required Cloudflare Queue creation and configuration (`SOCIAL_REFRESH`) — blocks deploy
- **Category**: Incomplete
- **Severity**: P0
- **Location**: `apps/docs/vault/Run a server/Deploy-on-Cloudflare.md`, "Requirements" (line 11), Step 2 (lines 27–43), Step 3 (lines 54–68)
- **Problem**: `apps/backend/wrangler.self-hosted.example.toml` binds a Cloudflare Queue (`SOCIAL_REFRESH`, queue `caelestis-example-social-refresh`) for both producer and consumer, with a comment `# Create the queue first: wrangler queues create caelestis-example-social-refresh`. `Deploy-on-Cloudflare.md` never mentions Queues in Requirements, never creates the queue in Step 2, and never lists `queues.producers` / `queues.consumers` in Step 3's field table. Following the guide verbatim causes `wrangler deploy` in Step 4 to fail.
- **Evidence**: `apps/backend/wrangler.self-hosted.example.toml:81-91`.
- **Fix**: Add **Queues** (and note Workers Paid plan requirement for Durable Objects + Queues) to Requirements; add `pnpm --dir apps/backend exec wrangler queues create my-caelestis-social-refresh` to Step 2; and add `[[queues.producers]]` / `[[queues.consumers]]` queue name to Step 3's backend table.

#### 73. Step 5 skips **Settings → Servers** and opening the server page
- **Category**: Inaccurate
- **Severity**: P1
- **Location**: `apps/docs/vault/Run a server/Deploy-on-Cloudflare.md`, Step 5 (lines 106–110)
- **Problem**: Tells readers to `"open **Settings** and add the backend's workers.dev address"` without opening **Servers** first, and doesn't mention clicking the server row to open its page for **Access tokens**.
- **Evidence**: `packages/ui/src/settings/SettingsPanel.svelte:227, 238-296`.
- **Fix**: Update to **Settings → Servers**, add the URL, open the server page, connect with `ADMIN_TOKEN`, then create the `Dashboard` Read token.

#### 74. Three screenshots show old rounded UI and retired dashboard button
- **Category**: Missing or wrong visual
- **Severity**: P1
- **Location**: `apps/docs/vault/Run a server/Deploy-on-Cloudflare.md`, lines 108, 112, 128 (`connection-add-worker-address.png`, `create-read-token.png`, `empty-server.png`)
- **Problem**: All three captures are from the old rounded UI, and `empty-server.png` shows **`Install the userscript`**.
- **Evidence**: `apps/frontend/src/routes/+layout.svelte:132`; `packages/ui/src/settings/SettingsPanel.svelte:238-296`.
- **Fix**: Replace with refreshed pixel-UI captures.

#### 75. Assumes `openssl` and `npx` without explaining plan prerequisites
- **Category**: Reader context
- **Severity**: P2
- **Location**: `apps/docs/vault/Run a server/Deploy-on-Cloudflare.md`, lines 11, 49, 84
- **Problem**: Doesn't mention that Durable Objects with SQLite storage and Cloudflare Queues require the Cloudflare Workers Paid plan, so a self-hoster on the free tier only discovers the block halfway through Step 4.
- **Evidence**: `apps/backend/wrangler.self-hosted.example.toml:36-62, 82-90`.
- **Fix**: State in Requirements that a Cloudflare Workers Paid plan is required for Durable Objects and Queues.

---

### `apps/docs/vault/Run a server/Kubernetes-with-Helm.md`

#### 76. Omits restored SQLite and filesystem-on-PVC support in the Helm chart
- **Category**: Inaccurate
- **Severity**: P0
- **Location**: `apps/docs/vault/Run a server/Kubernetes-with-Helm.md`, line 5 (`"Supply a PostgreSQL database, such as a CNPG cluster, and an S3-compatible bucket."`) and lines 19–67
- **Problem**: The Helm chart now supports running SQLite (`database.adapter: sqlite`) and filesystem storage (`storage.adapter: filesystem`) on a PersistentVolumeClaim (`persistence.enabled: true`), alongside PostgreSQL and S3. The guide presents PostgreSQL + S3 as the only option.
- **Evidence**: `.changeset/helm-sqlite-filesystem.md`; `deploy/helm/caelestis/values.yaml:29-59`; `deploy/helm/caelestis/templates/_helpers.tpl:26-27` (`SQLite and filesystem storage require persistence.enabled=true`).
- **Fix**: Document both deployment modes in the intro and configuration table (`database.adapter`, `storage.adapter`, and `persistence.*`), noting that `persistence.enabled: true` is required for SQLite or filesystem storage and requires `ReadWriteOnce` block storage with POSIX locks.

#### 77. Stale empty-dashboard screenshot
- **Category**: Missing or wrong visual
- **Severity**: P1
- **Location**: `apps/docs/vault/Run a server/Kubernetes-with-Helm.md`, line 106 (`images/dashboard/empty-server.png`)
- **Problem**: Shows the old rounded dashboard and **`Install the userscript`** button.
- **Evidence**: `apps/frontend/src/routes/+layout.svelte:132`.
- **Fix**: Replace with the refreshed pixel-UI `empty-server.png`.

#### 78. Omits Traefik IngressRoute example and release-name Service caveat
- **Category**: Incomplete
- **Severity**: P2
- **Location**: `apps/docs/vault/Run a server/Kubernetes-with-Helm.md`, lines 65, 99, 102
- **Problem**: The repo ships `deploy/helm/traefik-ingressroute.example.yaml` beside `cnpg-s3.example.yaml`, but the guide never mentions it; and line 99 hardcodes `service/caelestis-caelestis` without explaining that it matches release name `caelestis`.
- **Evidence**: `deploy/helm/traefik-ingressroute.example.yaml`.
- **Fix**: Mention the Traefik IngressRoute example under Ingress and note the `<release>-caelestis` Service name pattern.

---

### `apps/docs/vault/Run a server/Event-servers.md`

#### 79. **Find linked accounts** is buried inside the temporary Event servers page even though it works on every server
- **Category**: Structure
- **Severity**: P1
- **Location**: `apps/docs/vault/Run a server/Event-servers.md`, "Find linked accounts" (lines 22–33)
- **Problem**: Every Caelestis server records linked accounts for 30 days and exposes `/admin/accounts` to administrators, not only event servers. Putting this guide inside `Event-servers.md` (which `Run a server/index.md` says will be deleted after Territory Weekend) hides a core moderation tool from normal server owners and risks accidental deletion.
- **Evidence**: `DIRECTION.md:54` (`"For moderation, every server records which Wplace accounts connect from which browser and network"`); `apps/frontend/src/routes/+layout.svelte:159-161` (gated only on `app.isAdmin`); `apps/backend/src/routes/telemetry-reads.ts`.
- **Fix**: Move **Find linked accounts** (along with `CLIENT_IP_HEADER` / `server.clientIpHeader` setup) to a permanent server-moderation / administration page, and cross-link it from `Event-servers.md`, `Self-hosting.md`, and `Dashboard.md`.

#### 80. Outdated Settings path, incomplete `/v1/server` capability note, and misleading visibility note
- **Category**: Inaccurate
- **Severity**: P1
- **Location**: `apps/docs/vault/Run a server/Event-servers.md`, lines 10, 11, 15
- **Problem**:
  - Line 15 says `"expand the event server"` instead of **Settings → Servers → `<server>`** (`SettingsPanel.svelte:227, 248`).
  - Line 11 (`"Administrators can see painters from every team, but their lobby list still belongs to their own team"`) implies non-admin painters only see their own team's viewports. Since backend 1.13.0, **every** painter on an event server sees every team's viewports and drafts outside private lobbies.
  - Line 10 notes `capture: 1` without noting `capturePainters: 64` (`apps/backend/src/server/info.ts:8-9`).
- **Evidence**: `apps/backend/CHANGELOG.md:48` (1.13.0 `b90fc3f`); `DIRECTION.md:37`; `apps/backend/src/server/info.ts:8-9`; `packages/ui/src/settings/SettingsPanel.svelte:248`.
- **Fix**: Update line 11 to clarify that every painter sees all teams' public viewports/drafts while lobby lists are per-team; fix the Settings path on line 15; mention `capturePainters`.

#### 81. `create-report.png` is stale, truncated, and lacks context; Linked accounts has no visual
- **Category**: Missing or wrong visual
- **Severity**: P1
- **Location**: `apps/docs/vault/Run a server/Event-servers.md`, lines 17 and 22–30 (`images/capture/create-report.png`)
- **Problem**: `create-report.png` shows the old rounded UI, clips the input value (`Team pain`), and crops so tightly that no surrounding UI locates the form (violating `Documentation-screenshots.md:9`). **Find linked accounts** has no screenshot of the `/admin/accounts` dashboard page.
- **Evidence**: `apps/docs/vault/images/capture/create-report.png`; `apps/docs/vault/Development/Documentation-screenshots.md:9`; `apps/frontend/src/routes/admin/accounts/+page.svelte`.
- **Fix**: Replace `create-report.png` with a pixel-UI capture showing surrounding Access tokens context and an untruncated label; add a sanitised screenshot of the **Linked accounts** page.

#### 82. Log inspection commands assume Kubernetes only
- **Category**: Reader context
- **Severity**: P2
- **Location**: `apps/docs/vault/Run a server/Event-servers.md`, lines 35–70
- **Problem**: All three log commands use `kubectl -n caelestis-event logs ...` with no mention of the Docker Compose equivalent (`docker compose logs backend | grep ...`).
- **Evidence**: `apps/docs/vault/Run a server/Event-servers.md:39-42, 50-53, 63-66`.
- **Fix**: Add a one-line note showing the Docker equivalent (`docker compose logs --since 6h backend | grep ...`).

---

### `apps/docs/vault/Run a server/Storage-and-backups.md`

#### 83. Archive CLI build command omits workspace dependencies (`...`) and `pnpm install`
- **Category**: Inaccurate
- **Severity**: P0
- **Location**: `apps/docs/vault/Run a server/Storage-and-backups.md`, "Move between deployments" step 2 (line 14): `"Build the archive client with \`pnpm --filter @caelestis/backend build\`."`
- **Problem**: `@caelestis/backend`'s `build` script runs `tsc -p tsconfig.json` and depends on workspace packages (`@caelestis/shared`, `@caelestis/storage`, `@caelestis/wire-schema`, `@caelestis/social`). Running `pnpm --filter @caelestis/backend build` on a fresh checkout fails unless dependencies are installed and built first with `...`.
- **Evidence**: `apps/backend/package.json:13, 27-31`; compare `Deploy-on-Cloudflare.md:21-22` (`pnpm install --frozen-lockfile` and `pnpm --filter @caelestis/backend... build`).
- **Fix**: Change to `pnpm install --frozen-lockfile && pnpm --filter @caelestis/backend... build`.

#### 84. Missing backup note for Helm SQLite / filesystem PVCs
- **Category**: Incomplete
- **Severity**: P2
- **Location**: `apps/docs/vault/Run a server/Storage-and-backups.md`, lines 39–70
- **Problem**: Covers Docker SQLite/filesystem volumes, Docker PostgreSQL, and CNPG, but doesn't mention backing up the PersistentVolumeClaim when running SQLite + filesystem on Kubernetes (`persistence.enabled: true`).
- **Evidence**: `.changeset/helm-sqlite-filesystem.md`; `deploy/helm/caelestis/templates/pvc.yaml`.
- **Fix**: Add a brief note explaining that Helm SQLite/filesystem deployments scale `replicaCount=0` before snapshotting or copying the PVC.

#### 85. Awkward double-negative Cloudflare backup warning
- **Category**: Phrasing
- **Severity**: P2
- **Location**: `apps/docs/vault/Run a server/Storage-and-backups.md`, line 7: `"A D1 export plus an R2 copy is not a complete equivalent of the portable backup below."`
- **Problem**: Wordy and doesn't say *why* it's incomplete.
- **Evidence**: `apps/docs/vault/Run a server/Storage-and-backups.md:7`.
- **Fix**: `"Use a server archive below to back up or migrate a Cloudflare server — a D1 export and R2 copy miss Durable Object state."`

---

### `apps/docs/vault/Run a server/Deployment-and-upgrades.md`

#### 86. Helm upgrade section omits SQLite PVC locking requirement
- **Category**: Incomplete
- **Severity**: P1
- **Location**: `apps/docs/vault/Run a server/Deployment-and-upgrades.md`, "Helm" (lines 51–67)
- **Problem**: The two-step `replicaCount=0,migration.enabled=true` upgrade works for both PostgreSQL and SQLite on a `ReadWriteOnce` PVC, but the page doesn't warn SQLite-on-Helm operators not to skip `replicaCount=0` (otherwise the migration Job blocks on volume attachment and SQLite locks).
- **Evidence**: `.changeset/helm-sqlite-filesystem.md`; `deploy/helm/caelestis/values.yaml:59` (`accessModes: [ReadWriteOnce]`).
- **Fix**: Add one sentence explaining why `replicaCount=0` is mandatory before the migration Job, especially with SQLite/filesystem `ReadWriteOnce` volumes.

#### 87. References to past edits ("before this change", "adapter v8") assume reader history
- **Category**: Reader context
- **Severity**: P2
- **Location**: `apps/docs/vault/Run a server/Deployment-and-upgrades.md`, lines 21 and 73
- **Problem**: Line 21 (`"A checkout from before this change builds from source and names :local images"`) and line 73 (`"For frontend configs created with Cloudflare adapter v8..."`) assume the reader knows what "this change" was or which adapter version they used.
- **Evidence**: `apps/docs/vault/Run a server/Deployment-and-upgrades.md:21, 73`.
- **Fix**: Rewrite line 21 in plain current terms (`"If your older checkout built :local images from source, run git pull so Compose switches to published images."`) and move the Cloudflare adapter-v8 note under a clearly labelled `"Upgrading an older Cloudflare frontend config"` note.

---

### `apps/docs/vault/Run a server/Docker reference/Container-images.md`

#### 88. Release-pair asset instructions lack a concrete example
- **Category**: Reader context
- **Severity**: P2
- **Location**: `apps/docs/vault/Run a server/Docker reference/Container-images.md`, line 20: `"The *-dockerhub-image.txt and *-ghcr-image.txt assets contain immutable image references."`
- **Problem**: A self-hoster pinning a release for the first time isn't shown what an immutable `@sha256:...` reference looks like when pasted into `.env`.
- **Evidence**: `apps/docs/vault/Run a server/Docker reference/Container-images.md:20-31`.
- **Fix**: Show a realistic placeholder such as `miacx/caelestis-backend@sha256:<digest>` in the `.env` snippet.

---

### `apps/docs/vault/Run a server/Docker reference/Docker-Compose-stacks.md`

#### 89. Duplicates common Compose commands already documented in `Run-with-Docker.md`
- **Category**: Structure
- **Severity**: P2
- **Location**: `apps/docs/vault/Run a server/Docker reference/Docker-Compose-stacks.md`, lines 39–51 and 57–67
- **Problem**: Repeats `docker compose up -d --wait`, `ps`, `logs`, `down`, and `pull` verbatim from `Run-with-Docker.md`.
- **Evidence**: `apps/docs/vault/Run a server/Run-with-Docker.md:54-63, 98-111`.
- **Fix**: Keep this page focused on choosing stack overlays, setting `COMPOSE_FILE`, and testing with `cloudflared.yaml`, linking back to `Run-with-Docker.md` for standard start/stop/update commands.

---

### `apps/docs/vault/Run a server/Docker reference/Docker-Compose-with-PostgreSQL.md`

#### 90. Inconsistent "Required" value for `SEASON`
- **Category**: Phrasing
- **Severity**: P2
- **Location**: `apps/docs/vault/Run a server/Docker reference/Docker-Compose-with-PostgreSQL.md`, "Parameters" table (line 36): `| SEASON | Set explicitly | The Wplace canvas season. |`
- **Problem**: Every other row says `Yes`; `"Set explicitly"` doesn't say whether it has a default (`0` in `.env.example:6`).
- **Evidence**: `.env.example:6` (`SEASON=0`).
- **Fix**: Change to `"Yes (0 for current canvas)"` or match the phrasing in `Run-with-Docker.md:39`.

---

### `apps/docs/vault/Run a server/Docker reference/Docker-Compose-with-CNPG.md`

#### 91. Omits standard CNPG Secret names
- **Category**: Reader context
- **Severity**: P2
- **Location**: `apps/docs/vault/Run a server/Docker reference/Docker-Compose-with-CNPG.md`, lines 11 and 28
- **Problem**: Mentions `"its CA certificate"` and `"your CNPG application Secret"` without naming CNPG's default `<cluster>-ca` and `<cluster>-app` Secrets (which `Kubernetes-with-Helm.md:36` helpfully provides).
- **Evidence**: `apps/docs/vault/Run a server/Kubernetes-with-Helm.md:36`.
- **Fix**: Mention `<cluster>-app` (credentials) and `<cluster>-ca` (`ca.crt`) so operators can extract them directly.

---

### `apps/docs/vault/Run a server/Docker reference/S3-object-storage.md`

#### 92. Legacy MinIO-to-RustFS migration note interrupts fresh-install instructions
- **Category**: Reader context
- **Severity**: P2
- **Location**: `apps/docs/vault/Run a server/Docker reference/S3-object-storage.md`, line 40
- **Problem**: New self-hosters who never installed MinIO hit a paragraph about `the old s3 volume` and `migration service` in the middle of the RustFS setup section.
- **Evidence**: `apps/docs/vault/Run a server/Docker reference/S3-object-storage.md:38-41`; `deploy/compose/s3.yaml:2-3, 22-24`.
- **Fix**: Keep one parenthetical explaining why the env vars keep `MINIO_*` names, and move the MinIO migration paragraph to a short `"Upgrading from MinIO"` note at the bottom.

---

### Cross-vault / Missing pages & orphaned assets

#### 93. Missing guide: **Friends** list and pixel-card notes
- **Category**: Incomplete
- **Severity**: P1
- **Location**: Missing page under `apps/docs/vault/Use Caelestis/`
- **Problem**: The **Friends** feature has no documentation anywhere in the wiki. Painters need steps for:
  - Opening **Friends** from the map's right edge (`layout-items.ts:252`).
  - Adding/editing friends directly from Wplace's pixel card (**Add friend** / **Edit friend**, showing saved tags and notes, `apps/userscript/src/ui/friend-card.ts:88-108`) or manually by Wplace ID (`packages/ui/src/friends/FriendsMenu.svelte:192, 230-235`).
  - Searching by name, `#id`, alliance, note, or clicking a tag badge (`FriendsMenu.svelte:43-47, 216`).
  - Flying to an alliance friend's last pixel when they share it (`FriendsMenu.svelte:210-212`, `apps/userscript/src/friends-alliance.ts:13`).
  - Importing/exporting **Friends book CSV** files (`FriendsMenu.svelte:190-191, 198`).
  - Browser-account sync reconciliation and what the **Not synced** badge means when exceeding the sync budget (`.changeset/friends-reconcile-sync.md`, `apps/userscript/src/friends.ts:55-67`, `FriendsMenu.svelte:208`).
- **Evidence**: `.changeset/friends-list.md`, `.changeset/friends-reconcile-sync.md`, `apps/userscript/src/friends.ts`, `packages/ui/src/friends/FriendsMenu.svelte`, `apps/userscript/src/ui/friend-card.ts`.
- **Fix**: Add a task-led **Friends** page (or section under collaboration) with visuals of the Friends menu and Wplace pixel card row.

#### 94. Missing guide: **Finish calendar**
- **Category**: Incomplete
- **Severity**: P1
- **Location**: Missing page or section under `apps/docs/vault/Use Caelestis/`
- **Problem**: The **Finish calendar** control on the right edge of the map (`layout-items.ts:252`) has no documentation anywhere in the wiki. Readers need to know what it shows (estimated finish dates for active server templates at their pace, plus finished templates — solid vs hollow dots), how to browse months/days (including keyboard navigation), and that clicking a template in the day list flies to it on Wplace.
- **Evidence**: `.changeset/finish-calendar.md`, `apps/userscript/src/ui/finish-calendar.ts`, `packages/ui/src/finish-calendar/FinishCalendar.svelte:159-216`.
- **Fix**: Document **Finish calendar** in progress tracking (with a screenshot) and link it from `index.md` and `Use Caelestis/index.md`.

#### 95. Missing guide: **World timelapse (`archive.caelest.is`)**
- **Category**: Incomplete
- **Severity**: P1
- **Location**: Missing page or section under `apps/docs/vault/Use Caelestis/`
- **Problem**: The archived Wplace world timelapse app (`apps/timelapse`, published at `archive.caelest.is`) is not mentioned or linked anywhere in the wiki. Readers wanting to watch how an area of Wplace evolved or export a timelapse clip have no guide.
- **Evidence**: `.changeset/timelapse-first-release.md`, `.changeset/timelapse-webgl-fallback.md`, `apps/timelapse/DESIGN.md`.
- **Fix**: Add a short task-led section or page covering `archive.caelest.is` (fly to a location, scrub time, switch map/heatmap/day-night modes, export a clip) and link it from `index.md` and `Dashboard.md`.

#### 96. Group-admin workflows are fragmented across five pages in two top-level sections
- **Category**: Structure
- **Severity**: P1
- **Location**: `Templates.md:70-75`, `Template-studio.md:63-65`, `Progress-and-collaboration.md:19-51, 64-75`, `Self-hosting.md:43-55`, `Authentication-and-tokens.md`, `Event-servers.md:22-33`
- **Problem**: A group lead who has an **Admin** token (and may not be the person hosting Docker/Cloudflare) must piece together six different tasks from five separate pages across `Use Caelestis/` and `Run a server/`.
- **Evidence**: Compare the four reader roles in the project's scope (`Solo painter`, `Group painter`, `Group lead / admin`, `Self-hoster`) against the current 3-folder vault (`Start here/`, `Use Caelestis/`, `Run a server/`).
- **Fix**: In the rewrite, either add a dedicated **Run a group / Administer a server** section or consolidate group-lead tasks (Manage shared templates, Track & backfill history, Tokens & invites, Branding, Moderation: Banning & Linked accounts) into clearly grouped task pages.

#### 97. 13 orphaned, stale PNGs remain in `apps/docs/vault/images/`
- **Category**: Missing or wrong visual
- **Severity**: P2
- **Location**: `apps/docs/vault/images/` (unused files: `overlay/full-pixel-outline.png`, `overlay/marker-settings.png`, `overlay/pixel-style.png`, `overlay/small-pixel-outline.png`, `overlay/template-display-menu.png`, `painting/charge-countdown.png`, `painting/markers-close.png`, `painting/markers-wide.png`, `painting/mismatch-markers.png`, `panel/panel-header.png`, `progress/backfill-folder.png`, `progress/backfill-template.png`, `settings/connection-open-settings.png`)
- **Problem**: Thirteen unreferenced screenshots from earlier UI iterations remain committed in the vault image directory, creating maintenance clutter and risk of re-linking outdated visuals.
- **Evidence**: Verified by scanning all `.md` references across `apps/docs/vault/` (excluding `Development/`).
- **Fix**: Delete the 13 unused files during the rewrite (or replace the ones worth re-introducing, such as `charge-countdown.png` and `connection-open-settings.png`, with fresh pixel-UI captures).

---

## 4. Missing visuals

Ordered highest value first (each item is either a missing capture for a key spatial/UI step or a stale capture that actively misleads readers):

| Priority | Page | Step / section | What the capture should show |
| --- | --- | --- | --- |
| 1 | `Start here/Connect-to-a-server.md` (shared by `Run-with-Docker.md`, `Deploy-on-Cloudflare.md`, `Authentication-and-tokens.md`, `Troubleshooting.md`) | Manual connection & access tokens | Three pixel-UI captures: (a) panel rail with **Settings** highlighted, (b) **Settings → Servers** showing the address field (`https://templates.example.org`), **Add**, and server rows with backend versions and right chevrons (plus a `token` badge on one), (c) an opened server subpage showing the masked token input, **Connect**/**Update**, **Access tokens** list + create form, and **Disconnect**. |
| 2 | `Use Caelestis/Wplace-panel.md` (or new Edit layout page) | Edit layout — arranging docks, Hidden tray, and profile menu | Two captures: (a) Edit layout active on the map showing dashed dock drop zones, the floating **Layout / Name / Hidden / Reset / Cancel / Done** dialog, and a right-clicked item's **S / M / L / Hide** popover; (b) Wplace's profile menu open during Edit layout with the **Level calculator** docked at the bottom. |
| 3 | `Use Caelestis/Overlay-and-painting.md` | Set up markers & Change a marker style | The redesigned pixel-UI **Appearance** editor with **Template markers** or **Mismatch markers** expanded, showing the **Presets** row (including **Diamond**), **Zoomed out / Zoomed in** two-zoom preview, **Measured in**, and **Shape** (Polygon/Star/Cross/Sprite) controls. |
| 4 | `Use Caelestis/Progress-and-collaboration.md` | Backfill a template or folder (step 2) | The **Backfill history** dialog in pixel UI showing the **Backfill from** month calendar with dots marking days that have Eralyon snapshots, alongside snapshot/tile counts and **Backfill** / **Cancel**. |
| 5 | `Use Caelestis/Templates.md` (shared by `Self-hosting.md`, `Progress-and-collaboration.md`) | Import, row controls, export, and **Edit server details** | Three pixel-UI captures: (a) **Local** and a server row hovered to show the condensed buttons (**New template**, **New folder**, **⋮**) and a template row showing **Fly to**, **⋮**, and **Expand progress**; (b) a template's context menu showing **Fly to**, **Mark as…**, **Progress dates**, **Export .wplace / .png**; (c) a server row's context menu highlighting **Edit server details**, **Back up**, and **Restore backup** (unclipped). |
| 6 | `Use Caelestis/Progress-and-collaboration.md` | Read a template's progress | Expanded progress on a published server template or folder in pixel UI showing the progress bar, correct/mismatched/unpainted counts, the **progress-over-time graph** with **Pace window** selector, and the colour breakdown. |
| 7 | `apps/docs/vault/index.md` & `Start here/Getting-started.md` | Hero overview & first local template | Two pixel-UI captures: (a) hero overview with a placed template on Wplace, the Caelestis panel open with moon logo, **Reload tiles**, **Pop out menu**, and the panel rail; (b) a clean first-run `placed-template.png` with **Local** only (no connected server). |
| 8 | `Use Caelestis/Settings-and-shortcuts.md` | Nested Settings overview, Features, Sharing, Performance, Diagnostics, Danger zone | Pixel-UI captures of: (a) top-level **Settings** category list, (b) **Settings → Features** (Map/Markers/Painting/Charges toggles), (c) **Other painters** (including **Fill painters' viewports**) and **Privacy and sharing**, (d) **Performance** (all 7 switches + **Visible marker limit**), (e) **About → Diagnostics** (both **Debug logging** and **Performance profiling**), (f) **Keyboard** & shortcut reference (with `Shift+B`), and (g) **Painting → Danger zone**. |
| 9 | `Use Caelestis/Dashboard.md` (shared by `Run-with-Docker.md`, `Deploy-on-Cloudflare.md`, `Kubernetes-with-Helm.md`, `Self-hosting.md`) | Home, Empty server, Template, Timelapse, Progress & pace, Colour progress, Contributions | Refresh all 7 pre-pixel / old-button dashboard captures (`home.png`, `empty-server.png`, `template.png`, `timelapse.png`, `pace.png`, `colour-progress.png`, `contributions.png`, plus `dashboard-result.png`) so every header shows **Install Caelestis**, `template.png` shows the 7-day default, and `contributions.png` shows the `who` selector. |
| 10 | New **Friends** guide | Pixel-card row & Friends menu | Two pixel-UI captures: (a) Wplace's pixel card with a friend's tags, note, and **Edit friend** button; (b) the open **Friends** popover showing search, tags, note, **Fly to last pixel**, CSV import/export icons, and **Add friend**. |
| 11 | New **Finish calendar** section | Month calendar & day list | The open **Finish calendar** popover showing a month grid with solid (projected) and hollow (finished) dots and a selected day listing templates with their finish times. |
| 12 | `Use Caelestis/Overlay-and-painting.md` | Overflow markers, Hide art outside templates, Measure a distance, Tile borders, Charge countdown | Five focused captures: (a) red `×` overflow markers on a draft outside a template/on a correct pixel; (b) before/after split of **Hide art outside templates**; (c) an active **Measure a distance** line with its pixel/tile readout; (d) 1,000 × 1,000 **Tile borders** over the map; (e) the **Charge countdown** chip above Wplace's Paint button showing the calendar icon. |
| 13 | `Start here/Install.md` & `Start here/iPhone-and-iPad.md` | Finding the Caelestis moon & iOS app setup/notifications | (a) Clean desktop capture of the Caelestis moon (no alarm badge) at bottom-right beside **Favorite places**; (b) iOS Caelestis app showing the **Notifications → Charges full** switch; (c) Safari on iPhone showing the countdown chip with its bell icon. |
| 14 | `Use Caelestis/Progress-and-collaboration.md` & Admin moderation guide | Progress dates, Painters drawer, Claim editor, Linked accounts | Four pixel-UI captures: (a) **Progress dates** calendar dialog; (b) expanded **Painters** drawer showing nearby painters, Fly to, Ban/Banned, and Claims; (c) refreshed pixel-UI `claim-editor.png`; (d) sanitised `/admin/accounts` **Linked accounts** dashboard page showing **Same browser / Same network / Same machine info** groups. |
| 15 | `Use Caelestis/Wplace-panel.md` & `Templates.md` | Popout preview grid, Filters, Sort, Placement controls | Refresh `popout-preview-grid.png` (showing panel rail), `filters.png` (showing **Lifecycle** and **Alarms**), `sort-and-filter.png`, and `placement-controls.png` in the current pixel UI. |
| 16 | `Use Caelestis/Overlay-and-painting.md` & `Alliance-canvases.md` | Map `⋮` display menu, colour visibility, alliance rail | Refresh `colour-visibility.png` and `colour-work.png` (closer zoom showing crisp markers + remaining counts), add a capture of the `⋮` overlay button beside a template on the map, and refresh one alliance editor capture showing all three rail toggles (selected colour, mismatch, target). |
| 17 | New **World timelapse** section (`archive.caelest.is`) | Exploring & exporting a clip | One capture of `archive.caelest.is` showing the map canvas, timeline scrubber with activity bar, Layers/mode menu, and clip-export control. |
| 18 | `Run a server/Event-servers.md` | Create Report token | Replace clipped, rounded-UI `create-report.png` with an unclipped pixel-UI capture showing surrounding **Access tokens** context and a complete token label. |
| 19 | `Use Caelestis/Template-studio.md` | Toolbar Opacity & mobile sheet | Compact capture of the studio's **Opacity** popover on the top bar (and optional phone-width bottom sheet). |
