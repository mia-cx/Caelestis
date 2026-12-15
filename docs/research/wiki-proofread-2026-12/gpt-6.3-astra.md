# Caelestis wiki review · gpt-6.3-astra

## Verdict

A solo painter can get from a file to a placed overlay, and the dashboard explains how to read its history well. A group can follow the guides and still end up with an invitation nobody else can use, an unpublished template or a token field nobody can find. The most urgent corrections for operators are the missing Cloudflare queue, the Helm example that enables ingress and the migration required before upgrading MariaDB installations. Rebuild the main routes around a painter's first submitted pixel, a second painter seeing the same work and an operator proving they can recover it. Retire the expired Territory Weekend routes and time new feature instructions to their releases.

## User stories

| I want to… | Coverage | Where I get to or get stuck |
| --- | --- | --- |
| Install the extension or userscript on desktop | Covered | Store and manual installation routes reach the moon. |
| Install on Android or enable the Safari app on iPhone or iPad | Partly covered | No Android choice. The primary iOS route defers permissions to the app. |
| Move my settings between installations | Partly covered | Automatic transfer is explained. Manual transfer stops one page early. |
| Place a photo and submit my first pixel | Partly covered | The overlay appears. Touch, colour choice and confirmation of real paint are missing. |
| Crop, resize and limit an image to colours I own | Covered | Studio has the controls and previews. |
| Bring positioned artwork from Blue Marble or Wplace | Covered | File types, coordinates and naming are explained. |
| Move or revise shared art without losing work | Partly covered | Missing publication prerequisite, changed dimensions and consequences of dragging. |
| Capture a piece of the world map as a template | Covered | Selection, download and placement are described. |
| Export a whole folder as individual files | Missing | Pending ZIP export has no route. |
| Transfer my library to a second browser | Partly covered | Pending backup and restore omit exclusions and limits. |
| Make a hard-to-see overlay legible and find unfinished pixels | Partly covered | Marker settings are extensive. The display button, comparison and quick keys are hard to find. |
| Arrange controls and save a layout | Covered | Docking, hiding, restoring and switching are explained. |
| Estimate when my charges refill or I reach a level | Covered | Calendar reminder, iOS notifications and level goal have steps. |
| Paint an alliance banner, avatar or HQ | Partly covered | Starts inside an editor and ends with a draft. |
| Join an existing server and find my group's work | Partly covered | Invite path works with a complete link. Manual path and follow-through break. |
| Publish artwork and verify another member can paint it | Missing | Upload, publication, credentials and the member's view never meet in one procedure. |
| Decide what others see about me | Partly covered | Defaults, where to opt out and which servers receive a region are missing. |
| Find a teammate and reserve an area | Partly covered | Drawing is explained. Availability, visibility and saved result are unclear. |
| Assign a template to a painter and take them off it | Missing | Favourites stops at showing everyone's list. |
| Save friends and find their last shared pixel | Missing | Pending Friends feature has no story. |
| Check progress and compare contributions with observed paint | Covered | Dashboard distinguishes observations from reports and explains gaps. |
| Plan work from a calendar of finish dates | Missing | Pending Finish calendar has no story. |
| Import older history, finish a piece or investigate damage | Partly covered | Backfill has steps. Freeze timing and alert handling are misleading. |
| Watch a shared template's timelapse | Covered | Playback, overlay and graph are linked. |
| Watch or export an arbitrary area of the world | Missing | Pending standalone archive has no route from the template viewer. |
| Moderate a regular server | Partly covered | Bans are documented. Account checks are filed under an expired event. |
| Join or host Territory Weekend | Partly covered | Detailed historical procedure remains advertised after the client cutoff. |
| Diagnose an absent control, connection or claim | Partly covered | Useful symptom list, stale paths and missing checks. |
| Run a local Docker server and open the dashboard | Covered | Default stack reaches the dashboard. |
| Open my server to a group over HTTPS | Partly covered | Requirements are listed. No tested handoff from loopback to a member. |
| Issue, replace and revoke credentials | Partly covered | Scopes are clear. Navigation and bootstrap rotation need correction. |
| Deploy on Cloudflare | Partly covered | Required queue creation is missing. |
| Deploy with Helm | Partly covered | Copied example exposes ingress. Pending volume option is absent. |
| Choose database and object storage | Covered | The Docker overlay reference covers the supported combinations. |
| Upgrade or roll back without losing history | Partly covered | Breaking changes and backup order are missing from several paths. |
| Move installations or prove a restore works | Partly covered | The archive and volume examples lack a complete, isolated recovery sequence. |

## Findings

Reviewed all 31 in-scope Markdown files at `56ebe365` against the checkout and release notes. **Pending** identifies work described in open Changesets, separately from the released userscript 1.17.1, frontend 1.3.1 and backend 2.1.0. All 133 internal page or heading references and 104 image references had matching targets in the checkout. This was a static review of files and captures. External services and deployments were not exercised.

Page paths below start in `apps/docs/vault/`. Evidence paths use `U/` for `apps/userscript/src/`, `UI/` for `packages/ui/src/`, `S/` for `packages/shared/src/`, `F/` for `apps/frontend/src/` and `B/` for `apps/backend/src/`. Visual numbers refer to the final list.

### index.md

- **P1 · Structure** — Start painting and Run a server, lines 13–31. The table repeats most of `Use Caelestis/index.md:8–19`, omits its troubleshooting route and leaves group leads to infer how to share. Helm is absent from the deployment sentence despite `Run a server/index.md:8`. Give the home page four starting points for a new image, existing artwork, an invitation and hosting a group. Link the task directory, troubleshooting and the full deployment comparison once.
- **P1 · Missing or wrong visual** — Opening, line 9. `overview/templates-and-overlay.png` teaches the former header gear. The current panel has a rail with separate views (`UI/panel/Panel.svelte:236–277`, `U/ui/panel.ts:212–215`). Replace with visual 3.

### Start here/index.md

