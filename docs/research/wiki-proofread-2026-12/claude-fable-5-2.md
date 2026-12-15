# Wiki proofread: claude-fable-5-2

Reviewed 15 December 2026 against branch `t3/proofread-usage-wiki` (userscript 1.17.1, backend 2.1.0, frontend 1.3.1, plus 21 pending changesets). Every page under `apps/docs/vault/` except `Development/` was read in full. About 30 of the 110 images were opened; the rest were judged by their last-change date against the 10 December redesign.

Not checked: studio labels beyond a spot check, the capture-lobby host controls (the feature is dormant), and the on-map template display button, whose icon I could not find in the code.

## 1. Verdict

The wiki is accurate in most of its sentences and wrong in most of its navigation. The 10 December release (`ca2a2924`, userscript 1.17.0) turned Settings into nested pages, added Edit layout and moved the Caelestis button, and the text was only partly updated: Connect to a server, the token pages and Troubleshooting send readers to controls that are no longer where the page says. No screenshot is newer than 6 December, and about 40 date from 26 October and show a panel that no longer exists. Pages are organised by UI surface (panel, overlay, settings), so each real task is split across two to four pages, and three reader types share the same pages. The two Territory Weekend pages, 220 lines together, describe an event that ended on 30 November. Four features on this branch have no page at all: Friends, Finish calendar, folder ZIP export and the world timelapse at archive.caelest.is.

## 2. User stories

| Reader | Story | State | Where it breaks |
| --- | --- | --- | --- |
| Painter | Install Caelestis on a desktop browser | Partly covered | The moon is not where the page and its picture say (F-IN1). No Safari on Mac (F-IN2). |
| Painter | Install on iPhone or iPad | Partly covered | The app route is two sentences with no steps, no pictures and no TestFlight prerequisite (F-IP2). |
| Painter | Move from the userscript to the extension | Partly covered | Buttons are under Settings → About, which the page does not say (F-IN3). |
| Painter | Update Caelestis | Missing | Only the iOS Userscripts route has update steps (F-IN4). |
| Painter | Place my image on Wplace | Covered | Pictures are stale (F-GS2). |
| Painter | Paint my template: see what is left, pick a colour, paint only what is needed | Partly covered | Getting started stops before the overlay helps; the loop lives in Overlay and painting under "Find remaining work" (F-GS1, F-OP6). |
| Painter | Bring templates from Blue Marble or a ZIP | Covered | Dense step (F-TE5). |
| Painter | Tidy my library: folders, tags, search, hide | Partly covered | Filters named but not explained; row pictures stale (F-TE3, F-TE8). |
| Painter | Export or back up my templates, or send them to someone | Partly covered | Folder ZIP export is missing (F-TE2). |
| Painter | Make the overlay readable: marker styles, colours, hide art | Covered | One picture for the whole marker system (F-OP2). |
| Painter | Rearrange or hide controls on the map | Covered | No picture or GIF (F-WP2). |
| Painter | Get told when my charges are full | Covered | Split between two pages; no picture. |
| Painter | Keep a friends list | Missing | F-PC1. |
| Painter | Paint an alliance HQ, avatar or banner | Covered | Pictures not tied to steps (F-AC2). |
| Painter | Watch the whole canvas change over time | Missing | archive.caelest.is (F-DA3). |
| Member | Join my group's server | Partly covered | Manual steps 2 to 4 no longer match Settings (F-CS1). |
| Member | See what others are doing and not collide with them | Partly covered | Two kinds of claim, never contrasted; settings paths wrong (F-PC3, F-PC6). |
| Member | See how a shared template is going and when it finishes | Partly covered | Finish calendar missing; overlap rule missing (F-PC1, F-PC2). |
| Member | Control what I share | Partly covered | Page heading and layout differ from the UI; wiki and UI disagree on what a report contains (F-SS1, F-SS5). |
| Member | Follow progress from a browser, without Wplace | Covered | Intro buries the task (F-DA1). |
| Lead | Invite painters | Partly covered | Spread over three pages; invite link is a side note (F-AT2). |
| Lead | Share a template with the group and publish it | Partly covered | "Publish" is never a step in any setup flow (F-SH2). |
| Lead | Update shared artwork | Partly covered | Studio page says a replacement keeps its size; it does not (F-TS1). |
| Lead | Mark work finished, set dates, import old history | Covered | Mixed into a painter page (F-PC5). |
| Lead | Moderate: ban a painter, find linked accounts | Partly covered | Linked accounts sits under Event servers though every server has it (F-ES2). |
| Lead | Run a Territory capture | Dormant | Event over; lobby list does not appear (F-TV1). |
| Self-hoster | Choose how to deploy | Partly covered | Helm row is wrong (F-SH1). |
| Self-hoster | Run it with Docker and let my group reach it | Partly covered | Ends at `localhost`; HTTPS and `ORIGIN` are on other pages (F-RD1). |
| Self-hoster | Deploy on Cloudflare | Covered | |
| Self-hoster | Deploy on Kubernetes | Partly covered | No SQLite and filesystem path (F-SH1). |
| Self-hoster | First hour as admin: connect, add art, publish, invite, brand | Partly covered | Spread over five pages (F-SH2). |
| Self-hoster | Update safely, back up, restore, move | Covered | Update steps in four places with different safety (F-DU1). |
| Anyone | Fix something that is not working | Partly covered | Painter and server problems share a page; common painter problems missing (F-TR3, F-TR4). |