- **P1 · Structure** — Lines 6–10. Everyone with a file is sent down the image route. A painter with a positioned `.wplace` or Blue Marble file can bypass studio (`Use Caelestis/Templates.md:9–11`). Put **Import template** alongside **Create from image** and send invite holders straight to their link after installation.

### Start here/Install.md

- **P1 · Incomplete** — Install the extension, lines 10–17. The two store badges leave Android users guessing. Add Firefox for Android and the extension minimums beside the choices, Chrome 111, Firefox desktop 140, Firefox Android 142 and Safari 18 (`apps/userscript/build.mjs:151–168`, `apps/web/content/iphone.md:6`). Keep the Safari distribution link on the device guide.
- **P1 · Missing or wrong visual** — Install the extension, step 2. The desktop path reuses `ios/ios-caelestis-button.png`. Show the current moon by Favourites at bottom right in the default layout (`U/ui/layout-items.ts:249–268`, userscript 1.15.0). See visual 3.
- **P0 · Inaccurate** — Move from the userscript to the extension, lines 27–29. Check connections in **Settings → Servers**. The manual transfer buttons are under **Settings → About** and appear only when the other installation is detected (`UI/settings/SettingsPanel.svelte:227–238,329–341`). Give separate steps for importing into the active copy and sending to the other one, with a check before disabling either.

### Start here/Getting-started.md

- **P1 · Incomplete** — Lines 6–11. A phone user cannot follow “Right-click”. Show how to hold **Local** or open its row menu, then choose **Create from image**. The **New template** shortcut has different choices (`UI/tree/TemplateTree.svelte:166–201`, `U/ui/tree-rows.ts:50–74`, `U/ui/tree-menu.ts:351–367`).
- **P1 · Reader context** — Paint a pixel, lines 17–22. A first-time painter knows neither which red to pick nor whether the overlay painted anything. Start with a signed-in Wplace account and an available charge. Use the picker on the template, draft one matching pixel, submit with **Paint**, then peek at the map to check it (`Use Caelestis/Overlay-and-painting.md:43–45`, `S/shortcuts.ts:111–115`).
- **P1 · Missing or wrong visual** — Lines 13 and 20. `getting-started/placed-template.png` shows Strawberry twice, including a server absent from this task, with the old header. `painting/select-colour.png` stops at a swatch. Show one local row and the draft and painted result at the same spot. See visual 4.

### Start here/iPhone-and-iPad.md

- **P1 · Incomplete** — Opening, line 6. The primary app gets one sentence while the alternative gets seven illustrated steps. Spell out **Open Safari Settings** on 26.2+, otherwise **Settings → Apps → Safari → Extensions → Caelestis**, **Allow Extension**, allow `wplace.live`, **Open Wplace**, then verify the moon opens **Local** (`apps/safari/Caelestis/iOS (App)/SetupView.swift:69–96,104–116`). Link the touch route to first paint.
- **P2 · Missing or wrong visual** — Install with Userscripts, step 6. `ios/ios-userscripts-06-open.png` includes unrelated extensions. Recapture with only the required extension and show the primary app's permission flow first. See visual 6 and `Development/Documentation-screenshots.md`.

### Start here/Connect-to-a-server.md

- **P0 · Inaccurate** — Steps 1–4 and Change or remove a connection, lines 13–47. There is no address field on the Settings landing page or inline expansion. Open **Settings → Servers**, add the address, select the server name, paste the token and choose **Connect**, or **Update** if already connected, including anonymously. The header goes back one level. Press **Settings** again to return directly to templates (`UI/settings/SettingsPanel.svelte:225–297`, `UI/panel/Panel.svelte:190–207`, `U/ui/panel.ts:260–268`).
- **P1 · Missing or wrong visual** — Steps 2–4. `connection-add-address.png` switches to the old `caelestis.mia.cx` example, and `connection-expand-server.png`, `connection-enter-token.png` and `server-connection.png` show the former layout. Replace these throughout the wiki with visual 1 using one isolated host.
- **P1 · Phrasing** — Step 2. “If the owner gave you a complete endpoint, enter that instead.” A member could paste a dashboard or API URL. Use “Paste your group’s site address, such as `https://templates.example.org`. If the owner gave you a custom backend path, keep it. Leave off `/frontend`, `/v1` and `/v1/server`.” See `U/server-url.ts:7–14` and `S/client-contract.ts:7–13,28–35`.
- **P1 · Incomplete** — Opening and end of step 4. A missing message can also mean the invite fragment is missing or cut short before Caelestis can recognise it (`U/invite.ts:18–42`). Ask for a fresh private link if the moon works. After success, have the member expand the server, show the folder and template, use **Fly to** and sign in to paint. If the list is empty, ask the lead to check publication (`U/ui/tree-rows.ts:76–82`, `U/ui/tree-menu.ts:308–318`).

### Use Caelestis/index.md

- **P0 · Inaccurate** — Task table, line 16. The “Join or run” route expired on 30 November 2026 at 16:00 UTC. The client checks the event window (`S/territory.ts:21–29`, `U/capture-runs.ts:1881,2014–2024`). Remove it from current tasks and keep an explicitly historical link only if needed. Apply the same change to `Settings-and-shortcuts.md:69`.

### Use Caelestis/Wplace-panel.md

- **P1 · Missing or wrong visual** — Opening and Edit layout, lines 8–45. The only capture is the popped-out grid. A new user needs to recognise the docked rail, a drop target and **Hidden** before moving controls (`U/ui/layout-items.ts:249–274`). Add visuals 3 and 11.
- **P2 · Phrasing** — Edit layout, line 33. “Wplace’s profile menu is another stage with its own docks.” Replace that and the next sentence with “While editing the layout, open your Wplace profile and drag a control into a gap between menu rows.” The profile is a separate drop target (`U/ui/layout-items.ts:261–268`).
- **P1 · Incomplete** — Default layout, line 45, **pending**. Add a linked task for **Friends** on the right. Save from a pixel card or the list, add notes and tags, search, edit or remove, import or export Friends book CSV, and fly to the last pixel of an alliance member who shares it. Explain browser-account sync in the extension and **Not synced** for device-only records (`.changeset/friends-list.md`, `.changeset/friends-reconcile-sync.md`, `UI/friends/FriendsMenu.svelte:190–249`). Add the neighbouring **Finish calendar** route at release.

### Use Caelestis/Alliance-canvases.md

- **P1 · Reader context** — Opening and step 1. A member starting on the map needs to distinguish an alliance's world overlays under **Wplace** from the alliance's own HQ, picture and banner editors. Show where to open each editor, how to recognise the active canvas, and how to fly to or copy a read-only world template (`U/ui/tree-wplace-rows.ts:174–214`). Connect from the world panel first for server work. Creating there requires admin access and a visible destination (`U/ui/panel.ts:163–164`, `U/ui/tree-target.ts:37–53`).
- **P1 · Incomplete** — Steps 3–4. The reader can reach 100% in a draft. End with the editor's submission and a reopened result. Show the editor's selected-colour, mismatch and target controls and explain why the world overflow control is absent (`U/ui/rail.ts:502–537`, `U/ui/tree-facts.ts:58–74`). The three wide captures leave that distinction hard to see. See visual 10.

### Use Caelestis/Dashboard.md

- **P2 · Structure** — Opening, line 5. Old-domain storage precedence and self-hosted `/docs` directions interrupt a new viewer before their first click. Keep the two dashboard choices. Move the migration details to troubleshooting for an old bookmark and the docs route to hosting.
- **P1 · Incomplete** — Find the artwork, steps 1–3. The arrow expands cards, the name opens folder statistics, and ungrouped templates need no folder (`F/lib/components/FolderSection.svelte:21–31`, `F/routes/+page.svelte:57–69`). Tell readers which to click. A custom backend and token can be browser-local (`F/lib/api/client.ts:49–80`). Share the group's configured dashboard URL and give recipients connection instructions separately.
- **P2 · Missing or wrong visual** — Find the artwork, lines 9–17. `dashboard/home.png` and `dashboard/template.png` still advertise the userscript. The current header offers **Install Caelestis**, icon-only on small screens (`F/routes/+layout.svelte:124–133`). Refresh these and the empty dashboard in the Docker guide. See visual 12.
- **P2 · Phrasing** — Read progress and pace, **who**. “Individual lines count reported placements and the painter's Wplace colour.” Use “Each line shows reported placements per hour in the colour of the painter’s Wplace ID.” See `F/lib/components/stats/painter-identity.ts:28–33` and `F/lib/components/stats/ProgressPaceChart.svelte:374–390`.
- **P1 · Incomplete** — Compare a timelapse and Find remaining colours, lines 22, 54–58. Explain click-to-seek and dragging from the playhead (`F/lib/components/stats/ProgressPaceChart.svelte:75–81`). A folder's colour breakdown waits for every published artwork to report. The leaderboard shows up to 100 painters (frontend 1.1.0, `1e24221` and `800ba9b`). Give these checks before suggesting data is missing.
- **P1 · Incomplete** — Connect the dashboard, line 66. Explain the existing **server: Name** footer, fixed-server **access token**, and admin **linked accounts**. Show how to clear the personal token and reconnect after an admin session (`F/routes/+layout.svelte:152–161`, `F/lib/components/ConnectDialog.svelte:20–38`, `F/lib/api/client.ts:94–107`).
- **P1 · Structure** — Compare a timelapse, **pending**. Add a separate “Watch or export an area of the world” route to `archive.caelest.is`. Choose location and dates, scrub, select the area, export a still (PNG/WebP) or animation (APNG/GIF). Keep the dashboard route for server history (`.changeset/timelapse-first-release.md`, `apps/timelapse/src/routes/+page.svelte:405–441`, `apps/timelapse/src/lib/ExportPanel.svelte:41–51,185–187,290`).

### Use Caelestis/Overlay-and-painting.md

- **P1 · Missing or wrong visual** — Set up markers and Find remaining work, lines 13–27, 43–53. `corner-pixel-outline.png` shows one style at one scale, and `colour-work.png` is too distant to diagnose individual mistakes. Show the same marker at both zooms, plus a selected colour, wrong pixel, blank and stray draft. See visual 5 and `Development/Documentation-screenshots.md`.
- **P0 · Inaccurate** — Change one template, line 31. The “gear” is a vertical three-dot button just outside the upper-right edge. Use that description and the default **T** shortcut (`U/ui/overlay-menu.ts:72–75,761–768`, `S/shortcuts.ts:138–142`).
- **P1 · Incomplete** — Find remaining work. Overlapping visible templates can hide a lower one's pixels from drawing, mismatch markers and local counts (userscript 1.15.0, `7bac00a`). Tell the painter to hide the upper layer or use **Show only this** to check the other. Server world counts still come from observations (`U/ui/tree-facts.ts:58–74`).
- **P1 · Incomplete** — Keyboard controls, line 71. The linked prose only teaches how to rebind. Give the relevant defaults in each task, **F** to jump, hold **G** to peek, **S** for the selected colour, **V** for visibility, **W/X** for mismatch/target markers and **1–5** for 20–100% opacity. Explain that linked appearance settings can affect other templates (`S/shortcuts.ts:106–158`, `U/keyboard-shortcuts.ts:127–138`).
- **P2 · Missing or wrong visual** — Hide surrounding art through Set a charges-full reminder, lines 55–67. Three controls are described by location alone. Show the transparent gaps before and after hiding art, a measured line and its label, and the calendar symbol on the countdown. See visual 15.

### Use Caelestis/Progress-and-collaboration.md