## 3. Findings

Each finding has an id for the rewrite plan. Cross-cutting findings come first because they recur on most pages.

### Cross-cutting

**F-X1 · Inaccurate · P0 · Settings paths, every page that names one**
Settings is now a list of pages: Servers, Features, Notifications, Other painters, Privacy and sharing, Painting, Keyboard, Accessibility, Performance, About. Danger zone opens from Painting and Diagnostics from About. The wiki still describes one scrolling page.
Evidence: `packages/ui/src/settings/SettingsPanel.svelte:98-114` (page titles), `:226-237` (top level), `:341` (Diagnostics under About), `:357` (Danger zone under Painting).

| Wiki says | UI has |
| --- | --- |
| **Settings → Keyboard shortcuts** | Settings → **Keyboard** |
| **Settings → Diagnostics → Debug logging** | Settings → **About** → **Diagnostics** |
| **Dangerous settings** | Settings → **Painting** → **Danger zone** |
| "Sharing and painters" | two pages: **Privacy and sharing**, **Other painters** |
| "Wplace appearance and performance" | two pages: **Accessibility**, **Performance** |
| "expand the server" | Settings → **Servers** → click the server; it opens as its own page |
| "Check your Caelestis version in **Settings**" | Settings → **About** |

Fix: correct each path; in the rewrite, give every settings instruction as a full path from the panel.

**F-X2 · Wrong visual · P1 · about 40 screenshots**
Images last changed on 26 October show the old panel: Appearance and Settings as header buttons, no rail, no Reload tiles button, four hover buttons on each row, rounded sans-serif styling. Images from 19 November onward show the pixel style but still the single-page Settings. Nothing was recaptured after the 10 December redesign. One page can show three generations of UI.
Evidence: `git log -1 -- <image>` dates; compare `images/templates/row-actions.png` and `images/panel/panel-header.png` with `packages/ui/src/panel/Panel.svelte:244-270`.
Stale by content: everything under `images/settings/` except `wplace-performance.png`; `images/getting-started/*`; `images/overview/templates-and-overlay.png`; `images/templates/{row-actions,filters,sort-and-filter,lifecycle,export-menu}.png`; `images/progress/template-progress.png`; `images/overlay/colour-visibility.png`; `images/painting/{colour-work,select-colour}.png`; `images/self-hosting/edit-server-details-button.png`.
Fix: recapture in one session after the rewrite, in one UI style.

**F-X3 · Inaccurate · P0 · "Go to"**
The row button and menu entry read **Fly to**. The wiki says **Go to** in `Templates.md` (the action table and the Events paragraph), and two screenshots show a **Go to** entry.
Evidence: `apps/userscript/src/ui/tree-menu.ts:395`, `:468`; `apps/userscript/src/ui/tree-rows.ts:79`.

**F-X4 · Structure · P1 · Territory Weekend content**
The event closed on 30 November 2026 at 16:00 UTC. Five places still speak of it as coming: `Use Caelestis/index.md` row, `Run a server/index.md`, `Territory-event-capture-lobbies.md`, `Event-servers.md`, and the `B`/`Shift+B` sentence in `Settings-and-shortcuts.md`. The product site already says the lobby list no longer appears and asks whether the feature returns (`apps/web/content/territory.md:9-11`). The code still ships it (`apps/userscript/src/features.ts:77`, `apps/backend/src/server/config.ts:34`).
Fix: owner decides between deleting both pages and keeping them as one archived page out of the main navigation. Either way, remove the five forward-looking mentions.

**F-X5 · Structure · P1 · whole vault**
Pages follow the UI: panel, templates, studio, overlay, progress, settings. A task crosses them. "Paint my template" needs Getting started, Overlay and painting, and Settings. "Invite my group" needs Authentication and tokens, Connect to a server and Event servers. Three pages mix readers: Progress and collaboration (painter, member, admin), Troubleshooting (painter, self-hoster), Templates (painter, admin).
Fix: one page per story in section 2, grouped by reader. Keep Settings and shortcuts as the single reference page.

**F-X6 · Reader context · P1 · terms used before they are explained**
Painters meet these with no definition: "panel rail", "dock", "stage", "widget", "draft", "committed paint", "charges", "tile", "presence", "viewport", "canvas" (meaning world map versus alliance editor), "observed", "coverage gap", "season", "Pawtect".
Fix: define each in a clause at first use on each page. A short glossary page is worth having for "rail", "draft", "charges" and "tile".

### index.md

**F-IX1 · Structure · P1 · "I want to…" table**
The same table appears in `Use Caelestis/index.md` with different wording for the same links ("Arrange map controls and save a layout" versus "Move, resize or hide controls and save a layout"). The order is arbitrary: Edit layout is first, before importing a template. No row for iPhone, troubleshooting or backing up.
Fix: one table, ordered by the journey: install, place, paint, organise, join a server, follow progress, fix.

**F-IX2 · Incomplete · P2 · "Run a server"**
"You can run both with Docker or on Cloudflare" omits Kubernetes, which `Run a server/index.md` lists.

**F-IX3 · Wrong visual · P1 · hero image**
`images/overview/templates-and-overlay.png` shows the old panel (F-X2). It is the first thing a newcomer sees.

### Start here / index.md

**F-SI1 · Phrasing · P2**
"[Install Caelestis or move to the extension](Install)" reads as one odd link. Better: "[Install Caelestis](Install), then follow [Getting started](Getting-started) to place your first template. You don't need a server for that."

### Start here / Install.md

**F-IN1 · Inaccurate, wrong visual · P1 · "Click the Caelestis moon among the map controls"**
In the default layout the moon sits in the bottom-right corner beside Wplace's Favorite places, at large size. The picture shows it in the middle of the right-hand column. The picture is also an iPhone capture (`images/ios/ios-caelestis-button.png`) used for a desktop step, which the screenshot rules forbid ("no step points to an unrelated capture").
Evidence: `apps/userscript/src/ui/layout-items.ts:255` (`br: [['c-menu', 'w-favourites']]`), `:265-268`.
Fix: "Click the Caelestis moon in the bottom-right corner of the map." Desktop capture of that corner, moon outlined.

**F-IN2 · Incomplete · P1 · Safari on Mac**
The Safari app ships for macOS 13 and later through the same TestFlight. The page covers Firefox, Chrome and iPhone only.
Evidence: `apps/safari/README.md:3`, `:11-14`, `:33-34`.

**F-IN3 · Inaccurate · P1 · "Move from the userscript to the extension"**
"Open **Settings** on Wplace with both enabled" stops one level short. The buttons are on Settings → **About**, and connections are on Settings → **Servers**. Labels match the code.
Evidence: `SettingsPanel.svelte:329-340`; `apps/userscript/src/ui/settings-controller.ts:368-373`.

**F-IN4 · Incomplete · P2 · updating**
Nothing says how a desktop install updates. The store updates the extension; the userscript shows a toast when a new version is on GitHub (`GlobalSettings.svelte:33-35`). One sentence each.

**F-IN5 · Incomplete, structure · P2 · which one to choose**
The page never says when to pick the userscript over the extension. The migration section sits between the two install routes, so a new reader passes through it. Put it last.

**F-IN6 · Reader context · P2**
"Your local templates already live in Wplace's site storage." is an implementation detail. Better: "Your local templates stay where they are. Both copies read the same ones."

### Start here / Getting-started.md

**F-GS1 · Incomplete · P1 · page stops before the goal**
After **Save**, "Paint a pixel" describes painting in Wplace itself. Nothing shows how the template helps: the markers, the counts on the palette, Shift to paint only what is needed. The reader's goal is to paint the template, and those steps are in `Overlay-and-painting.md` under "Find remaining work". Also missing: you must be signed in to Wplace to paint.
Fix: fold "select a colour, read its count, hold Shift and paint" into this page as the last three steps.

**F-GS2 · Wrong visual · P1**
`placed-template.png` shows the old panel. `select-colour.png` shows a strawberry and the paint drawer with no overlay, no markers and no Caelestis control, so it does not show "where the template asks for that colour". No picture for step 1 (the menu with **Create from image**) or step 3 (dragging in the studio).

**F-GS3 · Phrasing · P2 · step 1**
"Right-click **Local**" has no touch equivalent here. Rows also get a menu button on this branch (`.changeset/tree-row-buttons.md`). Better: "Open the menu on **Local** (right-click it, or hold it on a touchscreen) and choose **Create from image**."

**F-GS4 · Reader context · P2**
"Place a draft pixel" assumes the reader knows Wplace's draft-then-submit model. Add: "Wplace keeps pixels as a draft until you press its paint button."

### Start here / Connect-to-a-server.md

**F-CS1 · Inaccurate · P0 · steps 1 to 4 and the closing step**
The manual route no longer matches the UI. After **Settings** the reader must open **Servers** before any address field appears. A server row opens a page of its own; it does not expand. There is no **Back to templates**: the header's back button is labelled with the previous page's name (Servers, then Settings, then Caelestis). All four `connection-*.png` images show the old inline layout.
Evidence: `SettingsPanel.svelte:238-258` (address field on the Servers page), `:248` (row opens `server:` page), `:259-298`; `packages/ui/src/panel/Panel.svelte:300-304` (back button).
Fix: 1. Settings → Servers. 2. Enter the address, **Add**. 3. Click the server. 4. Paste the token, **Connect**. 5. Use the back button in the header until you reach your templates.

**F-CS2 · Structure, phrasing · P1 · first paragraph**
One paragraph holds the invite route, its result, a warning and a fallback. "Share it only with its intended recipient" has an unclear "it" and addresses the person who made the link, not the one joining.
Fix: two headed routes, "I have an invite link" and "I have an address and a token". Move the sharing warning to the token page.

**F-CS3 · Reader context · P1 · "Use **Report** for painting reports, presence, and claims."**
The joiner cannot choose a scope; they were given a token. They need to know what theirs allows. The server page says only "Your token can read this server" or "can change this server" (`SettingsPanel.svelte:163`).
Fix: "If you can see templates but other painters can't see you, your token is read-only. Ask the owner for one that can report."

**F-CS4 · Reader context · P2**
"If the owner gave you a complete endpoint, enter that instead." Better: "If the address already ends in a path, such as `/backend`, enter it as given."