- **P1 · Structure** — Lines 7–93. A member trying to find work passes administrator-only date, freeze and archive instructions, then ban procedures before reaching claims. Put reading progress, choosing work and finding painters together. Move history management and moderation into linked lead tasks with **Admin** stated first (`U/ui/tree-menu.ts:262–292`, `U/ui/work.ts:229–237`).
- **P1 · Reader context** — Read a template's progress, lines 9–15. A painter comparing two numbers needs to know which pixels count. Explain local visible work, observed world server totals and alliance previews including drafts (`U/ui/tree-facts.ts:58–74`). Give grid users **View progress** beside list users' **Expand progress** (`UI/tree/TemplateTree.svelte:461–483`). The Local capture cannot demonstrate a server graph. See visual 8.
- **P1 · Incomplete** — Read a template's progress, **pending**. Add **Finish calendar** from the right edge, show an estimate and an actual finish, then choose an entry to fly there. It uses the panel's **Pace window**. Local work, unpublished work and items without a finish date or estimate have no entry (`.changeset/finish-calendar.md`, `U/ui/finish-calendar.ts:23–27,53–70,91–101,165`, `U/finish-events.ts:25–48`).
- **P0 · Inaccurate** — Set progress dates and Finished, frozen, and warnings, lines 21–35. “At the chosen endpoint” implies a selectable freeze date. **Frozen** stops the timelapse when applied. **Progress dates** changes the reporting period while preserving history. **Mark as…** offers only **Finished** and **Frozen**. Move automatic warnings out of its table (`B/templates/use-cases.ts:228–252`, `U/ui/tree-menu.ts:275–292`, userscript `5be8eb8`).
- **P1 · Incomplete** — Warnings, line 37. Explain that alerts cover visible work and distinguish seeing a row, which clears its new-alert count, and an admin dismissing a grief alert. Include how to opt into regression and sustained-grief notifications, both off by default, and why no toast appears while painting or on a hidden tab (`U/alarms.ts:50–76,94–105`, `U/server-alarms.ts:145–155`, `U/settings.ts:525–528`).
- **P1 · Missing or wrong visual** — Backfill, steps 2–3. `progress/backfill-running.png` still shows the date selector from before the dotted calendar (userscript 1.17.0, `ca2a292`). Capture a selectable day, the estimated work and coverage gaps before starting, then the running job. See visual 9.
- **P1 · Incomplete** — Favourites, lines 54–56. A favourite is a claim on a whole template. Sign in even for Local, use **Report** or **Admin** for shared work, and distinguish this from drawing a region. On published work, show leads the claim marker → **Assign someone…** → Wplace username and numeric ID → **Assign**, then how to remove that person's claim (`U/ui/work.ts:129–145,187–191,229–237`, `UI/tree/Favourites.svelte:47–60,73–131`). See visual 7.
- **P2 · Inaccurate** — Nearby painters, line 62. **Fly to** targets a painter's drafted pixels first and falls back to their viewport (`U/ui/presence-actions.ts:38–45`). Explain the order so a close-up of the draft makes sense.
- **P1 · Incomplete** — Draw a region claim, lines 85–93. Add world map, eligible non-event connections and matching seasons to the prerequisites. Before saving, explain who sees the region. Servers with overlapping artwork receive it, or all eligible servers of that season if none overlap (`U/claims.ts:50–70`, `U/presence-client.ts:722`, `U/claim-routing.ts:114–140`). End with verifying the saved region in the drawer and **Clear claim**. See visual 7.

### Use Caelestis/Settings-and-shortcuts.md

- **P0 · Inaccurate** — Servers, lines 9–15. The version and status appear directly in **Settings → Servers**. Selecting a name opens its connection page (`UI/settings/SettingsPanel.svelte:238–297`). Replace “Expand its entry” and the inline screenshot with visual 1.
- **P1 · Reader context** — Sharing and painters, lines 38–55. A privacy-conscious painter needs to know what is already on. Group outgoing **Report my activity**, **Share tiles** and **Share where I am** under **Privacy and sharing**, all on by default for connections that permit them. Put display controls under **Other painters**. Replace the combined image, which also lacks the fill control (`U/settings.ts:513–522`, `UI/settings/SettingsPanel.svelte:310–313`). See visual 13.
- **P1 · Inaccurate** — “Share where I am”, line 44, also `Progress-and-collaboration.md:60`. “While this tab is open” misses background behaviour. Hiding the tab stops viewport and draft publication. Temporary claims can remain until the paint session or tab closes (`U/presence-client.ts:203,352–374`). Explain that difference next to the switch.
- **P0 · Inaccurate** — Keyboard shortcuts through Dangerous settings, lines 63–103. In the Wplace panel the paths are **Settings → Keyboard**, **Accessibility**, **Performance**, **About → Diagnostics** and **Painting → Danger zone** (`UI/settings/SettingsPanel.svelte:101–114,225–236,316–361`). Update all linked instructions and keep anchors working. Explain **×** removes one binding and **Reset** resets all (`UI/settings/SettingsPanel.svelte:361,388`).
- **P1 · Incomplete** — Wplace appearance and performance, lines 73–77. A reader trying to reduce slowdowns gets seven implementation descriptions but no **Visible marker limit**. Explain the trade-off between marker density and rendering cost, where to lower the target and how to return to 16,384 per kind (`UI/settings/SettingsPanel.svelte:321–328`, `U/marker-budget.ts:1–4`).
- **P2 · Incomplete** — Keyboard shortcuts, **pending**. Explain that Enter accepts the active confirmation, including **Delete**, and Escape cancels. Put that next to confirmation behaviour (`.changeset/confirm-on-enter.md`, `UI/notifications/Notifications.svelte:13`).

### Use Caelestis/Template-studio.md

- **P1 · Structure** — Prepare the image, step 5. The walkthrough saves before the palette, effects and dither steps it promises. Put position and preview first, then a short choice of **Free** or **Owned**, optional effects and finally **Save** with a check in the selected folder. Keep the deeper controls as linked tasks (lines 22–55).
- **P1 · Incomplete** — Prepare the image, step 2. Add Ctrl/⌘+V outside a text field if **Paste** fails, and download the file if the site blocks **Load**. The input limit is 64 MiB and the converted PNG limit is 32 MiB. Suggest shrinking the source before retrying (`U/ui/template-studio.ts:561–563,621–676`, `U/templates/template-record.ts:41`, `S/template-recipe.ts:18`).
- **P2 · Reader context** — Adjust tones and dither, lines 42–55. A painter losing shadow detail gets a list of scopes and no decision to make. Demonstrate lifting shadows with a tonal mask, comparing **Source** and **Output**, then checking the result at paint scale. Leave scope names in a reference (`UI/studio/effects/MaskEditor.svelte:66–85`). Show the phone sheet alongside desktop navigation in visual 14.
- **P0 · Inaccurate** — Revise server artwork, line 65. “A replacement keeps the template's dimensions.” A new source starts fitted inside the current footprint. Size, proportions and crop can all change (userscript 1.14.0, `aa83344`, `U/ui/template-studio.ts:580–592`). Tell the admin to check the outline and size before confirming.