**F-CS5 · Wrong visual · P2**
`server-connection.png` shows backend versions `1.0.0`; the backend is at 2.1.0.

### Start here / iPhone-and-iPad.md

**F-IP1 · Inaccurate · P1 · how the app is distributed**
Three sources disagree. The wiki says TestFlight, which matches `apps/safari/README.md:33-34`. The userscript changelog says "available for Safari on iPhone and iPad through the App Store" (1.15.0, `110ca7b`). The product site says "it isn't in the App Store yet" and recommends Userscripts first (`apps/web/content/iphone.md:6`, `:33`).
Fix: owner confirms the channel. If TestFlight, say "beta" in the wiki and decide which route the page leads with.

**F-IP2 · Incomplete · P1 · the app route**
"Open the app and follow its steps" is the whole procedure. Missing: the TestFlight app must be installed first; what the reader sees when it worked; where the moon is. The Userscripts route below has seven steps and seven pictures for the method the page treats as second choice.
Fix: numbered steps to the moon on Wplace, with captures of the app's setup screen and Safari's extension permission prompt.

**F-IP3 · Structure · P2**
"Charges-full notifications" sits between the two install routes. Move it after both. The page's `order: 2` collides with Getting started's `order: 2`.

### Use Caelestis / index.md

**F-UI1 · Inaccurate · P1 · Territory row**
"removed after the event ends on 30 November 2026 at 16:00 UTC" is in the past (F-X4).

### Use Caelestis / Wplace-panel.md

**F-WP1 · Incomplete · P1 · default layout sentence**
"The marker controls sit on the left. Measure, Claims and Other painters sit on the right." The left edge also has **Selected colour**; the right also has **Friends** and **Finish calendar**. The sentence never says where the moon is.
Evidence: `layout-items.ts:252-255`.

**F-WP2 · Missing visual · P1 · Edit layout**
The whole section has no image. Docks, the Hidden tray, the layout bar and the size menu are all described in prose. A short GIF of one drag into a dock replaces step 1; one still of the bar (**Layout**, **Reset**, **Cancel**, **Done**) covers the rest.

**F-WP3 · Reader context · P2**
"Wplace's profile menu is another stage with its own docks." "Stage" is an internal name (`layout-items.ts:17`). Better: "You can also drop Caelestis controls into Wplace's profile menu."

**F-WP4 · Structure · P2**
The page is a tour of the panel, then Edit layout, then the level calculator. "Estimate the time to a level" is a painting task with no link to the panel. The title "Wplace panel" names Wplace for something Caelestis draws.

### Use Caelestis / Templates.md

**F-TE1 · Inaccurate · P0 · "Go to"** See F-X3.

**F-TE2 · Incomplete · P1 · export a folder**
A folder, Local or a server exports as one ZIP of `.wplace` or `.png` files from its menu. No mention.
Evidence: `.changeset/export-folder-zip.md`; `tree-menu.ts:450-459`.

**F-TE3 · Wrong visual · P1 · row pictures**
`row-actions.png` shows four hover buttons. On this branch a template row has Fly to, a menu button and Expand progress; a folder row has **New template** (which opens Import template and Capture from canvas) and **New folder**. `import-template.png` circles an import button that is now inside **New template**.
Evidence: `.changeset/tree-row-buttons.md`; `tree-rows.ts:52-82`.

**F-TE4 · Reader context · P1 · action table**
"Make the committed canvas pixels the target for the whole template." and "Select part of a world template to update from committed paint." Better: "**Use canvas artwork**: replace the template with what is painted on the map now, for example after the group agreed on a change." "**Update an area**: the same, for a part you select."

**F-TE5 · Phrasing · P1 · Import, steps 2 and 3**
Step 2 packs three file types and a file-name rule into one paragraph. Use a table: file type, what it carries, what happens. Step 3, "connect as an administrator and show the destination folder before importing", does not say what "show" means. Better: "To import into a server folder, connect with an administrator token and make sure the folder's eye is on."

**F-TE6 · Reader context · P2**
"Templates can contain up to 64 megapixels. Caelestis loads artwork into memory as you view it. The tree keeps its progress and previews while other artwork is out of view." Keep the limit, with an example ("up to 64 million pixels, for example 8,000 × 8,000"), and drop the rest. Evidence for the limit: `apps/userscript/src/templates/server-sync.ts:187`.

**F-TE7 · Reader context · P1 · "Use Wplace templates and events"**
"Caelestis syncs local templates with Wplace's personal templates" is at the bottom of the page. A new painter needs it early: templates made in Caelestis appear in Wplace's own template list and the other way round. The Seven Seals paragraph names an event with no date; check whether it is still running.

**F-TE8 · Incomplete · P2 · filters**
"Use the filters for sources, visibility, states, alarms, claims and tags." "Alarms", "states" and "claims" are not explained here. Say what each finds, or give one example ("show only templates that are losing pixels").

**F-TE9 · Structure · P1**
Eight tasks on one page, with the admin-only "Manage shared artwork" among painter tasks. Split into: bring a template in; organise; export and back up; share with a server (admin).

### Use Caelestis / Template-studio.md

**F-TS1 · Inaccurate · P0 · "A replacement keeps the template's dimensions."**
Since 1.14.0 a replacement can be any size.
Evidence: `apps/userscript/CHANGELOG.md` 1.14.0, `aa83344` ("no longer locks its size") and `3eeb3b5`.
Fix: "The new image starts at the template's current size. You can resize or crop it freely."

**F-TS2 · Reader context · P1 · "Adjust tones and dither"**
The section lists controls by name (Levels, Curves, OKLCH, Waveform, Parade, Vectorscope, CIE chromaticity, Serpentine scan, Resample, Matte) and never says when a painter would want one. A painter wants "my image looks muddy in Wplace's colours".
Fix: lead with outcomes. "Too dark or flat: add Levels." "Banding in gradients: turn on dithering." "Colours you don't own: choose Owned." Keep the control list as reference below.

**F-TS3 · Structure · P2**
"Prepare the image" repeats Getting started. "Revise server artwork" repeats Templates' "Replace from image". Keep each once.

### Use Caelestis / Overlay-and-painting.md

**F-OP1 · Incomplete · P1 · presets**
"Use **Presets** to try full, corner or small pixels" omits **Diamond**.
Evidence: `packages/ui/src/appearance/values.ts:468`; changelog 1.15.0 `4925a5c`.

**F-OP2 · Missing visual · P1 · markers**
Four marker kinds and a four-step style editor share one picture of corner markers. The screenshot rules ask for the same marker at two zoom levels. Nine images in `images/overlay/` and `images/painting/` are unused and may be leftovers: `full-pixel-outline`, `small-pixel-outline`, `pixel-style`, `marker-settings`, `template-display-menu`, `markers-close`, `markers-wide`, `mismatch-markers`, `charge-countdown`.
Fix: one annotated capture naming template, mismatch, target and overflow markers on the same patch of map. Delete or recapture the unused files.

**F-OP3 · Reader context · P1 · opening**
"These controls adjust the view and preserve the stored artwork." The page then opens on a taxonomy of markers before saying what a marker is. Better: "Markers are small shapes Caelestis draws on pixels that need attention. Changing them never changes your template."

**F-OP4 · Inaccurate · P2 · "**Use defaults**"**
The switch reads "Use default template markers", "Use default colours" and so on, one per group.
Evidence: `packages/ui/src/appearance/AppearanceEditor.svelte:113`.

**F-OP5 · Phrasing · P1 · "Find remaining work", step 1**
Four sentences, ending in an exception about a Danger zone switch: "On a pixel you drafted, Wplace picks your draft's colour, unless you middle-click with **Keep picking while dragging** on." Better: "Select a colour in Wplace's paint drawer. To take a colour from the template instead, use Wplace's picker or middle-click a template pixel." Move the draft exception to the Danger zone table.

**F-OP6 · Structure · P1**
The painter's core loop, "Find remaining work", is the fourth section, after marker styling and per-template appearance. Measuring, hiding art and the charge reminder are separate tasks on the same page. Make the loop its own page (or the end of Getting started) and move styling behind it.

**F-OP7 · Phrasing · P2**
"After a flight or jump, Wplace paints where the mouse last moved until you move it again." Better: "After Caelestis moves the map for you, Wplace still paints where your mouse was. Move the mouse before you paint."

**F-OP8 · Missing visual · P2 · charge reminder**
No picture of the countdown with its calendar icon, though `images/painting/charge-countdown.png` exists unused.

### Use Caelestis / Progress-and-collaboration.md

**F-PC1 · Incomplete · P1 · Friends and Finish calendar**
Two controls in the default layout have no documentation. **Friends**: a list of Wplace players with notes and tags, shown on Wplace's pixel card, with CSV import and export. **Finish calendar**: a month view of when each server template finishes at its pace.
Evidence: `.changeset/friends-list.md`, `.changeset/finish-calendar.md`; `apps/userscript/src/features.ts:95-105`; `packages/ui/src/friends/FriendsMenu.svelte`; `packages/ui/src/finish-calendar/`.

**F-PC2 · Incomplete · P1 · overlapping templates**
Where templates overlap, only the top one is drawn and counted (1.15.0, `7bac00a`). A painter who sees a template "missing pixels" or a progress figure change has nowhere to learn this.

**F-PC3 · Inaccurate · P1 · "Enable **Share where I am** in Settings"**
It is on Settings → **Privacy and sharing**; **Show other painters** is on Settings → **Other painters** (F-X1).

**F-PC4 · Reader context · P1**
"Server progress measures observed canvas pixels. Paint reports identify contributors. A coverage gap means some of the canvas has not been observed yet." Better: "The server counts progress from the map tiles its members' browsers have loaded. If nobody has looked at part of a template lately, that part shows as a gap, not as finished."

**F-PC5 · Structure · P1**
Painter tasks (read progress, favourites), member tasks (painters, claims) and admin tasks (progress dates, Mark as, backfill, bans) alternate down the page. Split by reader.

**F-PC6 · Reader context · P1 · two kinds of claim**
"Claim an area for this painting session" (Ctrl-drag, gone when the drawer closes) and "Draw a region claim" (saved, 30 days) are never compared. Open with one line on each and when to use it.

**F-PC7 · Reader context · P2 · Backfill**
"the Eralyon archive" and "a season 0 server" are undefined. "For a folder job, both your client and server must support folder backfill… With a template-only version, run the action on each template" is version history; drop it.