### Use Caelestis/Templates.md

- **P0 · Inaccurate** — Import artwork, steps 1–3. The lower **Import a template** always targets **Local**. For a folder or server, establish visibility and admin access first, then use that destination's **Import template** (`U/ui/tree-local-rows.ts:174–187`, `U/ui/tree-target.ts:37–53`). State where to find the result.
- **P0 · Inaccurate** — Import a ZIP and Back up your library, lines 19–27. A plain PNG or unplaced backup entry sent to a server goes to **Local** for placement. Only positioned items upload. A restored published flag can republish artwork (`U/application/import-archive.ts:206–215,235–246`). Split the two destinations and explain how to position and upload the rest.
- **P1 · Incomplete** — Back up your library, lines 23–27, **pending**. Finish any first placement before backing up. That in-progress image is excluded. Explain the 256 MiB archive limit, 2,000 entries including the backup manifest and 67,108,864 combined placement pixels. Tell large-library owners to export smaller folders for file transfer (`U/application/environment-backup.ts:29–64`, `U/templates/import.ts:71,994–998,1078`, `S/template-recipe.ts:25`).
- **P1 · Structure** — Back up, Capture and Export, lines 23–37, 61–62, **pending**. The wiki already presents **Back up**, **Restore backup** and **Snapshot from canvas** as live but omits folder ZIP export. Align publication with `.changeset/back-up-template-library.md`, `.changeset/snapshot-from-canvas.md` and `.changeset/export-folder-zip.md`. Offer **Export .wplace** or **Export .png** on a folder, Local or server for a directory of files, **Back up** on a root for library state, and the server archive guide for progress and history (`U/ui/tree-menu.ts:436–460`). See visual 16.
- **P0 · Inaccurate** — Organise, Move and Use Wplace templates, lines 46, 58, 80. There is no “remaining work” sort. Use **Progress** ascending for least complete or **Most mismatched** for incorrect paint. The action is **Fly to**. Fly near an event fragment before **Copy to Local** can appear (`S/template-sort.ts:1–9`, `U/ui/tree-rows.ts:76–82`, `U/ui/tree-wplace-rows.ts:109–110,155–160`).
- **P1 · Missing or wrong visual** — Lines 13, 43, 66 and `Progress-and-collaboration.md:33`, **pending**. The import, row-actions, export and lifecycle captures teach the previous row controls. Show the small set of primary buttons, the row menu and its relevant action in each context (`.changeset/tree-row-buttons.md`, `U/ui/tree-rows.ts:46–82`). See visuals 2, 4 and 16.
- **P1 · Incomplete** — Organise your library, line 45. “Drag a row to move it” hides consequences. Dragging a local template to a server copies it. Within a server it changes folders. A confirmed move between servers removes the source after upload (`U/ui/tree-drop.ts:153–164`). Say which copy remains before asking readers to drag.
- **P1 · Incomplete** — Move, replace or export and Manage shared artwork, lines 59–72. Separate refiling from repositioning. For shared work, unpublish, choose **Move this overlay**, drag, **Apply template position**, verify and republish. **Replace artwork** uses a Local item on the same canvas and carries its position (`U/ui/overlay-actions.ts:610–627`, `U/ui/overlay-menu.ts:641–650`, `U/ui/tree-server-template.ts:119–137,186–192`).
- **P0 · Incomplete** — Manage shared artwork, lines 70–74. “Copy to a server” alone leaves ordinary uploads unpublished (`U/application/import-to-server.ts:191–205`). Give a lead one procedure to upload, check **Kept in Local** or **Not saved** failures, **Publish** one piece or check all descendants before **Publish folder**, issue a **Report** invite and verify visibility as a member. Mixed folders offer publication of the remainder (`U/ui/tree-import.ts:221–239`, `U/ui/tree-menu.ts:243–261,308–318`). See visual 2.

### Use Caelestis/Territory-event-capture-lobbies.md

- **P0 · Inaccurate** — Join or watch, lines 5–14. The date is correct but the future tense and active walkthrough send readers looking for an unavailable control. The client gate closed on 30 November 2026 at 16:00 UTC (`S/territory.ts:21–29`, `U/capture-runs.ts:2014–2024`). Archive the guide with the date up front and redirect current readers to ordinary group painting.
- **P2 · Phrasing** — Draw your own wall, line 82. “A one-ended wall needs an event server on this version of Caelestis or later; an older one ignores its **Lock in**.” For a historical copy use “A wall touching your territory at one end required backend 1.7.10 or later.” See backend 1.7.10, `a13771c`.
- **P2 · Missing or wrong visual** — Host and choose a wall, lines 34, 38, 78. The empty lobby lacks private controls, the short-handed plan greys **Lock in**, and the editor shows zero shapes with **Use wall** disabled. These conflict with the states described beside them (`UI/capture/CaptureRun.svelte:51–57,437–444,628`, `UI/claim/ClaimMode.svelte:198–200`, userscript 1.12.1). For an archive use visual 18 or omit the mismatched images.

### Use Caelestis/Troubleshooting.md