**F-PC8 · Phrasing · P2 · "Finished, frozen, and warnings"**
The table lists three "states", but only Finished and Frozen are under **Mark as…**; a grief warning is something the server raises. "Reopening alone does not thaw it" uses two metaphors for one action. Better: "Clearing **Finished** does not restart the timelapse. Clear **Frozen** too."

**F-PC9 · Wrong visual · P1**
`template-progress.png` shows the old panel and no graph, though the text beside it describes the graph and **Pace window**; its caption says "userscript progress". `lifecycle.png` shows the old menu with **Go to**. `backfill-folder.png` and `backfill-template.png` are unused while backfill step 2 (the dotted calendar) has no picture.

### Use Caelestis / Settings-and-shortcuts.md

**F-SS1 · Inaccurate · P0 · headings and paths** See F-X1. Every heading on this page except Features, Painting and Notifications names something the UI calls differently or puts elsewhere.

**F-SS2 · Inaccurate · P2 · "Expand its entry to see the backend version."**
The version is on the row itself (`SettingsPanel.svelte:250`).

**F-SS3 · Incomplete · P1**
Not documented: **Visible marker limit** on Performance (`SettingsPanel.svelte:323-327`); **Dark theme** on Accessibility (`:318`); removing a key with the × beside it and actions with two keys (`:386-388`); the list of what Features can switch (`apps/userscript/src/features.ts:59-185`).

**F-SS4 · Wrong visual · P1**
`sharing.png` shows headings "Contribution" and "Painters" on one page and lacks **Fill painters' viewports**, which the table beside it lists. `dangerous-settings.png` is headed "Dangerous settings". `server-connection.png`, `rebinding.png`, `diagnostics.png` and `shortcut-reference.png` predate the redesign.

**F-SS5 · Inaccurate · P1 · what a report contains**
Wiki: "Sends paint reports to servers with templates on the painted tile. Reports can include pixels outside the artwork." "Sends the whole fetched tile". UI hint: "Shares paint activity only in areas covered by server templates" (`GlobalSettings.svelte:40-41`, `:60-61`). One of them misstates what leaves the browser. This is a privacy statement, so the owner should settle it and make both say the same.

**F-SS6 · Reader context · P1 · Danger zone**
"each switch enables an action that sends simulated input to Wplace… Wplace records the listed Pawtect flags" does not tell a painter the risk. The UI's own text does: the switches trip Wplace's anticheat flags, do not get you banned automatically, and are off by default (`GlobalSettings.svelte:86`). Use that. The flag codes can stay as reference.

**F-SS7 · Phrasing · P2**
"On an alliance HQ, avatar or banner, these controls work inside the editor regardless of the world-map switches. If Wplace's world paint drawer is open underneath, **Paint past skipped pixels** still needs its world-map switch." Better: "In an alliance editor these actions always work; Wplace does not check for them there."

### Use Caelestis / Alliance-canvases.md

**F-AC1 · Incomplete · P2**
No step says how to reach an editor in Wplace or who may edit an HQ. One sentence.

**F-AC2 · Wrong visual · P2**
Three near-identical editor captures follow the steps as a block. None is tied to a step. Keep one beside step 1 with the Caelestis rail outlined.

**F-AC3 · Phrasing · P2**
"Use image files here. Blue Marble and native world-map files carry world coordinates." Better: "Start from an image. A Blue Marble or `.wplace` file is tied to a place on the world map and can't be placed here."

### Use Caelestis / Dashboard.md

**F-DA1 · Reader context · P1 · first paragraph**
Four of its six sentences are redirect history: caelestis.mia.cx, "the server and token move only together", links "from before it moved to /frontend". A reader who wants to see their group's progress needs none of it. Move it to Troubleshooting under "My old dashboard link".

**F-DA2 · Structure · P2**
"Find the artwork" opens with how to install Caelestis.

**F-DA3 · Incomplete · P1 · world timelapse**
archive.caelest.is, "fly anywhere, scrub through time, and export a clip", has no page or link.
Evidence: `.changeset/timelapse-first-release.md`; `apps/timelapse/wrangler.toml:5`.

**F-DA4 · Reader context · P2**
"Cloudflare servers refresh published templates' share GIFs daily." belongs with self-hosting.

**F-DA5 · Phrasing · P2**
"Individual lines count reported placements and the painter's Wplace colour." Better: "A painter's line counts the pixels their browser reported, drawn in their Wplace colour."

**F-DA6 · Wrong visual · P2**
Six dashboard captures date from 26 October, before pace lines changed to steps (`82fa942`) and the home page gained its heading (`3c39d3e`). Recapture with the rest. No picture of the Leaderboard.

### Use Caelestis / Troubleshooting.md

**F-TR1 · Inaccurate · P1** "Settings → Diagnostics" and "Check your Caelestis version in Settings": see F-X1.

**F-TR2 · Inaccurate · P2 · "require version 1.1.0 or later"**
The current version is 1.17.1 and the stores carry it. The sentence is history. "Follow the manager's browser-specific instructions in Install Caelestis" points to a page with one line on the subject.

**F-TR3 · Structure · P1**
"A container fails to start", "An upgrade failed" and the `CAELESTIS_READ_TOKEN` paragraph are for self-hosters. Move them to a troubleshooting page under Run a server.

**F-TR4 · Incomplete · P1 · missing painter problems**
- My template does not show: its eye is off, another template covers it (F-PC2), or it is on another canvas.
- A control is gone: hidden in Edit layout, or its feature is off in Settings → Features (`Wplace-panel.md` explains the difference, Troubleshooting does not link it).
- Wplace's art disappeared: **Hide art outside templates** is on.
- Edit layout cannot move some Wplace controls: they are matched by their English labels (`layout-items.ts:20-22`), so they stay put when Wplace runs in another language.
- The iPhone app is installed and no moon appears.

**F-TR5 · Phrasing · P2**
"A **token** status means the server needs a valid credential." Better: "A **token** badge means the server wants an access token."

### Use Caelestis / Territory-event-capture-lobbies.md

**F-TV1 · Inaccurate · P0 · whole page**
"The event ends on 30 November 2026" and every step after it describe something a reader cannot do today: the lobby list appears only on the event arena while the event is live (F-X4). At 150 lines it is the longest page in the section.

**F-TV2 · Reader context · P2 · if the page is kept**
Version notes fill the text: "older than backend 1.11", "Caelestis 1.9.1 or older", "960 on an event server older than backend 1.9", and "this version of Caelestis or later", which names no version on an unversioned site. The page leads with hosting; the task most readers have, "Draft and paint at your slot", is last. The capture images are 180 to 276 pixels wide and will blur at docs width.

### Run a server / index.md

**F-RI1 · Inaccurate · P1**
"Event-server support will be removed after the event ends on 30 November 2026" (F-X4).

### Run a server / Self-hosting.md

**F-SH1 · Inaccurate · P1 · Kubernetes row**
"Helm chart with PostgreSQL, such as CNPG, and S3". On this branch the chart also runs SQLite and filesystem storage on a persistent volume. `Kubernetes-with-Helm.md` has the same claim in its first paragraph and no steps for that path. `DIRECTION.md:59` still says PostgreSQL only and needs the same correction by its owner.
Evidence: `.changeset/helm-sqlite-filesystem.md`; `deploy/helm/caelestis/values.yaml:29`, `:44`, `:53-58`.

**F-SH2 · Structure, incomplete · P1 · the first hour as admin**
After install, an admin has to connect, add a template, publish it, invite painters and brand the dashboard. Those steps are on five pages: Run with Docker, Connect to a server, Templates ("Manage shared artwork"), Authentication and tokens, and here ("Set up the dashboard for your group", inside a deployment chooser). No setup flow says **Publish**: Run with Docker says "Published templates then appear on the dashboard" without saying how to publish one.
Fix: one page, "Set up your server for a group", linked as the last step of each deployment guide.

**F-SH3 · Reader context · P2**
CNPG is never expanded on this page (only on the CNPG stack page, as CloudNativePG). "Backend replicas" (ownership lock, transaction pooling) is advanced; a first-time Docker reader should be told they can skip it.

### Run a server / Authentication-and-tokens.md

**F-AT1 · Inaccurate · P1 · "In **Settings**, expand the server and find **Access tokens**."**
Settings → Servers → the server's page (F-X1). `create-read-token.png` and `access-tokens.png` show the old inline layout.

**F-AT2 · Structure · P1**
The page serves a group lead ("invite a painter") and a deployer (`ADMIN_TOKEN`, `CAELESTIS_READ_TOKEN`, `OPEN_ACCESS`). The lead's best route, **Copy invite link**, is one clause in the middle. Lead with "Invite a painter" as three steps, and move environment variables to a reference section.

### Run a server / Run-with-Docker.md

**F-RD1 · Incomplete · P1 · stops at localhost**
The guide ends with a dashboard only that machine can open. A group needs HTTPS, a proxy that forwards WebSockets and `ORIGIN`; those are in Self-hosting ("What you need") and Docker Compose stacks ("Test a stack over HTTPS"). Add a last step, "Let your group reach it", with both links.

**F-RD2 · Inaccurate · P1 · "Connect from Wplace"**
"choose **Settings**… Enter `http://localhost:3000` and click **Add**" skips **Servers** (F-CS1). Both pictures are stale.

**F-RD3 · Reader context · P2 · `SEASON`**
"The Wplace season whose canvas you are using" gives no way to find the value. `.env.example` defaults to `0`. Say what to enter today and when it would change.

**F-RD4 · Structure · P2 · "Stop or update"**
The update commands come first; "Before an update, follow Deployment and upgrades" comes after them. Put the warning first or remove the commands and link (F-DU1).

### Run a server / Deploy-on-Cloudflare.md

**F-CF1 · Reader context · P2**
"Use the Node version in the repository's `Dockerfile` and the pnpm version in `package.json`." Name the versions, or give the commands that print them.

**F-CF2 · Phrasing · P2**
"Use the self-hosted configuration examples. The normal `wrangler.toml` files contain the project's own deployment settings." Better: "Copy the `wrangler.self-hosted.example.toml` files in step 3. The plain `wrangler.toml` files deploy the official site and will not work for you."

**F-CF3 · Incomplete · P2 · "Connect painters"**
"Give them the backend URL and their token" skips the invite link, which carries both.

### Run a server / Deployment-and-upgrades.md

**F-DU1 · Structure · P1 · four places to update Docker**
Run with Docker ("Stop or update"), Docker Compose stacks ("Common operations"), Container images ("Pin a release") and this page each give update commands. Only this page stops the applications and takes a backup first. A reader who lands on any of the other three updates without one.
Fix: keep the commands here only.