- **P0 · Inaccurate** — A menu action is missing, A server will not connect and Report a bug, lines 16, 28–30, 89. Use **Settings → About** for build details, **Servers** for versions, the server name to enter a token and **About → Diagnostics → Debug logging** for logs. Also check **Features** and **Edit layout → Hidden** before suggesting an update (`UI/settings/SettingsPanel.svelte:225–266,329–343`, `U/features.ts:20–28`).
- **P1 · Inaccurate** — An invite link does nothing, line 20. A missing or truncated fragment can be ignored even when Caelestis runs. Distinguish no moon, no recognised invite, invalid link, busy server, rejected token and the 32-connection limit. Give an action for each, including disconnecting an unused server at the limit (`U/invite.ts:18–42`, `U/ui/settings-controller.ts:324–355`, `U/settings.ts:187`).
- **P1 · Incomplete** — Painters or claims are missing, lines 58–64. Check active tab, world map, same season, non-event server, **Claims only while painting** and enabled features before assuming an expired claim (`U/claims.ts:50–70`, `U/presence-client.ts:203,722`, `U/settings.ts:518–522`).
- **P2 · Structure** — Dashboard, container and upgrade failures, lines 36–48, 66–83. A viewer can retry and check the footer. Move logs, storage checks and rollback under an operator heading in Run a server, and link there from the point a viewer needs the owner.

### Run a server/index.md

- **P1 · Structure** — Lines 8–12. The next steps jump from deployment to an expired event and maintenance. Lead operators from a healthy dashboard to a reachable address, administrator connection, published test piece and **Report** invite. Link account checks and recovery separately. Remove the future removal promise. The client window has closed but backend capability advertising remains (`S/territory.ts:21–29`, `B/server/info.ts:6–29`).

### Run a server/Self-hosting.md

- **P1 · Incomplete** — Choose a deployment, lines 16–17. Add Queues to the Cloudflare row (`apps/backend/wrangler.self-hosted.example.toml:81–90`). **Pending** Helm support also allows SQLite and filesystem storage with persistence. Keep PostgreSQL/S3 as the default and version the new alternative (`.changeset/helm-sqlite-filesystem.md`, `deploy/helm/caelestis/values.yaml:29–59`).
- **P1 · Reader context** — What you need and After installation, lines 23–41. A group lead with a local preview needs to know which URL the dashboard, Wplace and invite recipient each use. Show one example from public HTTPS through the frontend to `/backend`, how to set `ORIGIN`, forward WebSocket upgrades and check from another device. Contrast the public dashboard read credential with each painter's token (`compose.yaml:35–49`, `S/client-contract.ts:28–35`). See visual 17.
- **P1 · Missing or wrong visual** — Set up the dashboard, step 1, **pending**. `edit-server-details-button.png` marks a standalone row action. Show the server's menu open with **Edit server details** in context (`U/ui/tree-rows.ts:325–330`, `U/ui/tree-menu.ts:192–198`, `.changeset/tree-row-buttons.md`). Retain the saved dashboard result. See visual 12.

### Run a server/Authentication-and-tokens.md

- **P0 · Inaccurate** — Create a token, step 2. Open **Settings → Servers → [server name] → Access tokens** with an admin connection. The list is on the server page, and there is no inline expansion (`UI/settings/SettingsPanel.svelte:238–297`). Show a **Report** example for a painter and **Copy invite link** separately from the dashboard's **Read** and **Copy token**. See visuals 1–2.
- **P0 · Inaccurate** — Bootstrap administrator token, lines 41–43. “Change or remove it” fails with the supplied Compose stack, which requires `ADMIN_TOKEN` (`compose.yaml:26–27`). The bootstrap row is visible but has no delete button (`UI/settings/SettingsPanel.svelte:278–282`). For Compose, replace the secret in the deployment, recreate the backend with the same stack and verify a new admin connection.
- **P1 · Incomplete** — Revoke a token, line 37. The generic lost-token advice conflicts with the later dashboard procedure. Direct dashboard owners to rotate first. Once provisioned, the configured value must identify an active **Read** token (`B/node/read-token.ts:11–24,43–49`). Separate routine replacement from revoking a leaked painter invite and tell the owner everyone using that invite needs a replacement.

### Run a server/Deploy-on-Cloudflare.md

- **P0 · Incomplete** — Requirements and steps 2–4, lines 11, 35–67, 95–99. The copied backend config requires a pre-created queue. Add Queues to requirements and `pnpm --dir apps/backend exec wrangler queues create my-caelestis-social-refresh` beside D1 and R2. Set both `queues.producers` and `queues.consumers` to that name, keep the binding and schedules, and check the account supports the configured limits (`apps/backend/wrangler.self-hosted.example.toml:78–94`). Include this check for upgrades with older configs.
- **P0 · Inaccurate** — Step 5, lines 106–114. Open **Settings → Servers**, add the backend Worker URL, select the new row, authenticate as admin, then create the dashboard credential. Replace the old address view with the current page (`UI/settings/SettingsPanel.svelte:225–297`). Reuse visual 1 with the Worker hostname.
- **P1 · Incomplete** — Connect painters, lines 132–138. The guide ends with separate credentials and an empty dashboard. Give a member the private **Report** invite created on the backend connection, and the frontend URL for viewing. Publish a test template and check both views (`U/ui/access-tokens.ts:148–152`, `U/application/import-to-server.ts:191–205`).

### Run a server/Deployment-and-upgrades.md

- **P0 · Incomplete** — Before an update, lines 7–11. A MariaDB operator following the normal pull loses the running source needed to export. Backend 2.0.0 (`b26a624`) removed MariaDB, Bun and the `-bun` and `-node` tags. Before stopping or updating, direct those operators to export on the old version, import into an empty PostgreSQL or SQLite deployment, verify and switch clients. Replace obsolete image tags with a published pair.
- **P0 · Inaccurate** — Docker, lines 15–36. Naming services alone does not guarantee their dependencies remain untouched. Compose declares dependencies in `compose.yaml:45–47`, `deploy/compose/postgres.yaml:13–16` and `deploy/compose/s3.yaml:17–21`. Preserve the file list and project name, verify dependencies first and use `--no-deps` for an application-only recreation when those services are already healthy. Explain when the full stack is needed.
- **P1 · Structure** — Docker and Rollback, lines 15–36, 98–102. The linked backup walkthrough restarts the applications (`Storage-and-backups.md:64–69,101–106`), reopening writes between the backup and upgrade. Give one ordered stop → back up → verify → update → check sequence. Reserve the old-version restart for a standalone backup or abandoned upgrade.