**F-DU2 · Reader context · P2 · "before this change"**
"A checkout from before this change builds from source and names `:local` images." No change is named. It is backend 1.8.0 (`da40135`). "For frontend configs created with Cloudflare adapter v8" is the same kind of history. Name the version or move both to release notes.

### Run a server / Event-servers.md

**F-ES1 · Inaccurate · P1** Event over (F-X4).

**F-ES2 · Structure · P1 · "Find linked accounts"**
Every server records linked accounts, not only event servers. Bans are documented on Progress and collaboration. Together they are the lead's moderation story and deserve one page.
Evidence: `DIRECTION.md:54`; backend changelog 1.12.0 `e2cfd03`; `apps/frontend/src/routes/admin/accounts/+page.svelte:88-101`.

**F-ES3 · Incomplete · P2**
The three log recipes are `kubectl` only. Docker readers need `docker compose logs backend | grep …`.

**F-ES4 · Phrasing · P2**
"The territory event paints over Wplace's territory socket instead: its reply reads as `/paint` would answer: `200` accepted, `429` rate-limited and `403` any other refusal." Two colons in one sentence. Use a three-row table.

### Run a server / Storage-and-backups.md

**F-SB1 · Structure · P1**
The page is titled for backups and opens with "Move between deployments". Order by frequency: what to keep, back up, restore, then move.

**F-SB2 · Reader context · P2**
"Build the archive client with `pnpm --filter @caelestis/backend build`" assumes Node, pnpm and installed dependencies, which a Docker reader does not have. State the prerequisite.

**F-SB3 · Phrasing · P2**
"A D1 export plus an R2 copy is not a complete equivalent of the portable backup below." Better: "On Cloudflare, back up with a server archive (below). Exporting D1 and copying R2 misses the state kept in Durable Objects."

**F-SB4 · Incomplete · P2**
A group lead can back up every template from the panel (**Back up** on the server's menu, `Templates.md`). This page does not mention it as the light option.

### Run a server / Kubernetes-with-Helm.md

**F-KH1 · Inaccurate · P1** PostgreSQL and S3 are no longer required (F-SH1).

**F-KH2 · Structure · P2**
"Install from a checkout" is mostly about pinning images. The page creates the namespace by hand in the first section and then passes `--create-namespace`.

### Run a server / Docker reference

**F-DR1 · Phrasing · P2 · `Docker-Compose-with-PostgreSQL.md`, Parameters**
The "Required" column holds "Yes", "Yes", "Set explicitly", "Yes". Say what happens if `SEASON` is left out.

No other findings in `Container-images.md`, `Docker-Compose-stacks.md`, `Docker-Compose-with-CNPG.md` or `S3-object-storage.md`: file names, variables and defaults match `compose.yaml`, `deploy/compose/` and `.env.example`.

## 4. Missing visuals

Highest value first. All captures should come from one session after the rewrite (F-X2).

1. **Install, step 2**: desktop Wplace, bottom-right corner, the moon outlined beside Favorite places. Replaces the iPhone capture.
2. **Connect to a server, steps 1 to 4**: four captures of the current flow: Settings list with **Servers** outlined; Servers page with the address typed and **Add**; a server row with its **token** badge; the server's page with the token field and **Connect**.
3. **Getting started, step 1**: the menu on **Local** open, **Create from image** outlined.
4. **Getting started, painting**: one capture with a template on the map at pixel zoom, a colour selected, target markers on the pixels that need it, and the count on that swatch. Replaces `select-colour.png`.
5. **Edit layout**: a GIF of five seconds or less dragging one control into a dock, then a still of the bar with **Layout**, **Reset**, **Cancel** and **Done**.
6. **Overlay and painting, markers**: one annotated capture naming the four marker kinds on the same patch of map; then one marker at two zoom levels in **Art pixels** and **Screen pixels**.
7. **iPhone, app route**: the app's setup screen, Safari's "allow on wplace.live" prompt, and the moon on Wplace.
8. **Templates, rows**: a template row and a folder row as they are now, with the menu button outlined; the **New template** menu open.
9. **Settings and shortcuts**: the top-level Settings list as a map of the section; current captures of Privacy and sharing, Other painters and Danger zone.
10. **Progress**: an expanded row showing the graph, pace line and **Pace window**; the Backfill calendar with its dotted days (step 2).
11. **Collaboration**: the Painters drawer with a painter row, **Claim a region** and one claim; a GIF of a Ctrl-drag session claim; the right-click painter menu with **Fly to** and the bans, on a demonstration server.
12. **Friends** and **Finish calendar**: one capture each, when their pages exist.
13. **Authentication and tokens**: the server's page with **Access tokens** and the form, on a demonstration server with masked values.
14. **Charge reminder**: the countdown above Paint showing the calendar icon.
15. **Dashboard**: recapture home, template, pace and timelapse; add the Leaderboard.
16. **Alliance canvases**: one editor capture beside step 1 with the Caelestis rail outlined, in place of three.
17. **Run with Docker, "Let your group reach it"**: a diagram of browser → HTTPS proxy → frontend → backend, showing where `ORIGIN` and WebSocket forwarding apply.