### Run a server/Event-servers.md

- **P0 · Inaccurate** — Enable event mode and Invite painters, lines 5–20. A backend can still report `capture: 1` while the client cannot open a lobby after the cutoff (`B/server/info.ts:6–29`, `S/territory.ts:21–29`, `U/capture-runs.ts:2014–2024`). Archive the setup and logs. Point new groups at ordinary mode with claims enabled.
- **P1 · Inaccurate** — Enable event mode, step 3. Singling out administrators implies other teams' drafts were private from ordinary painters. Since backend 1.13.0 (`b90fc3f`), painters could see across teams, with private lobbies isolated. Explain the difference between team-specific lobby lists and shared map visibility in the archive.
- **P1 · Structure** — Find linked accounts, lines 22–33. This is general moderation (`F/routes/+layout.svelte:152–161`, backend `e2cfd03`). Move it beside ban and unban, link from Dashboard and Helm, and keep the distinction between a shared network and evidence of the same browser. Put proxy header configuration with hosting.
- **P0 · Inaccurate** — Read usage, line 48. “So no Wplace ID is stored” overstates what hashing the usage counter protects. The linked-account records store `wplaceUserId` and display name (`B/moderation/relational.ts:12–31,60–62`, backend `e2cfd03`). Limit the statement to the counter and disclose the separate 30-day moderation history measured from last connection.

### Run a server/Kubernetes-with-Helm.md

- **P1 · Incomplete** — Opening and Create the Secrets, **pending**. PostgreSQL and S3 are the released route. On this branch, add an alternative values example with `database.adapter: sqlite`, `storage.adapter: filesystem` and `persistence.enabled: true`, a lock-capable volume and only applicable Secrets. Explain that either local adapter requires persistence (`deploy/helm/caelestis/values.yaml:29–59`, `deploy/helm/caelestis/templates/_helpers.tpl:17–28`, `.changeset/helm-sqlite-filesystem.md`).
- **P2 · Incomplete** — Get the chart, lines 7–17. Readers are sent to a moving checkout even though releases include a chart archive, image references and checksums (`.github/workflows/portable-release.yml:208–230`). Show how to select the matching release archive and images and use that chart path consistently for install and upgrade.
- **P0 · Inaccurate** — Start from the example and Install from a checkout, lines 21–25, 96–102. The base chart disables ingress, but the file readers just copied enables nginx ingress and TLS (`deploy/helm/cnpg-s3.example.yaml:17–23`). Move this choice before installation. Explicitly set `ingress.enabled: false` for port-forward-only testing, or configure and restrict the hostname before applying the public example.

### Run a server/Run-with-Docker.md

- **P0 · Inaccurate** — Open the dashboard and Connect from Wplace, lines 67–85. The page asks for artwork before admin setup, skips **Servers** and asks readers to expand the row. Have them verify **No templates yet**, connect in **Settings → Servers** with the configured `ADMIN_TOKEN`, upload and publish, then refresh the dashboard (`UI/settings/SettingsPanel.svelte:225–297`, `U/application/import-to-server.ts:191–205`).
- **P0 · Incomplete** — Connect from Wplace, lines 77–85. An invite created on `localhost` points recipients at their own machines. Compose binds loopback and the invite embeds the active connection's URL (`compose.yaml:44–49`, `U/ui/access-tokens.ts:148–152`). For a group, establish HTTPS, set `ORIGIN`, reconnect as admin using the reachable address and create invites there. Verify from a second device.
- **P0 · Structure** — Stop or update, lines 98–113. The first block shuts down the stack, and the next pulls every service. Both come before the backup and upgrade procedure. Separate stopping from updating and replace the shortcut with a direct link to `Deployment-and-upgrades.md:7–36` before any commands.

### Run a server/Storage-and-backups.md

- **P0 · Incomplete** — Move between deployments, step 2. A fresh Docker checkout lacks the installed and built workspace dependencies required by the backend's TypeScript build (`apps/backend/package.json:13,27–31`, `Dockerfile:13,23`). Give the Node/pnpm prerequisites, `pnpm install --frozen-lockfile` and `pnpm --filter @caelestis/backend... build`. Ensure `ADMIN_TOKEN` is exported into the CLI process before downtime.
- **P1 · Incomplete** — Move between deployments, steps 3–5. Reusing `server.ndjson` without its cursor truncates the previous export (`B/archive/cli.ts:111–148`). Use a new private dated path for each export and keep the file and cursor together for resumption. For backup-only use, include `node apps/backend/dist/archive/cli.js finish-export https://source.example.com/backend/v1` and the corresponding `status` command with the source credential (`B/archive/cli.ts:227–246`). Separate the move path that keeps the source paused.
- **P0 · Structure** — Take a consistent backup and Default Docker backup, lines 43–76. The restart block precedes the first runnable volume backup. Move it after both archive checks for standalone backups, with an explicit branch to stay stopped for an upgrade. The volume export assumes writes have already stopped.
- **P1 · Incomplete** — PostgreSQL through Restore, lines 110–151. The dump example ends without the matching filesystem or bucket copy and image pair used for rollback. Link each object-store procedure, record the exact release and test both restores together. An isolated checkout can still reuse the same Compose project name. Set a distinct project and port and verify empty test volumes before extraction (`compose.yaml:32–34,48–55`, `docs/self-hosting.md:200–205`).

### Run a server/Docker reference/Container-images.md

- **P1 · Structure** — Pin a release, lines 33–40. The unrestricted pull/start block updates the stack beyond the selected pair. Keep the two image settings here and direct existing installations to the backup and targeted application update in `Deployment-and-upgrades.md:7–36`. Refer former `-node` and `-bun` users to backend 2.0.0 (`b26a624`).

### Run a server/Docker reference/Docker-Compose-stacks.md

- **P1 · Incomplete** — Test a stack over HTTPS, line 55. The temporary public test never ends. Add a check from another device, `docker compose stop cloudflared` to close access, and restoration of the local `ORIGIN` followed by frontend recreation. The URL changes on tunnel restart (`docs/self-hosting.md:196–214`).
- **P1 · Inaccurate** — Common operations, line 65. “`docker compose pull`, then start” includes configured stores and tunnel, bypassing the application-only flow. Link the same upgrade task here and preserve all overlays (`Deployment-and-upgrades.md:15–36`).

### Run a server/Docker reference/Docker-Compose-with-CNPG.md

- **P1 · Incomplete** — Setup, lines 19–32. The CA must exist on the Docker host and be readable by the backend user. The bind mount refuses to create the path and the backend reads it at startup (`deploy/compose/cnpg.yaml:13–21`, `B/node/config.ts:16–20`). Add that check beside `PG_TLS_CA_FILE` and point permission failures to the UID 1000 guidance.
- **P1 · Structure** — Failover and operations, lines 62–65. A single copyable block follows logs indefinitely and then runs `down` if the first command returns. Split “Inspect recent logs” using `logs --tail=100 backend` from an explicitly labelled stop action. Preserve any storage overlay in both.

### Run a server/Docker reference/Docker-Compose-with-PostgreSQL.md

- **P1 · Structure** — Operations, lines 53–62. The same block combines following logs and taking down the stack. Separate health inspection and shutdown so readers can safely copy one action. Link to the shared operations table for stacks with more overlays (`Docker-Compose-stacks.md:27–51,57–67`).

### Run a server/Docker reference/S3-object-storage.md

- **P1 · Incomplete** — Local RustFS, line 40. An existing MinIO operator needs to distinguish “copied” from “verified”. Have them check `docker compose logs s3-migrate s3-init` with their normal file list for `MinIO migration: verified`, then open a known template and its history. Preserve the old read-only volume if checks fail or the destination already contains untracked data (`deploy/compose/s3.yaml:22–56,73–77,126–163`).

## Missing visuals

Use real controls and results from an isolated demonstration setup. Mask credentials before capture, omit private details and unrelated browser UI, keep controls whole and inspect each crop at reading width. Leave shell steps as copyable text. These are capture requests, grouped by task and ranked by value.

1. **Connect to a server · steps 1–4.** Show **Settings → Servers**, the address and **Add**, the resulting name and token badge, then the separate masked **Access token** and **Connect** page. End on the connected list with version. Use one host throughout and show **Update** for an existing connection.
2. **Templates and Authentication and tokens · publish and invite.** Show an admin opening the uploaded template's menu on **Publish**, the same piece visible to a non-admin, and **Report → Create** followed by **Copy invite link** with both secret values concealed. Show the read-only dashboard choice separately.
3. **Home, Install and Wplace panel · first open.** Show the default moon beside Favourites and the docked panel with **Local**, a single overlay, **Appearance**, **Settings** and **Edit layout**. Give the phone its own crop.
4. **Getting started · create, save and paint.** Show the actual Local menu on **Create from image**, one saved Strawberry row with its eye on, the picker over one needed pixel, the draft with **Paint**, then that pixel with the overlay hidden.
5. **Overlay and painting · select and size markers.** Pair the same marker at two zooms for each measurement unit. Show a wrong pixel, a blank, a target of the selected colour and an overflow draft at pixel scale. Keep the three-dot display button and the relevant switch visible.
6. **iPhone and iPad · enable the app.** Capture **Open Safari Settings**, **Allow Extension**, the Wplace permission, then **Local** after a long press. Recapture the Userscripts alternative without unrelated extensions.
7. **Progress and collaboration · reserve or assign work.** Show a published template's claim marker, **Assign someone…** with demonstration identity, and the resulting claim. Separately show a drawn region with **Save claims**, the saved outline and **Clear claim** in the drawer.
8. **Progress and collaboration · read shared progress.** Show a published template's expanded counts, graph, **Pace window**, completion estimate and colour breakdown. Show the grid's **View progress** entry and an unread warning beside its affected row.
9. **Progress and collaboration · backfill and set dates.** Show the dotted archive calendar with an available day, counts and a gap, then the running job and **Cancel**. Use a separate capture for the two-date reporting window.
10. **Alliance canvases · choose the right canvas.** Show the entry to a real alliance editor, the active canvas name, its rail and palette close to the artwork, and the same area as a draft and after submission.
11. **Wplace panel · move a control.** Show a highlighted dock gap, a control returning from **Hidden**, then a profile insertion between rows. Include **Done** and a separate saved **Goal** example with the calculated time.
12. **Dashboard, Self-hosting and deployment guides · check the result.** Capture a genuinely empty dashboard with the current header, then the server menu on **Edit server details** and a populated example showing the folder arrow, linked name and template. Show the narrow-screen install icon.
13. **Settings and shortcuts · decide what to share.** Pair the actual **Privacy and sharing** page with **Other painters**, including the viewport fill switch. Show the distinct **Features** path and the nested routes to diagnostics and Danger zone.
14. **Template studio · refine a result.** Show a tonal mask and its effect on the same crop, then the phone's bottom sheet open and closed over the preview. For replacement, show resized artwork against its former footprint before confirmation.
15. **Overlay and painting · map tools.** Show the same transparent area before and after hiding surrounding paint, a measured line crossing a tile boundary with readable distances, and the countdown's calendar icon.
16. **Templates · pending file actions.** Capture the folder exports and root backup actions, the restore result alongside existing artwork, and **Snapshot from canvas** with **Export to PNG** beside a real selection.
17. **Self-hosting · reach the group.** Diagram one public HTTPS address, the dashboard and backend paths through the proxy, and the member opening the invite on another device. Label the local-only address separately. Add the separate Worker addresses for Cloudflare.
18. **Territory event capture lobbies · historical copy only.** If retained, use matching historical captures of private creation and join, **Lock in** available with too few painters and a valid drawn wall with **Use wall** enabled. Omit these if no matching captures exist.
19. **Pending Friends, Finish calendar and archive guides · release captures.** Show a saved pixel-card note and device-only indicator, a calendar month with estimated and recorded finishes, and the archive viewer with a selected area, date range and export format. Keep each with its own task.
