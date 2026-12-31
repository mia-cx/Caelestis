# @caelestis/userscript

## 1.21.0

### Minor Changes

- 849555b: Claim a region, Show other painters and claims, and Finish calendar stay off the screen until you add your first server.
- 40686bc: Buttons have clearer icons, so you can tell what each one does.
- 66f352d: Group buttons behind one in edit layout by dropping one on another, as the marker buttons now start out.
- 1bbe53f: A short guide on your first run shows what each button does and that you can move, resize or hide all of them.

### Patch Changes

- d5bec58: On a phone, edit layout leaves every dock on the map in reach, and buttons drag off the panel's rail by touch.
- 189521c: In edit layout, a button dropped on the panel's rail works from its first press.
- f0872ef: Caelestis is now licensed under the Mozilla Public License 2.0.

## 1.20.2

### Patch Changes

- 0bd8e00: The Paint button stays on screen on phones, a little smaller when it doesn't fit, instead of hiding behind the More button.

## 1.20.1

### Patch Changes

- 688dc5e: Backfill reads a template's older history from Wplace Museum, which holds the same daily snapshots by Hugi-R and its own recording since 10 December 2026.
- 62444fc: The backfill form is titled for what it imports: a template's or folder's history.

## 1.20.0

### Minor Changes

- 53b5a87: A Christmas challenges window lists the sticker challenges in the villages you've passed on the map, those missing from your album first, until the end of 2026.
- 24534b7: Move, resize and hide the Christmas event's buttons in edit layout, like Wplace's other controls.
- c097791: The Christmas challenges window has a refresh button that takes out the challenges others got and adds the new ones.
- 840747d: The Christmas event's race dialog tells you when someone else already got the challenge, while you still pick your stickers.

### Patch Changes

- 24534b7: The charge countdown sits above the Christmas event's buttons instead of covering them.

## 1.19.1

### Patch Changes

- 84f1b2b: Firefox can install the newest Caelestis again, because the extension now fits the size its store allows.

## 1.19.0

### Minor Changes

- cc0a20c: Interface text now comes from a translation catalog, ready for community translations.

### Patch Changes

- 5517493: Name tags on claims and other painters show and hide as soon as the pointer moves, even once the map has finished loading.

## 1.18.0

### Minor Changes

- abe9316: Back up Local or a server to one file from its menu, and restore it in another browser or send it to another painter.
- 54c8cf5: Export a folder, Local, or a server from its menu as one ZIP of `.wplace` or `.png` files, with subfolders as directories.
- 98574ad: A Finish calendar control opens a month calendar of when each server template finishes at its pace, or finished, and picking one flies to it.
- 6a2bda0: A Friends control opens a list of Wplace players you saved, each with a note and tags.
  
  - Wplace's pixel card shows a friend's tags and note, with Add friend or Edit friend.
  - Friends in your alliance who share their last pixel get a button that flies the map there.
  - The list imports and exports Friends book CSV files, and the extension syncs it through your browser account.
- ac35855: Snapshot from canvas exports a selected area of the map to PNG in one step, without adding a template.
- 8a9d51a: Template rows show only their main buttons, with a menu button for everything else, and Capture and Snapshot get icons that say what they do.

### Patch Changes

- 08c566b: Enter confirms a confirmation, such as Delete, and Escape still cancels.
- a37901b: Friends stay removed on every device, edits to one friend on two devices both keep, and friends kept only on this device show Not synced.
- 6ac30c5: Progress graphs and the finish calendar read a folder again when the server could only send part of its history.
- 0819da0: Other painters has its own map pin icon, and Friends uses the group icon it had.
- 9287c31: Templates imported into a server no longer show up briefly in Wplace's own template list.
- a4a8df4: Templates imported into a server no longer show up in Local while they upload.
- 93a6097: The **Report my activity** and **Share tiles** hints say they share whole map tiles, which can include pixels outside a server's templates.
- e3d7aef: In Wplace's dark theme, Caelestis's pressed and primary buttons are Wplace's blue again, not the blurple of Wplace's Paint button.
- c8d670b: Open the Wplace archive at the spot you’re looking at with the arrows above Settings.

## 1.17.1

### Patch Changes

- ef6b75a: The iOS Safari app passes App Store Connect's manifest check, so it reaches TestFlight again.

## 1.17.0

### Minor Changes

- ca2a292: The art toggle now hides only the art outside your templates, so each template's progress stays visible while you draw.
- ca2a292: Pressing the charge countdown saves a calendar event for the moment your charges are full.
- ca2a292: Edit layout keeps the panel open, and its rail's toggles now move to the map, and map controls onto the rail.
- ca2a292: Edit layout can put Caelestis items anywhere in Wplace's profile menu, where they span its width like its own menu buttons.
- ca2a292: Edit layout can put Caelestis controls and widgets, like the level calculator, in Wplace's profile menu.
- ca2a292: Edit layout, from the panel's rail, moves, resizes and hides Wplace's map controls and Caelestis's, and this device keeps the result.
- ca2a292: Expanded progress graphs a template's or folder's progress over time, with one pace line and the estimated completion.
- ca2a292: Settings has a Features page that switches each Caelestis feature on or off, from tile borders and markers to the capture lobby, shortcuts and the charge countdown.
- ca2a292: A Painted art toggle on the rail, beside Tile borders, hides the art painted on the map, so templates stand out while you draw.
- ca2a292: Edit layout keeps several named layouts: pick, create, rename, duplicate or delete them in its dialog, and the one you pick applies at once.

### Patch Changes

- ca2a292: Appearance's choice and pixel style buttons keep their border and width on hover.
- ca2a292: Appearance gives each marker group the same marker style: unit, shape, fill and outline, and position, with two-zoom previews and a reset on every row and group.
- ca2a292: Backfill picks its start day on a calendar, with a dot on every day that has an Eralyon snapshot.
- 9c7ee9e: Templates from current Blue Marble versions import at their position, from a JSON export or a downloaded PNG.
- ca2a292: The charge countdown never shows charges you don't have yet when Wplace re-reads your account while a paint is on its way.
- ca2a292: The charge countdown no longer spends a paint twice when Wplace re-reads your account around it.
- ca2a292: The charges-full notification follows the newest charge reading from any tab, after a reload too.
- ca2a292: On iPhone and iPad, the Caelestis app can notify you when your charges are full.
- ca2a292: A Wplace control moved onto the panel's rail stays there, and works, while the panel is popped out.
- ca2a292: In edit layout, Wplace's profile menu scrolls on short screens, so every spot in it can be reached.
- dce60fd: Expand progress on a template in a folder you just opened shows the whole progress detail again, instead of cutting it off at the row's old height.
- ca2a292: Folders' right-click menu offers "Show only this", and a row with no actions opens no menu instead of an empty one.
- ca2a292: Folder progress graphs load in one request, however many templates the folder holds, and the server reuses the sum for five minutes.
- ca2a292: Caelestis's menus, popovers and dialogs follow Wplace's colour-blind filter, as its map, markers and panel already did.
- c7c974a: Import a ZIP of templates, such as a Ditherette batch, in one go: each `.wplace` lands at its place, in folders that follow the archive's directories.
- ca2a292: A level calculator widget, shown from edit layout, gives your level and the pixels and time to a goal level at your charge rate.
- 18b0dfb: Live sync recovers when its connection falls out of step, instead of staying stuck on stale progress.
- 0243c89: The map pans smoothly again with hundreds of templates.
- ca2a292: Caelestis buttons on the map are drawn by Wplace's own button style, so they match its map buttons in every state.
- ca2a292: Marker sizes, corners, offsets and outlines are measured in art pixels or screen pixels, and saved appearances keep their look.
- ca2a292: Measure, on the panel's rail, draws a line on the map and reads its length in pixels across and down, in a straight line, and in tiles.
- ca2a292: Template, mismatch and target markers draw as polygons, stars, crosses or tinted sprites, with rounded corners and a contrast outline, in art or screen pixels.
- ca2a292: While painting, overflow markers show each draft outside every template or on a pixel that is already correct, before it spends a charge.
- c0b61eb: Wplace's colour picker and middle-click pick read the tile already on screen instead of downloading it again, with a **Pick from loaded tiles** switch under Wplace performance.
- ca2a292: Progress dates are picked on one calendar: click the start, then the end, and clear either to leave it open.
- ca2a292: Progress dates open in a dialog in the middle of the screen, like Backfill.
- ca2a292: The panel's rail switches target and overflow markers on and off, and the alliance editor's rail switches its target markers.
- ca2a292: Every slider shows its reset button, greyed out while the value is the default.
- ca2a292: The template studio previews its draft in full pixels, at an opacity set from its bar and remembered, whatever the overlay appearance says.
- ca2a292: A Tile borders switch on the panel's rail and in Settings › Painting shows where each 1,000 × 1,000 tile ends on the map.
- dce60fd: Progress bars in the template tree are the same width on folders and templates; the hover buttons cover the bar instead of widening it.

## 1.16.1

### Patch Changes

- af16195: Capture lobbies plan and score walls faster: reading what a wall would enclose takes about a third of the time it did.

## 1.16.0

### Minor Changes

- 76c9363: Add a Fill painters' viewports switch that leaves only their edges, off by default on touch screens, where no pointer hovers to move the fill aside.

## 1.15.0

### Minor Changes

- 4925a5c: Add a Diamond pixel style, a small rounded diamond, and let each pixel style preset set the contrast outline: on for Small pixel and Diamond, off for Full pixel and Corner.
- 01399b3: Markers are larger by default, 12 pixels, and markers for other colours stay at full strength in yellow while following the selected colour.
- 01399b3: Add a Thickness setting for mismatch and selected-colour markers.
- 110ca7b: The extension is available for Safari on iPhone and iPad through the App Store.
- 7bac00a: Where templates overlap, only the top one is drawn and checked: a template's pixels under a visible template above it no longer draw, show mismatches or count toward its progress.

### Patch Changes

- d7722ee: Templates draw when a userscript manager such as Tampermonkey starts Caelestis after Wplace's map has loaded, within a few seconds and without moving the map.
- 90e0c86: The extension icon and the mark on the rail button and panel header show the new moon in Wplace palette colours.
- ae0a480: Opacity keys 1 to 5 change the default opacity when the template in view uses the defaults, or when no template is in view.
- b5517f1: With simulated input off, Wplace's own picker and middle-click pick select the template colour again, without flashing the picked pixel.
- bbcda9a: On the world canvas, Wplace's picker and middle-click pick template colours without any Dangerous settings enabled.
  
  - The **Picker reads templates** and **Middle-click picks template colours** switches have been removed.
  - You can enable **Keep picking while dragging** on its own.
- 5be8eb8: Let admins set progress dates for templates and folders without deleting graph or timelapse history.
- c7c8d13: Holding Space through an arrow-key pan draws Wplace's straight line again on the next mouse move.
- 6ff9bea: Template studio windows, curves, and the draft's frame stop dragging when the mouse button is released outside them, such as outside the browser window.

## 1.14.0

### Minor Changes

- aa83344: Replacing a server template in the studio no longer locks its size: a new image starts inside the template's current footprint, and its size, proportions and crop are free to change.
- 3eeb3b5: A new version of a server template can be any size, so artwork can grow or shrink at its edges, and Replace offers every Local template on the same surface.

### Patch Changes

- 815c64e: A server template move the server refuses now says why in a toast, instead of Apply doing nothing.

## 1.13.1

### Patch Changes

- 448efdf: Caelestis reads and saves Wplace's own templates again after Wplace's latest update, which had left it showing "Wplace template APIs are unavailable".

## 1.13.0

### Minor Changes

- b5c74b2: An administrator can ban a painter from the event or from the whole server, which keeps them off every canvas, season and live update, and the Banned list shows each ban's scope.

### Patch Changes

- b5c74b2: A right-drag over a painter's viewport rotates the map without opening the painter menu, and brushing past a painter in that menu no longer opens their actions.

## 1.12.1

### Patch Changes

- f78157a: A host can lock in a wall however many painters are in the lobby, and start the countdown once every pixel is drafted.

## 1.12.0

### Minor Changes

- 9e6ac71: An administrator can ban a painter from the Painters drawer, which keeps their Wplace account and their browser off the server's presence until they unban them.
- cb38c59: An administrator can right-click other painters' viewports on the map to fly to or ban any painter there.
- c3794d6: A host can open a private capture lobby that only people with its code can join, and whose members' viewports and drafts only the others in it see.

### Patch Changes

- 088ac36: While a painter is in a capture lobby, only that lobby's server sees their viewport and draft; their other servers see them again once they leave.

## 1.11.1

### Patch Changes

- 827bb48: Templates, markers and other painters' viewports draw over the territory event's team colours, however late Wplace adds them.

## 1.11.0

### Minor Changes

- 9a84aad: The capture lobby host can cancel a countdown, which takes the lobby back to before Start with its wall, drafts and Ready kept.
- 2851a07: A capture lobby's bar shows what its locked wall gains from Lock in through the countdown and after it.
- 2851a07: After a capture countdown, the card reads Wplace's map and says whether the wall closed and its centre filled, with each leg's painted pixels.

## 1.10.0

### Minor Changes

- 889c94c: Capture lobbies plan walls for up to 64 painters and take drawn walls of up to 8,192 pixels, and Caelestis 1.9.1 or older sees only lobbies within its old bounds.

## 1.9.1

### Patch Changes

- 0da7a72: A capture lobby's host has an actions menu on their own row.
  
  - Hosts can take back the closing leg by choosing **Give closing leg** in their own menu, replacing **Take closing leg** on the closer's row.

## 1.9.0

### Minor Changes

- 44a185a: Capture lobby hosts can **Start without a shape** for moves the planner doesn't make, such as a slide: painters go in steps by how far their drafts are from the team's territory.

### Patch Changes

- 44a185a: Start countdown opens once painters with a slot have drafted every pixel of the wall between them, even when someone left their place.
- 44a185a: A capture lobby's host takes the closing leg back with **Take closing leg** on the closer's row.

## 1.8.16

### Patch Changes

- a13771c: A capture lobby host's drawn wall can touch your territory at one end only, and is painted out from that end leg by leg; one that touches it nowhere says so.
- a13771c: Remove wall drops a capture lobby's drawn wall before Lock in, in the wall editor or on its row among the proposals.

## 1.8.15

### Patch Changes

- 1e4db9b: Capture lobby hosts can set the Anchor inset, 0 to 10 pixels, and proposed walls reach that deep into your territory at each end.

## 1.8.14

### Patch Changes

- 9096116: Caelestis no longer clicks Paint at your capture slot: the Paint at my capture slot switch is gone, and every painter submits by hand at the final tone.

## 1.8.13

### Patch Changes

- 3120d25: A capture lobby's host can order its painters by latency to Wplace, slowest first, and each row shows the round trip it was ordered by.

## 1.8.12

### Patch Changes

- 84266be: Presence keeps sending when the computer's clock jumps backwards, instead of stalling lobby actions and reports.

## 1.8.11

### Patch Changes

- 972cb8b: After a lock-in, a capture lobby's host or an administrator can switch a waiting painter into any place, an empty one too, without cutting the wall again.
- 972cb8b: An administrator painting in a capture lobby can take host.

## 1.8.10

### Patch Changes

- cf0ec69: Capture lobby hosts can draw a wall of their own and lock it in beside the planned ones.

## 1.8.9

### Patch Changes

- fd7899f: The capture card lists lobbies from every connected event server under each server's name, and New lobby opens one on the server you choose.

## 1.8.8

### Patch Changes

- d127d00: Capture lobby hosts can plan walls for Max capture, Balanced or Safe, which adds pillars so one cut loses one section.

## 1.8.7

### Patch Changes

- 0fd8ace: Painters can watch a capture lobby without painting in it, and its host or an administrator can kick a member, move them to watching, or make them host.

## 1.8.6

### Patch Changes

- 48f723e: The capture lobby card shows in browsers whose userscript manager starts Caelestis after Wplace has loaded, such as Edge and Firefox on Android.

## 1.8.5

### Patch Changes

- 20af783: The territory event's Paint panel always shows Erase, without a Dangerous setting to turn on.

## 1.8.4

### Patch Changes

- 1374965: Capture lobby painters can press Ready, and a host can turn on Wait for Ready so Start countdown waits for everyone.
- 1374965: Start countdown unlocks once every pixel of the capture wall is drafted, whoever drafted it.
- d0f0114: A Dangerous setting adds an Erase button to the territory event's Paint panel, so phone painters can follow the caterpillar guide.

## 1.8.3

### Patch Changes

- db1828d: Only Lock in hands out capture legs, so a painter joining or leaving afterwards no longer re-cuts everyone's legs and wipes their drafts.
- 96aebea: The Caelestis button on the map is now the moon logo, and the panel header groups its controls, with an outlined Settings button.
- c3e2b67: The capture lobby card collapses to a bar that keeps the countdown, folds the host's settings, and fits a phone's touch targets.
- 54d6ee3: Capture lobbies open for every painter on an event team, including painters in Wplace's top 10.
- ad96fb5: Opening an invite link always shows whether it connected, even with action feedback off.
- ad96fb5: An invite link replaces a saved server's rejected token instead of doing nothing.
- 2daa15e: A territory event draft that Wplace refuses stays drafted, so clicking Paint again submits it.
- ad60b6c: Caelestis connects to servers in Safari before 17.4.
- 677e7b1: Capture slots and latency reports time territory event paints by their socket message and reply, instead of recording `no-request`.

## 1.8.2

### Patch Changes

- 876c53a: Event servers log each painter's latency to Wplace every few minutes, including how long their Paint clicks take to reach it, without a capture.

## 1.8.1

### Patch Changes

- 316b6ab: Opening a capture lobby recognises your Wplace team in every userscript manager.
- f7bd875: Capture walls start 3 pixels inside your territory at each end, so a cut at the border is part of that painter's leg.

## 1.8.0

### Minor Changes

- d15b173: Anyone who can paint opens and hosts a capture lobby, the largest lobbies list first, and event-runner tokens are no longer offered.

## 1.7.0

### Minor Changes

- 697154e: Runners can give a capture lobby's closing leg, and the captured area it brings, to another member.
- a1d57a0: Runners set how long a capture lobby counts down, and New lobby opens with the settings they last chose.
- 0cd54c9: On an event server, admins see painters from every team, and Nearby painters shows each painter's team.

### Patch Changes

- cdbb70e: Leg pixels your team already holds count as drafted, so a leg over painted ground no longer holds up the countdown.
- 6739895: Runners can plan the next shape in the same lobby once a capture has finished.
- d5c32ce: Event servers log how each capture slot landed, including the painter's latency to Wplace.

## 1.6.1

### Patch Changes

- c444aec: Drafts placed with the territory event's Paint panel count toward capture legs and show to other painters, even with no template over them.

## 1.6.0

### Minor Changes

- 3aa72ce: Up to half a capture lobby can guard anchors, and runners can cut the wall into the fewest legs with the other painters in reserve.
- ac6866a: Capture runs gather in lobbies that propose walls on their own and cut the locked-in wall into one leg per painter.

## 1.5.0

### Minor Changes

- 838ba63: A capture run's stagger now goes down to 100 ms, as tight as painters clicking by hand can time it.
- 64109a8: B opens and commits the territory event's Paint, and the new Shift+B shortcut does the same for Swap shade.

### Patch Changes

- d11e626: Other painters' drafts carry dark stripes, so a draft in the same hue as the ground beneath it, such as a team's colour on its own territory, stays easy to see.
- 990bd25: Event servers let any token connect from any team again, routing each session by the team it reports, so one shared token works for painters on every team.

## 1.4.0

### Minor Changes

- 9859888: The administrator who opens a capture run paints its closing line when they join, so the captured area is theirs.
- 9859888: Go waits until every painter in a capture run has drafted their whole line.
- 9859888: Administrators set the stagger between capture steps when they open a run, from 200 ms to 2 s.
- 70050d6: Event servers bind each token to the first event team it is used with, so a session that claims another team sees nothing, and the capture card says which team the token is for.

## 1.3.0

### Minor Changes

- 5e72766: A capture run is for the opening administrator's event team: only that team's painters can join it, and every member sees the wall in that team's colours.
- 5e72766: Capture runs coordinate a group in Wplace's territory event: Caelestis plans a wall from the live map, shows each painter their line, counts down to their slot with beeps, and can press Paint at it.
- 83608d0: Admins on an event server can invite event runners, and an invited organiser's browser swaps the invite for its own token and shows them the capture-run controls.
- 5a27995: Event servers keep each event team to itself: painters see only their own team's viewports, drafts and capture run, each team runs its own capture, and claims are off.

### Patch Changes

- 99ad8e9: Capture walls end each leg where it meets your territory, so on a slanted or stepped border they hug it and claim more for the same pixels.
- 635f82e: Other painters' drafted pixels have an outline in their colour with a dark line inside it, so they stay visible over artwork of the same hue, such as a territory event's team colours.
- 2868668: The map stays smoother with dozens of painters on screen: their viewports, drafts, name tags and capture-run lines are drawn with less work each frame.

## 1.2.1

### Patch Changes

- e1cf90f: Your Wplace identity and owned colours update whenever Wplace reads your account, and clear when it reports you signed out.
- e1cf90f: Moving a server folder on an alliance canvas no longer refuses with "Some templates in that folder have not finished loading yet".
- e1cf90f: Alliance templates show their remaining colours on Wplace's palette while the artboard cannot be read, and keep their last counts after their pixels are unloaded, as the template tree does.
- e1cf90f: The claim button, the Painters drawer and the M shortcut all say why claiming is unavailable, such as a missing token, a season mismatch or an open alliance artboard.
- e1cf90f: The claim editor and quick claims pick the same pixel at tile edges, and the claim brush width can no longer be set to 0.
- dbfcc22: The Claim a region button names the key you bound to claim mode, or none when it is unbound, instead of always saying M.
- 054c967: Closing Tags or Server details returns focus to the row that opened it.
- e1cf90f: Disconnecting a server clears everything kept for it: its mismatch masks, unsent tile reports, pending upload checks and the anonymous live id, so reconnecting starts fresh.
- ee47a36: The userscript downloads Ditherette's image processing once, pinned by version and hash, instead of carrying it in every update, which makes it 2.9 MB smaller.
- c10fa5e: Opening a template's progress from the grid view moves keyboard focus into the progress pane.
- e1cf90f: A server's live connection no longer drops when a newer template list arrives while the previous one is still downloading, and a list too large for memory is no longer drawn.
- e1cf90f: The Apply and Cancel buttons for placing a template no longer flicker when the window is too short to show them.
- e1cf90f: Refreshing a server's templates after live updates shows the refreshed list instead of keeping the older one.
- e1cf90f: Closing the shortcut reference returns focus to the control that had it, including one inside the panel.
- e1cf90f: Keyboard shortcuts keep working after you click a checkbox, radio button or button in settings.
- e1cf90f: Shift-paint works while a checkbox has focus and with Wplace's legacy picker, and a Dangerous setting whose parent is off now shows as off.
- 21adba2: The tag filter box and checkboxes take the shared corner radius, so they turn square in Wplace's pixel style.
- d660f49: A template studio window dropped near the bottom of the screen remembers the place it was drawn at, so it no longer opens lower on a taller screen.
- f334c42: Every switch knob in the panel shades like Wplace's own switches, instead of only nested settings rows.
- e1cf90f: Updating a server's token no longer leaves its row stuck on "Checking…" when another connect or disconnect is still running.
- 57543a5: Template colour progress in the menu uses the website's colour rows and sort orders, in the tree and in the grid's progress pane.
- c8fb174: Dragging a template over a folder it cannot move into no longer outlines the folder as a drop target.
- 3032cf5: The tree's search, sort and filter fields share the panel's corner radius.
- b67940a: Template menus stay attached to their buttons while the panel scrolls or the window resizes, instead of closing or drifting off them.

## 1.2.0

### Minor Changes

- f1ac26b: Server folders can backfill history for every template inside them at once, reading each archive tile only once even when several templates share it.
- 6f89915: The extension's toolbar popup shows Dangerous settings, and a switch changed there applies to open Wplace tabs at once.

### Patch Changes

- 484f8b8: Settings move from the userscript to the extension, and Import and Send appear, when the userscript manager starts Caelestis after Wplace's own scripts, as Violentmonkey does.

## 1.1.0

### Minor Changes

- 37789f0: Update cursor after flying, under Dangerous settings, moves Wplace's paint target under the mouse when a flight, jump or pan ends.
- 37789f0: Simulated-input switches now live under Settings → Dangerous settings, with descriptions and the Pawtect flags each one trips.
  
  - Picker reads templates and Middle-click picks template colours replace Caelestis colour picking.
  - Paint past skipped pixels moves from Painting into Dangerous settings.
  - Cycle unfinished colours controls both cycling keys, and Paint key commits drafts controls draft submission.
- 8030440: Templates can be exported as a .png of their artwork, next to Export .wplace in the right-click menu.
- ebaf2eb: Wplace's own colour picker picks the template colour on the world map, without simulating any input.
- 82469fa: Colour cycling and committing a paint draft from the keyboard now need the Simulated clicks switch in the shortcut settings, because Wplace flags simulated clicks on your account.
- cc92c4f: Every feature that simulates input on Wplace has its own switch, which names the Wplace flags it trips.

### Patch Changes

- da93461: Alliance picture and banner overlays, and the Caelestis menu beside them, stay put while Wplace checks the draft for new edits instead of disappearing and animating back every few seconds.
- 8ad0d2c: Template outlines in the alliance picture and banner editors sit under the painted art again, so a finished template no longer shows outlines over its pixels.
- 7dc1130: Every Dangerous settings feature works on HQ, avatar and banner canvases without its switch, since Wplace doesn't flag input there, so the picker and middle-click pick template colours there again.
- 8030440: Server templates on HQ, avatar and banner canvases export again instead of reporting they have not finished loading.
- 108aef9: The extension's description on the browser's extensions page now says what Caelestis does on Wplace.
- 37789f0: Colour-cycling shortcuts are greyed out while their Dangerous settings switch is off, and Dangerous settings name the keys each switch uses.
- 4dc62f9: The extension's moon icon has a clear background instead of a faint checkerboard.
- fced3a9: Wplace's own colour picker answers clicks by default; turn on **Caelestis colour picking** in Settings → Painting to pick from templates and placed pixels, including with the middle button.
- e94baf3: After the camera moves, Space waits for a real mouse move before painting so it never paints a stale target.
- 37789f0: Server rows use the panel font, and expand carets and close buttons across the panels show their icons instead of text glyphs.
- 845537e: By default, Shift+Space painting no longer simulates input that Wplace flags.
  
  - The brush waits at skipped pixels; enable Paint past skipped pixels in Settings → Painting to restore the old behaviour that simulates input.
- c63055d: The keyboard in the shortcut reference stays still while you hover keys, so a long description such as claim mode's no longer pushes the keys out from under the pointer and flickers.

## 1.0.1

### Patch Changes

- d5e7a37: The browser extension shows the Caelestis moon in the toolbar and on the extensions page.
- bc06dc6: The template studio no longer freezes the alliance HQ canvas after each result or move: its draft has no markers to compare, as on the world map.
- 9696a8b: Dragging a large template on the alliance HQ canvas stays smooth: its markers wait until it rests instead of recomparing every pixel each frame.
- e94a7c1: Panning the alliance HQ canvas stays smooth with large templates: moving the view no longer recompares every template pixel each frame.
- 06ca089: Wplace's HQ templates sit where Wplace places them on every HQ size, not only the largest.
- a602658: The template studio splits Colours into a Palette panel, for which colours the template may use, and a Colour panel, for how pixels match them and how transparency becomes pixels.
- 92b0f6c: The template studio's handles stay inside the alliance canvas, where Wplace clips the art, instead of spilling over the rest of the editor.
- d98509b: The template studio shows its resize and crop handles on alliance HQ and picture canvases, as it does on the world map.

## 1.0.0

### Major Changes

- d421e5e: Release Caelestis 1.0.0 across the userscript, browser extension, dashboard, and backend.

### Minor Changes

- 22b0d6e: Lay out every template studio panel the same way, with each setting's label in one column and the whole window scrolling when it outgrows the screen.
  
  - Size puts Scale first and always shows how it resamples.
  - Yes/no settings are switches, choices share one style, and long select labels end in an ellipsis before the caret.
- 664399c: Lay the template studio out as Ditherette does, with the image shown only on the map and crop's numbers in a small card under the crop.
  
  - Every panel has a tab, and dragging the rest of a header moves the whole window with every panel docked inside it.
  - Size and Dither share a tab group over Colours on the left, with Effects on the right.
  - Replace image sits in the bar, and before there is an image the map offers a file, the clipboard or a web address.
  - A new template lands in the middle of the view even when the map is zoomed out past its pixels.
- 53ba026: Let every template studio window float and move by its header, and add Reset aspect ratio to Size.
  
  - Tabs are square and the Scale slider matches Caelestis's other sliders in pixel style.
- 7f7d6f1: Resize and crop the template studio's image with handles on the map, where the template is drawn.
  
  - Corners keep proportions and edges stretch one side; Shift swaps the two.
  - Crop mode shows the whole source image and applies the crop on Apply.
- 01fbec0: Show the template studio's everyday settings first, with the rest folded under More options in Size, Colours and Dither.
  
  - Size takes width and height side by side, and scale as a percentage.
  - Colour matching joins Colours, so its own window is gone.
- 8055848: Make the template studio's windows easier to read, with larger text and only the controls that apply.
  
  - Drop an image anywhere over the studio to load it.
  - On phones the bar wraps as name and Save, tools, then the readout.
- 1f469d6: Arrange the template studio's panels freely: drag one to float it, dock it to an edge, split it beside another panel, or stack it as a tab, with every docked panel kept in view.

### Patch Changes

- 078cd56: Changing a setting with the template panel open rebuilds its tree once instead of twice.
- d927463: Alliance template progress in the panel and the Paint palette is counted once per artboard change instead of on every redraw, so large alliance templates no longer stall Wplace.
- b4174aa: Large templates on an alliance artboard show the part in view while the rest is still loading.
- 89d8c70: Hovering a large claim shape with a claim tool no longer redraws the shape on every pointer move.
- 72741e9: Scrolling and pinching the map outside claim mode no longer waits on Caelestis's claim editor.
- 72972de: Saved region claims no longer redraw their pixels or rewrite the claim journal each time Caelestis checks them against your servers.
- 74ae89c: Template Studio now loads its image processor the first time you open it, instead of every time Wplace starts.
- 1924ab8: Painting a few draft pixels copies only the changed area of the tile instead of the whole tile.
- 8dbe0dd: Moving a template, opening Paint, or showing a template now re-downloads only the Wplace tiles that newly need reading, instead of every visible tile on each step.
- 88db870: Load the FalseType font and Caelestis's cursors again when the userscript runs through a userscript manager.
- 172ef31: Holding a template mid-move or editing a draft no longer rebuilds the template list on every frame.
- defb01b: On the alliance headquarters canvas, A and D now skip colours the focused template has finished, as they do on the world canvas.
- 34e6696: The alliance headquarters' Show only the selected colour button no longer tells you to open Wplace's paint drawer while it is already open.
- 1224373: On the alliance headquarters canvas, unsubmitted drafts now count toward mismatch markers and progress, as they do on the world canvas.
- 8d52266: On the alliance headquarters canvas, templates now draw above the painted art, as they do on the world canvas, instead of disappearing under it.
- 3492783: Wplace's colour picker no longer gets stuck on the alliance headquarters canvas: picking an empty pixel, or a colour Caelestis cannot match, now works as it does without Caelestis.
- 155f753: Shift+click on the alliance headquarters canvas now paints only where the template wants the selected colour, as it does on the world canvas.
- b10b284: Shift+Space now paints only the template's unfinished pixels for the selected colour on the alliance headquarters canvas too, as it does on the world canvas.
- 17d0e88: Importing a template on the alliance headquarters canvas now opens a template studio you can use, instead of one stuck behind Wplace's alliance window.
- c2c24ab: Importing a template file no longer gets stuck when Blue Marble runs alongside Caelestis.
- 95d4aa7: Returning to the Wplace tab and changing a Local template's visibility, name, folder, appearance or position no longer reads every template's pixels again; only artwork that changed is loaded.
- ecadf9e: The userscript starts Caelestis once in the page, instead of also loading all of it in the userscript manager.
- 7d3a235: The marker budget now limits how many markers the GPU is sent, not only how many it draws, so dense tiles cost the same as the budget instead of every marker on them.
- b1a0a38: Mismatch highlights stay visible while a tile is rechecked after someone paints on it, and the recheck downloads nothing when they are unchanged.
- 66599ed: An offline server no longer redraws the panel and map every few seconds while Caelestis waits for it to come back.
- 3d16d43: Contrast outlines no longer make the browser recalculate page styles on every frame while the map pans.
- 5b146f8: Painting, erasing or submitting a pixel on a tile with many markers now updates only that pixel's marker, instead of copying and re-uploading every marker on the tile.
- 2f1ac61: The template panel no longer rebuilds its tree when painters move or pixel progress changes, and stops rereading the server cache on every refresh.
- 9b968c7: A large template on the map shows the part in view within a few frames instead of waiting for the whole template to load.
- 14567e2: Panning the map no longer makes Caelestis re-measure Wplace's controls every frame; the rail, template controls and charge chip move only when Wplace's layout actually changes.
- ce05ad4: The Caelestis rail now spaces its buttons like Wplace's own rail, including the tighter pixel UI.
- 793ffc0: Caelestis's rail buttons stay visible while painting when Wplace shows its Store button in the corner.
- 8eb56f7: A new version of a server template now decodes only the parts that changed, instead of the whole template.
- 6a539a6: Connecting to a server, or loading the page, now downloads each server's template list once instead of twice.
- 28cea2b: A map full of templates that are not changing no longer re-checks each one on every frame.
- a852a6b: Visible templates draw again, and the template shortcuts work again, when Blue Marble runs alongside Caelestis.
- e70def2: A wide view with markers on no longer downloads its tiles over and over while idle.
- 0cf09bb: Wplace no longer waits for Caelestis to read a tile before drawing it; tiles are read in a worker.
- 294b202: At startup, Caelestis reads Wplace's code once for its labels, personal templates, and events, instead of up to three times.

## 0.20.0

### Minor Changes

- 40b9038: Reload tiles from the panel header to see what changed under your templates without reloading the page, including templates out of view.
- b3aad7a: Dither a template in the template studio's Dither window, with every Ditherette algorithm, its strength, Adaptive placement, and serpentine scanning.
- e1ebd8c: Grade an image in the template studio's Effects window: Levels, Curves, brightness and contrast, exposure, white balance, hue and saturation, and Palette fit, each with an optional mask.
- 7d0e24c: Choose a template's colours in the template studio's Palette window, from the All, Free, Premium, and Owned presets or one swatch at a time, and how it matches them in the Colour space window.
- 9ca4b3f: Use the template studio on a phone: its windows share one sheet along the bottom, and tapping the open tab again folds it away to show the map.
- 610ba28: Compare the source, the graded image, and the template in the template studio's Scopes window: histogram, waveform, parade, vectorscope, and chromaticity.
- e13ebc8: Make a template from any image in the template studio: crop and scale it in tool windows over the map, drag it into place, and save it, with Ditherette processing on the GPU when it can.
- 3ca15e8: Undo and redo edits in the template studio, from its bar or with the undo and redo shortcuts.

### Patch Changes

- f7f87e9: Adding, reloading, moving, or showing and hiding a large Local template no longer stalls the tab while Wplace re-renders its copy of the art.
- 656c13e: Local template progress now scans every tile when Blue Marble or another userscript rewrites Wplace's tiles.
- 0553014: Dragging a template into place by touch no longer pans the map underneath it.
- 1623ca0: Caelestis now loads templates and runs its shortcuts under userscript managers that keep scripts in a sandbox of their own.
- 5f1cef8: Importing templates works again after Wplace's latest update.

## 0.19.0

### Minor Changes

- da5649c: Import templates up to 64 megapixels, up from 16.

## 0.18.2

### Patch Changes

- 632af5d: Show a template you import into a server while you place it, with Apply and Cancel, even when Local is hidden.

## 0.18.1

### Patch Changes

- 0e18ffe: Seven Seals fragments and Wplace templates now show in browsers with canvas fingerprinting protection, such as Helium.

## 0.18.0

### Minor Changes

- c7ebe01: Keep any number of templates, holding only the ones you can see in memory and reloading the rest from browser storage when you need them.
  
  - Large catalogs and Wplace's Seven Seals overlays no longer fail to load when memory is full.
  - Server templates load from this browser's copy instead of downloading again each visit.
  - Progress bars and previews stay while a template is out of memory.
- 5ca62b4: Large templates with little painted on them now cost memory, disk space and graphics memory only for the areas that are painted, so many more fit at once.

### Patch Changes

- 0d55d96: Unpublished server templates no longer leave their folders, pixels or mismatch masks in storage that Wplace's page can read; admins download drafts again after a reload.
- 0317320: Wplace's own Seven Seals overlay stays hidden even when Caelestis can't draw the fragment.

## 0.17.0

### Minor Changes

- 2c8ddcd: Draw Wplace's official Seven Seals overlays with Caelestis styling, and list every open fragment in a read-only Events folder.
  
  - Each fragment row shows Wplace's progress and offers Go to, show/hide, and Copy to Local.
  - Shift+Space painting, middle-click picking, markers, and palette counts work on the seals.

### Patch Changes

- c178740: Keep the charge countdown above Wplace's Paint button when Wplace is shown in a language other than English.
- 7cc3751: Refuse to move or change the art of a hidden template, or to add templates to a hidden folder, with a warning that names what to show first.
- e6f9248: Add Show only this to a template’s menu to hide everything else in its folder.
- 340430b: Colour navigation and full progress counts now reach Wplace alliance templates.
- c972ca5: Show Wplace personal and alliance templates again after Wplace's latest update changed its overlay renderer.
- a358fe5: Paint shortcuts, Shift+Space painting, colour picking, and alliance editors work when Wplace is shown in a language other than English.

## 0.16.3

### Patch Changes

- 8f7df15: Show a copyable invite link alongside each newly created access token.

## 0.16.2

### Patch Changes

- ff6cc04: A template's right-click menu takes keyboard focus when it opens, so arrow keys and Enter work right away.
- 6ed9542: A template's right-click menu stays steady while template progress updates, instead of flickering and replaying its opening animation.

## 0.16.1

### Patch Changes

- 54db9f0: FalseType replaces all of Wplace's text, and the FalseType font and Caelestis cursors switches are back in Wplace's Accessibility settings, under Legacy UI and Use native OS cursor.
- ae749ac: FalseType and Caelestis cursors now load in Tampermonkey and other userscript managers that run Caelestis in a sandbox.
- 303c39d: Fix colour picking from local templates when Wplace uses a translated language with Legacy UI.

## 0.16.0

### Minor Changes

- f9995fc: Hold Shift while painting to draw only unfinished template pixels that need the selected colour.

### Patch Changes

- b845f81: Caelestis now draws its own pixel cursors on Wplace, with a Caelestis cursors switch under Use native OS cursor in Wplace's Accessibility settings to turn them off.
- c2468eb: Capture art from the canvas as a new template with Capture from canvas, beside Import template.
  
  - Select the art with the claim tools, then download it as a PNG or add it as a template and drag it into place.
- ec401af: Keep captured artwork exact and preserve selections on placement failures without letting cancelled captures interrupt later edits.
- 14b0bb8: Keep capture and claim toolbar actions visible and clickable above the docked panel.
- cf509c3: Wrap capture toolbar actions on narrow screens so Cancel, Download PNG, and Add as template remain reachable.
- ffdecb0: Claim mode tools and the toolbar animate in and out.
- 2cf4ef2: Add a "Claims only while painting" setting that hides region claims until Wplace's paint drawer is open.
- cccbda8: Replace Wplace's pixel font with FalseType while Wplace's pixel fonts are on.
- 88cd4b1: FalseType stays smooth and legible after Wplace turned off font smoothing for its pixel fonts.
- b845f81: Turn off the new FalseType font switch, under Pixelated fonts in Wplace's Accessibility settings, to get Wplace's own pixel font back.
- 9ede931: Match Wplace template imports to their saved scale, palette, dithering, and transparency.
- 04a1269: In grid view, folder cards fade in and out on expand and collapse while the rest of the grid glides into place.
- 58a1a20: Opening a Caelestis invite link on Wplace connects to the server automatically.
- d6ba373: Draw region claims and painters' viewports more transparently, so the canvas underneath stays readable.
- b6c0590: Keep retrying template markers on tiles that failed to load, even while the map stays still.
- 5c6592c: Switching between the menu's pages slides them across each other.
- 8eaf697: Point update checks and repository links at the new `mia-cx/Caelestis` home.
- f345268: Keep the canvas visible on phones by closing the sidebar when drawing starts and grouping claim and capture controls in a touch-friendly bottom toolbar.
- 8566813: Keep claim and capture tool menus scrollable on short phone screens so alternative drawing tools remain reachable.
- 92fc72d: Re-download only the Wplace tiles that changed, instead of every visible tile every few seconds.
  
  - Placing or erasing a draft pixel reloads only the tiles whose drafts changed.
- 6c14757: Prevent hidden notification announcements from adding a page scrollbar.
- 2e87405: The template menu and its action buttons animate in and out.
- e4d5679: The menu panel slides in and out as a drawer, and map controls beside it glide with it.
- e85abf9: Caelestis matches Wplace's pixel UI and switches back to its classic look when Wplace's standard UI is on, without a reload.
- b8325d2: The popped-out menu grows out of the sidebar and shrinks back into it when docked.
- 1a80760: Remove your drafts from other painters' screens when you submit or close Paint, even while your map stays still.
- 0ec39bd: Claim temporary painting areas by holding Ctrl and dragging on the map.
  
  - Ctrl+click a quick claim to remove it.
  - Closing the paint drawer or the tab clears your quick claims for everyone.
- 7579932: Keep the sidebar and button rail aligned with Wplace's right-hand controls when the page has a scrollbar.
- 9e91a7e: Update server and interface dependencies, including dialog focus and text selection fixes.
- 806b477: Settings shows the installed userscript version and each server's backend version, and warns when a server is older than this userscript expects.
- e1e5d7d: Skip re-reading a Wplace tile's pixels when a refresh returns the same image.
- df29d30: Menus, dialogs, panels and toasts now open and close with short transitions.
- 7b68dbe: Pixels, Markers and Colours in the template menu grow and shrink when expanded or collapsed.
- ec39a6a: Keep each imported template's original image and processing settings beside its artwork.
  
  - Exported `.wplace` files carry both, and importing one restores the exact artwork without reprocessing it.
  - Uploads, copies, and moves between Local and servers keep them.
  - Saved artwork that is damaged is rebuilt from its original image instead of being deleted.
- 3f4c9d0: Reject truncated PNG chunks before template import.
- 1f9c159: Keep the map still while drawing claims or captures with a finger, while allowing the Hand tool to pan.
- 55cb259: Tree folders grow and shrink rows when expanded or collapsed.
- b95c90c: Take canvas art as correct in just part of a template with Update an area, beside Use canvas artwork.
- e27bb68: The template menu's Use defaults switches match the other toggles, so on and off are easy to tell apart in the pixel theme.
- fda3b68: Declare the MCX License, copyright, and browser compatibility in the userscript metadata.
- a3705a8: Stop Wplace's map from redrawing every frame while it sits still, cutting idle CPU and GPU use.
  
  - Pause Wplace's event-marker animations while the marker is hidden.
  - Switch any Wplace patch off from the console with `__caelestis.wplacePatches.disable(name)`.
- 6ea4a2f: Switch each Wplace performance fix off or on from a new Wplace performance section in Settings.

## 0.15.0

### Minor Changes

- a133166: An admin edits server details beside the rename action: description, Discord invite, home page copy, logo text, and logo and preview image uploads.

### Patch Changes

- 0b420aa: Bound claim grouping work so sparse overlapping claims cannot freeze the map.
- 1dbd5e7: Clear your claims from the Painters drawer with any write-capable token, without finding the original token.
- 870b948: Show touching claims from the same painter with one outline and hover tag immediately, without saving them again.
- 56b23c0: Let canvas artwork updates wait for tile loading and retry missed captures after refresh.
- 00cbc27: Reuse unchanged claim geometry when receiving presence snapshots.
- 186c5b2: Build claim hover components only when the pointer reaches a claimed pixel.
- 2d1e70d: Reuse the map controls' canvas bounds when placing claim hover labels.
- ca6e0bc: Refresh map controls once per frame when presence updates arrive together.
- 0308c36: Share template appearance preparation across the map's rendering layers each frame.
- 87c5c8c: Prepare presence masks only when their pixels can appear on screen.
- bbbf3d7: Prevent stale browsers from recreating deleted claims while preserving server reconnection.
- e0e5b29: Hide cached claims from the Painters drawer when no server reports them.

## 0.14.3

### Patch Changes

- 371b8a9: A hovered viewport's flat fill now fades along with its pattern, so a painting viewport steps aside instead of keeping its tint over the pixels.

## 0.14.2

### Patch Changes

- 0db481c: Every painter's viewport fades its fill and pattern while the pointer is inside it, the way your own claim does, so the pixels underneath show in their true colours while the outline stays.

## 0.14.1

### Patch Changes

- 08fa508: A claim's hover tag stays just above its own claim, reading over any other painter's claim there, instead of climbing above that claim and detaching from the one it names.
- 202c618: Merge your region claims when their pixels touch, including existing claims when saved again.

## 0.14.0

### Minor Changes

- 5aa1906: The Painters drawer lists region claims, yours first and then everyone else's, each with a Fly to that frames the claim on the map.

## 0.13.1

### Patch Changes

- 8c7dcd7: Stop occasionally preventing Wplace's map from loading by waiting for the map before reading Wplace's native template modules.

## 0.13.0

### Minor Changes

- af14077: Show how long until pixel charges are full above Wplace's Paint button.

### Patch Changes

- b516eec: Allow `.wplace` templates to be selected from mobile file pickers.
- b57abb5: Save independent regions as separate claims without counting the empty space between them against claim limits.
- c8976bf: Move rail buttons that do not fit above wplace's bottom controls behind a More button.
- 4353638: Keep template context menus inside the viewport: long menus open upward or scroll, and submenus follow their trigger.
- e61ddfe: Remove the 500-claim cap per season and surface: every region claim is stored, listed, sent to clients, and kept by the userscript.

## 0.12.3

### Patch Changes

- 31515ba: Explain invalid claim documents in the editor before saving.
- 7a94010: Explain empty or oversized claims before checking connected servers.

## 0.12.2

### Patch Changes

- 04134d3: Prevent text selection from interfering with template context menus on iOS.

## 0.12.1

### Patch Changes

- 2a24e1e: Expire region claims after 30 days without an authenticated owner connection and prevent expired local claims from replaying.
- 4176d0d: Keep region claims synchronized across overlapping servers, replay eligible claims on connection, and clean up copies on disconnection.
- 2e51d02: Share viewports and drafts with every connected server and show each nearby painter session once.
- c842558: Preserve claim expiry during edits and keep deletion retries for surviving server copies.

## 0.12.0

### Minor Changes

- ae7e021: Rebind any keyboard shortcut from Settings › Keyboard shortcuts.
  
  - Bindings persist across reloads, and Reset restores the defaults.
  - The shortcut reference, tooltips, and palette hints show the keys in force.
  - A key already used by another action moves to the one you chose, and the panel says which action lost it.
- 74cb7e7: The Painters drawer lists the painters near your viewport instead of region claims, each with a Fly to button that takes the map to them.
  
  - Painters come first, then browsers, and someone who has not shared a viewport has no Fly to.
  - Fly to reads presence again on click, so someone who just left gets a message instead of a stale flight.
  - The header still counts everyone online on the server, while the list is who the server sends for where you are looking.
  - The drawer's Edit button is gone with the claim list, so press M and use the select tool to edit your regions.

### Patch Changes

- 1d7913e: Reuse unchanged claim label layout and text measurements while hovering over other painters and claims.
- 8904332: The template context menu and claim popover say "Favourite" and "Unfavourite", and the Favourites drawer's empty state points at that right-click action.
- afb2aa4: The Favourites drawer calls its items favourites: the toggle reads "Show everyone's favourites" and the empty state points at the template icon's Claim action.
- 1a5accb: Presence patterns are coarser so they read over template artwork: stripes are a 6px line every 24px and the browsing grid is a 4px dot every 14px.
- d320a09: Include live collaboration timings, workload sizes, message bytes, and mask memory in exported profiles.

## 0.11.0

### Minor Changes

- 5e0089d: Edit any claim shape as a vector in claim mode, with anchors, bezier handles, rotation, and scaling.
  
  - The pen shows anchors, handles, and a rubber band as you draw, and on a selected path continues from an end, adds an anchor on a segment, or deletes one.
  - Add-anchor, delete-anchor, and anchor-point tools sit beside the pen with Illustrator's keys.
  - Direct selection edits the anchors of every shape; a rectangle, ellipse, polygon, or star becomes a path when you drag one.
  - The selection tool scales from bounding-box corners and rotates from a grip above the shape or from just outside a corner, Shift snapping to 15°.
- 5e0089d: Claim a region in claim mode, an Illustrator-style vector editor over the map with a grouped tool drawer.
  
  - Tools and keys follow Illustrator: V selection, A direct selection, Q lasso, P pen, N pencil, B paintbrush, E eraser, M rectangle, L ellipse, H hand, Space to pan.
  - Hold or right-click a drawer button for the tools behind it; the wheel pans, Shift+wheel pans sideways, Alt or Ctrl+wheel zooms.
  - Select several shapes with Shift-click, a marquee, or the lasso, and move or delete them together.
  - Every shape rasterises to whole pixels with no anti-aliasing and needs no template underneath.
  - Enter from the rail's shapes button or M; the top bar shows the tool's options, then Cancel and Save claims.
- 5e0089d: Draw actual pixels with the pencil in claim mode, and rub them out or cut vector shapes apart with the eraser.
  
  - Consecutive pencil strokes join the selected drawing.
  - The eraser removes pixels from drawings and cuts vector shapes it crosses into separately editable pieces.
- 5e0089d: Claim mode edits all your regions on a server as one set, with Save writing the changes and Cancel discarding them.
  
  - Removing a region is a matter of selecting it and pressing Delete.
  - Editing a claim from the Painters drawer opens claim mode on the server that holds it.
- 5e0089d: Show other online painters over the artwork in the colour Wplace gives them: viewports, drafted pixels, and region claims.
  
  - A browsing painter is a dashed, dotted viewport; a painting one is solid and striped with their drafted pixels inside; a claim is solid and striped.
  - Viewports are sent only while you pan or zoom, at most every 300 ms, and glide to each new position instead of jumping.
  - Name tags appear only under the pointer, above what they name, one per separate piece of a claim, merging when they would collide.
  - A painters button on the rail, or Q, hides other painters and claims; settings can hide only viewports or only claims.
  - Your own claim's fill fades out while the pointer is inside it, so you can paint there in true colours.
- 5e0089d: Open one presence socket per tab, on the connected server with the fewest painters online.
  
  - Busy servers carry fewer collaboration sockets, and painters who share several servers are not shown twice.
  - Claims saved on the other servers still show, fetched over HTTP.
  - A setting shares where you are, or keeps it to yourself.

### Patch Changes

- 5e0089d: Rename the "In progress" drawer to "Favourites" and move the Wplace theme toggle from L to N.
  
  - A separate "Painters" drawer shows who is online and the region claims.
  - The theme key works again: it calls Wplace's own theme setter, with fallbacks that drive the settings control unseen or set the theme directly.
- 116a65d: Report large paint batches completely without losing activity or double-counting retries.

## 0.10.0

### Minor Changes

- 7c75cc2: Show placed Wplace alliance templates with a Copy to Local action while keeping extra Caelestis templates outside native alliance limits.
- 7c75cc2: Sync personal world templates with Wplace while preserving Caelestis folders, appearance, and artwork history.

### Patch Changes

- f12e475: Number new Local folders against their siblings only, so a "New folder" elsewhere in the tree no longer forces "New folder 2".
- 59e67a5: Mirror personal world-template tags with Wplace while keeping tags beyond its limits in Caelestis.
- 16ef2af: Use the same deletion confirmation dialog from template rails and context menus.

## 0.9.0

### Minor Changes

- dcce202: Group template tree context menu actions with separators, fold Finished and Frozen into a "Mark as…" submenu, and keep every row on one line.
- 0e5d506: Backfill sparse template timelapse and progress history from Eralyon archives through a userscript admin form.
- 833d8c7: Open tree menus by touch hold, simplify touch rows, move Go to into hover actions and template menus, and use a sliders icon for Appearance.

### Patch Changes

- 68baef8: Keep a held touch from activating its tree row after another pointer or keyboard action.
- c143f42: Keep touch holds from toggling folders or reopening their menus when trailing browser events arrive.
- c143f42: Close hover-opened tree submenus with Escape or ArrowLeft and return focus to their trigger.

## 0.8.1

### Patch Changes

- 862f904: Keep middle-mouse colour picking and Space painting aligned at pixel boundaries, including when retracing a stroke.

## 0.8.0

### Minor Changes

- 2368304: Open the Caelestis menu in a modal from its header, with grid browsing available only in the popout.
- f7659b4: Add notification settings for template regressions, sustained griefing, userscript updates, and action feedback.
- 31ee638: Update a template to match committed Wplace artwork from either template menu while preserving its previous image version.
- 5ebc1b6: Add a locally saved preview grid with folder grouping, artwork, progress, and template actions alongside the default tree view.
- d8e11e5: Add completion and timelapse freeze controls to the template-local menu.
- f82d861: Show grid progress in a separate pane with readable totals and a scrollable colour breakdown instead of expanding cards.
- 51ad3ba: Create, manage, and search tags on local and server folders.
- 1e0b8cb: Create, manage, and search reusable tags for local and server templates.
- 526dda5: Plan and claim shared work under folders and templates, with painter assignments, tags, blockers, live updates, and activity history.
- 54ddfad: Hold the middle mouse button and drag across an overlay to pick its source colours continuously.
- e3a3605: Sort the grid's per-colour progress by palette, name, completion, remaining pixels, mismatches, unpainted pixels, or total pixels.
- b38c8fc: Filter templates by My claims, Claimed, or Unclaimed.
- b38c8fc: Filter templates and folders by multiple tags using a searchable chip input.
- 6d71303: Filter templates by source, visibility, lifecycle, and alarms alongside search, with saved selections and one-action clearing.

### Patch Changes

- b489c21: Show server artwork actions only with a usable admin or bootstrap token, while keeping local artwork updates available without one.
- ef7f64c: Let admins show other painters' active claims in the In progress drawer.
- d774c25: Keep progress bars aligned by reserving a fixed width for percentage labels.
- 6e87dc9: Show the updating state immediately in the open template controls.
- 6e0e9d7: Refresh server artwork after uncertain uploads using a request started after the upload finishes.
- fd4d7dc: Report capture reasons, readback bytes, retries, occupancy scans, notification batches, and GPU upload activity within each performance profile.
- b9c3f31: Keep Appearance controls in a bounded form column with aligned slider tracks.
- 18ab3c0: Limit local artwork history to 256 versions or 64 MiB, preserving existing versions when storage is full.
- 37d4a01: Count observed canvas pixels within canvas bounds, including clears with negative dimensions.
- 54068c3: Keep held-Space colour picking aligned with the current paint pixel without recolouring the previous pixel.
- da007aa: Explain that merging canvas artwork accepts current mismatches as canonical and that previous versions cannot currently be restored.
- cfa3728: Tighten claim popover spacing and keep action labels on one line without moving controls between claim states.
- a843895: Recover failed claim and account loads with Retry, and hide Claim on read-only connections.
- eb2fe3d: Make claims easier to scan with a titled popover, full-width actions, smaller menu shadows, and an inline retry notice.
- 8fdd15e: Capture committed artwork for hidden templates and include accepted paint while Wplace tiles catch up.
- 871a971: Shorten the artwork update action to “Use canvas artwork” in both template menus.
- f35c951: Give preview cards compact corners and a contained current-template highlight.
- 343f50a: Match filter, tag, and claim dropdowns to the shared compact menu style.
- a2dedc3: Keep the colour-order dropdown corners compact under rounded Wplace themes.
- b596618: Restore template icons with compact claim indicators, show claim controls without shifting rows, and reduce progress indentation.
- 8c264c9: Confirm canvas artwork updates before saving, explaining that previous versions cannot currently be restored.
- 328e170: Render slider fills from their value across the full track width, including signed ranges.
- 26b9f1e: Keep custom menus styled in browsers without customizable select support.
- 87568c3: Match tag and filter checkboxes to Wplace's DaisyUI shape, colors, and checked states.
- e1f3c79: Omit stale scenario labels and browser zoom from disabled performance reports.
- 05bbb71: Keep excluded alarms unacknowledged and require confirmed telemetry before matching templates with no active alarm.
- 9ffe647: Restyle template filters with single-column checkbox rows, category headings, an active-count badge, and corners matching the sort menu.
- c11318a: Offer server filters when the current canvas has template data, including cached templates offline.
- b3a721d: Close the filter menu when its button is clicked again.
- ee87212: Keep claim filters unknown during a refresh and after a failed refresh until current claims load successfully.
- 15807ca: Keep template lifecycle indicators inline with the local menu title so state changes do not shift its content.
- 8abda47: Draw every icon from Material Symbols through Iconify's per-icon modules, the family wplace itself renders, instead of hand-copied path data in the userscript and Lucide in the frontend.
- 376beff: Announce each grid progress button's template or folder name and whether its details are open.
- ef7f64c: Keep the In progress drawer visible and show only your active template claims.
- 1125caa: Announce preview card action menus and their open state to screen readers.
- b583205: Default to userscript update notices only while preserving saved notification choices.
- e08ef19: Update the paint cursor under a stationary mouse after flying to an unpainted pixel.
- 328e170: Hide slider reset buttons at their default value without shifting the track.
- 9d87af0: Claim templates from their context menu and browse active work below the template list.
- c85faf5: Keep template alarm notifications inside Wplace and remove desktop alerts.
- a4ba064: Keep colour-order options readable in narrow settings panels with a DaisyUI-style dropdown.
- d2d7301: Make toasts readable and reachable wherever the panel is.

  - Toasts follow the Wplace theme instead of turning dark in OS dark mode, carry an icon for their kind, and keep the surface text colour so the message stays legible.
  - Toasts stand beside the open panel rather than covering its In progress footer, and move into the popped-out menu so they are visible and dismissible there.
  - Several toasts pile up behind the newest one; "+N more" opens the pile into a list, dismiss removes only the top card, and the next one takes its place.
  - Errors are announced as alerts and stay until dismissed, and import failures name the file instead of a raw error.
- 263c5c1: Include build, environment, camera, paint state, and action markers in performance reports, with explicit browser-zoom and long-task support metadata.
- 82d93af: Keep view-save errors and image upload instructions visible when action feedback is disabled.
- fd1ec84: Expand the menu popout to 96% of the viewport width and height.
- 6578c35: Use the context menu's corner radius throughout Caelestis while preserving circular buttons.
- a2dedc3: Give dropdowns, sort menus, and context menus one consistent compact style.
- 2c54c30: Let multiple painters claim a template independently, with admin assignment and personal release.
- 9b26cf5: Separate the search and sort toolbar from scrolling templates with a consistent gap.
- 7cc174d: Keep button borders and menu dimensions stable on hover, with a clear keyboard focus outline.
- 7996ad5: Show claim counts over template icons without shifting rows and dismiss claim popovers when the template list scrolls.
- 1aea07e: Keep the empty claim row and claim actions the same size when claiming or releasing a template.
- 176407e: Keep folder moves, artwork replacement, and server copies inside the menu popout.
- 1da37cf: Keep the menu header height steady when switching between templates, Appearance, and Settings.
- ef7f64c: Remove the redundant Work items action from template menus now that claims have a drawer.
- f0e7610: Keep template claims separate from linked tasks and their single-owner controls.
- a312b4e: Move template lifecycle controls into the action rail, with blue highlights for completed templates and frozen timelapses.
- a843895: Show claimed server and local templates together in the In progress drawer with navigation, expandable progress, and participant markers.
- 95eca01: Show template lifecycle controls only while a usable token has confirmed admin or bootstrap access.
- fa7b5e7: Rebuild and reload development userscripts after UI or shared-source edits, keeping Chromium tabs in the background.
- 527f3bd: Keep work in a collapsible bottom drawer with a persistent count and toggle.
- 9d87af0: Keep long work-item rows readable in the scrolling mobile list.

## 0.7.2

### Patch Changes

- 0efce29: Sort templates by recent updates, name, progress, size, or mismatches from one compact menu.

- d6d84e6: Keep resolved mismatch markers hidden after accepted paint until newer tile data arrives.
- d6d84e6: Reconcile accepted paint with fresh server masks without extra tile reads or stale submission replays.
- f4cd562: Align the sort menu's outer corners with its inset options.
- cfbecfd: Show observed regression alarms on templates and their parent folders instead of treating every mismatch as grief.
- 33f7d3e: Keep delayed live reports from overriding newer authoritative regression checks.
- b141bfd: Replace finished and frozen badges with compact labels and give grief alarms a distinct warning treatment.
- bf08766: Compact large counts in palette badges and progress displays while keeping exact values available in tooltips and accessible labels.
- d80f148: Reduce template context menu corners to match their inset actions.
- 50c0c32: Preserve live regression warnings when a scan still holds older pixel counts.
- 2d76670: Sort alliance templates by current artboard mismatches and keep folders with missing measurements last.
- 43f3ebd: Let admins dismiss a grief alert for everyone while allowing later pixel losses to raise a new alert.
- 967509e: Show draft mismatch markers from the first rendered frame after opening Paint.
- 38bca16: Count finished templates as 100% complete in progress sorting, including their contribution to folders.
- b3f0938: Prevent partial background scans from restoring stale mismatch markers after cancelling Space-painted strokes.
- f97b554: Highlight griefed template rows with a red border and background.
- df8866c: Raise regression alerts as soon as reported tiles lose correct pixels, without waiting for a scheduled scan.
- b8c38b0: Keep template rows on one line and show grief alarms as a warning emoji with details on hover.
- e9ea8d7: Keep unrelated tiles cached when finishing, reopening, freezing, or thawing a template.
- 987ff11: Keep draft palette updates fast by aggregating colours once and reusing counts when picking a different colour.
- 4a8bf1c: Move ongoing telemetry reports and live state delivery to authenticated WebSockets.
- 2d76670: Remember Local folder creation times so empty folders sort correctly under Recent.
- fdd0809: Distinguish orange regression warnings from red grief warnings on templates and their parent folders.
- 7f5252d: Prevent overlapping tile reports and stale scans from reviving cleared regression alerts.
- 97b1655: Reverse sorting by selecting the active option again, with an arrow showing its direction.
- 2bbeb0a: Keep mismatch markers visible while their server mask reloads.
- deb1a62: Clear cancelled draft markers when Wplace removes or replaces a draft canvas, including rapid Paint reopen cycles.
- 477175b: Close the sort menu when its trigger is clicked again.
- 5b56886: Keep mismatch markers visible while background scans refresh cancelled drafts.
- adb96ae: Keep Local first and server order manual while sorting folders and templates together within each parent.
- 463d1bc: Show one emoji over the template icon: a checkmark when finished, or an ice cube when only the timelapse is frozen.
- 32fbce3: Limit compact counts to three significant digits so large palette badges fit narrow displays.
- a765381: Restore committed mismatch markers and progress when cancelling a draft during native canvas clears.
- 5bc93a3: Restore paint commit, cancel, undo, and redo shortcuts across Wplace drawer layout changes.
- ebb0c92: Show ancestor warnings for unpublished templates visible to admins.

## 0.7.1

### Patch Changes

- 04a41af: Reduce GPU profiler polling and report draft capture time and chronological sample percentiles accurately.
- 9ac4318: Batch native draft notifications after crosshair updates so undo does not briefly create transparent drafts.
- c91393c: Avoid rereading unchanged draft canvases every frame while preserving copied pixels and readback recovery.
- fcf3ffd: Keep completed GPU timings in execution order so recent profiler percentiles discard the oldest samples correctly.
- f1769bc: Reuse settled template scenes and skip empty outline passes without changing custom styles or fades.
- 552dbbb: Reconcile transparent drafts after dense-cache eviction without rebuilding cold pixel arrays.
- 593c547: Keep transparent drafts stable and preserve active draft pixels when their dense cache entries are evicted.
- 265e2c1: Restore the pre-refactor button styling for importing templates and adding servers.

## 0.7.0

### Minor Changes

- 3fde6cf: Notify users when a newer stable userscript is available.
- 8f88ca4: Highlight the focused template in the main-menu tree.

### Patch Changes

- 769ac2b: Align expanded folder and template progress details in the template tree.
- 2bdedf3: Keep older self-hosted servers connected while the versioned API rolls out.
- faa8b8e: Keep an unavailable theme shortcut scoped to the active alliance editor.
- 89ec226: Keep folder visibility controls from expanding or collapsing tree rows.
- de7f042: Reconcile live progress and mismatch markers after sleep or offline gaps.
- c4c1bc9: Keep the L theme shortcut available while an alliance editor is loading.
- ee96c4f: Route backend requests through the versioned `/v1` API.

## 0.6.0

### Minor Changes

- 7517b8f: Support shared overlays on alliance headquarters, picture, and banner canvases.

### Patch Changes

- d23121c: Route keyboard shortcuts to the active alliance canvas.
- c96f8fd: Show server template move and delete actions on alliance canvases.
- 214b572: Keep tree connectors aligned with row headings when progress details expand.
- 0e0fd04: Move repeatedly refused live connections onto the hourly recovery cadence.
- a6426a1: Keep the theme shortcut from reaching the world behind an alliance canvas.
- a7447f4: Bound draft correction source revisions to cached tiles instead of individual pixels.
- fccc284: Bound failed tile-report retries without suppressing their first delivery attempt.
- d9e10ee: Bound tile-offer and upload response bodies before parsing them.
- 436c1be: Show and notify server-owned regression and sustained-griefing alarms.
- ef66732: Add template creation and folder workflows to alliance canvas drawers.
- 9f4b881: Patch transparent alliance draft presence from the changed native pixel.
- ef66732: Keep the alliance canvas rail outside Wplace's artboard pointer capture.
- a9d45a8: Report anonymous client version and sync reasons for capacity diagnostics.
- cb08904: Track authoritative status revisions when coordinating server progress reads.
- 0f3a4a5: Pick overlay colours before Wplace falls back to its composited canvas.
- fa40757: Keep native paint shortcuts inside an alliance editor when its controls disappear.
- 4776db7: Keep template controls inside the visible alliance canvas while panning and zooming.
- ef66732: Scope server folders to their alliance drawing surface.
- 63ecea0: Keep alliance overlay controls and the fullscreen action bar clear of each other.
- b9743ac: Render alliance overlays with world-quality zoom, pixel styles, and contrast outlines.
- 0f65332: Limit source-picker click suppression to the intercepted pointer gesture.
- 80996f4: Fix alliance overlay controls with canvas-scoped drawers and appearance settings.
- eb022c1: Ignore off-template HQ tiles when calculating alliance overlay progress.
- 1029c60: Hide alliance template controls while the artboard has zero size.
- a4afcf2: Update paint palette counters as draft pixels are placed, changed, undone, or cleared.
- 70db7e1: Close active template controls when an alliance canvas becomes too small to contain them.
- c36c271: Fade alliance mismatch and colour markers when their state changes.
- 09a6753: Fade overlays, outlines, and markers while holding and releasing the peek shortcut.
- 05e31c2: Keep late tile-offer failures out of retired report connections.
- 3a91a3f: Keep accepted palette corrections tied to their submitted template lifetime.
- dc90fe6: Keep retained tile offers inside their originating server connection lifetime.
- 29b654b: Fence retained headquarters snapshots against first native tile writes.
- f815200: Finish alliance template navigation and keep world-coordinate import formats out of alliance canvases.
- 2830b65: Classify healthy live safety reads as recovery traffic in capacity metrics.
- b9743ac: Use template menus and placement controls on alliance canvases.
- 286e9e9: Keep alliance template controls moving smoothly beside their templates near fullscreen chrome.
- 24cc9fd: Retire alliance overlays when their server connection is replaced.
- 36e343d: Offer every observed tile through the live server cache with HTTP recovery.
- 9cf6f53: Hide marker settings on alliance canvases until paint accounting is available.
- 9cf6f53: Hide alliance template rails when the visible canvas is too small to contain them.
- 3077a8d: Keep focus and online recovery inside the live reconnect cooldown.
- c36c271: Keep selected-colour filtering isolated to its alliance canvas.
- 16249f5: Keep shortcuts isolated while an alliance asset canvas is waiting for metadata.
- 9dc4958: Keep alliance progress current when other canvases draw in the same frame.
- c36c271: Render alliance markers above Wplace draft art and below native feedback.
- 954f96a: Refresh every active template surface from one live manifest revision.
- d7d91c6: Deliver alarm changes over live sync with hourly recovery reads.
- 42d07eb: Sync alliance headquarters, pictures, and banners through the shared live connection.
- 3d46fac: Use hibernating live server sync for status and manifest updates with adaptive polling fallback.
- c95d0d7: Reconcile manifest changes once from revisioned live server events.
- 954f96a: Reconcile status and alarms against the manifest snapshot that admitted them.
- b7d5f77: Patch alliance marker accounting from native canvas writes instead of rescanning whole templates.
- 6752eac: Keep alliance template pixels attached when moving templates between Local and servers.
- 116361f: Preserve the live reconnect cooldown across offline and online transitions.
- 72d82c2: Preserve the exact paint-report body across deferred retries.
- 05e31c2: Preserve tile-offer retry pacing while new observations arrive.
- f38f558: Keep tree progress controls focused, aligned, and accurate while details change.
- f52f886: Apply hold-to-peek to alliance canvas overlays.
- 50a31b2: Suppress recently acknowledged duplicate tile offers while preserving bounded recovery retries.
- 9af2821: Keep healthy live server sync quiet across focus, socket startup, and unchanged reports.
- a3b56a5: Coalesce server reads and adapt background sync to page activity and server changes.
- 2689884: Treat transparent alliance paint drafts as active pixels in progress, markers, and navigation.
- 376fbc5: Recover status after an accepted tile upload omits its committed progress update.
- 6f00399: Refresh alliance progress and marker batches when transparent drafts or marker settings change.
- ac17e83: Keep retained alliance headquarters pixels synchronized with remote and in-flight canvas changes.
- d66a4e2: Release queued tile offers when no reporter identity is available.
- 6d68795: Retry paint reports independently when tile sharing is disabled.
- c36c271: Use alliance canvas pixels for template progress, navigation, and tree actions.
- 8c90d62: Report every distinct Wplace tile fetch while deduplicating only retries of the same observation.
- fea4462: Apply authoritative tile progress responses without a redundant status refresh.
- eb9f97b: Match alliance HQ, picture, and banner overlays to the world renderer, controls, colour picking, markers, and shortcuts.
- affe86a: Restore tree row action swapping and detailed template colour progress.
- 6682080: Reuse alliance marker batches and patch native canvas accounting from bounded writes.
- 0f58143: Keep complete bounded alliance canvases available for progress, markers, picking, and navigation.
- a736a50: Retain failed tile reports until recovery confirms their disposition.
- 3e03b42: Retire accepted palette corrections when their captured tile leaves the bounded pixel cache.
- 4e56a42: Retire accepted palette correction state when its captured tile refreshes.
- 0eae90d: Retry tile reports after a transient account refresh failure.
- 954f96a: Retry rejected tile offers when manifest coverage changes.
- bd178d0: Retry queued tile reports after transient Wplace account lookup failures.
- 42b73be: Retry recent tile reports after active-batch memory trimming.
- c36c271: Keep alliance appearance controls and defaults scoped to the active canvas.
- 35b5655: Keep alliance canvas shortcuts from changing the world behind the editor.
- 5e4c8c3: Keep alliance server menus and drag actions scoped to the active canvas.
- c6d4b30: Scope anonymous live-client identities per server and omit them from authenticated connections.
- ba0fc42: Render alliance templates through the same chunked, progressive GPU pipeline as world templates.
- ea0ce09: Drive world and alliance overlay appearance, colour, outline, and marker transitions from one render scene.
- 0e0fd04: Share one anonymous live-socket identity across tabs without retaining the network address.
- bbf1b06: Show alliance colour remaining counts while native art is still loading.
- a3b2e49: Keep alliance folder visibility scoped to its drawing surface.
- 6f00399: Stop failed overlay texture allocations from retrying on every animation frame.
- d61ee1f: Fix pointer activation and fullscreen placement for alliance canvas controls.
- a50a435: Tighten the vertical spacing beneath alliance fullscreen actions.
- d75324e: Make alliance markers, progress, navigation, and picking read the same native art and draft sources.

## 0.5.5

### Patch Changes

- 2ad9543: Pause global keyboard shortcuts while typing in fields inside shared UI components.

## 0.5.4

### Patch Changes

- 3c4a43d: Show selected-colour markers only on unpainted pixels of the exact template colour.
- db71801: Cross-fade selected-colour markers when the active Wplace paint colour changes.

## 0.5.3

### Patch Changes

- c041f28: Prevent Helium canvas privacy noise from creating false draft mismatch markers.

## 0.5.2

### Patch Changes

- 51314db: Clear mismatch markers correctly after large batches of drafted pixels.
- 7fc6ad3: Align contrast outlines with the template pixel row they surround.
- b3c7cd9: Add B and Escape paint-draft controls plus an L shortcut for Wplace's native light and dark themes.

## 0.5.1

### Patch Changes

- 4fedf45: Match Caelestis rail controls to Wplace's light and dark button surfaces, borders, shadows, and interaction states.

## 0.5.0

### Minor Changes

- 5190ce9: Route marker and progress consumers through one canonical pixel-accounting module from cold load
  through draft painting, restore B for Wplace's current Paint control, and add a dead-key-safe Shift+/
  shortcut reference. Keep contrast outlines on the overlay's exact final colour-visibility palette,
  including selected-only mode, and keep those outlines visible while the map pans and zooms.
  Align outlines from MapLibre's current-frame raster matrices so the underlay does not trail the art
  without delaying the art, overlay, or markers.
  Scale contrast rings with canvas pixels instead of device pixels, and add R to toggle them for the
  focused template or global defaults.
  Add repeatable Cmd/Ctrl+Z and Cmd/Ctrl+Shift+Z shortcuts for Wplace's native per-pixel draft undo
  and redo history. Default contrast rings to 5% of a canvas pixel and fade their visibility toggle.
  Show the shortcut reference as a categorized list beside an interactive, correctly staggered
  left-hand QWERTY map with grouped key explanations, and let physical Backquote toggle it alongside
  Shift+/. Hide the keyboard visualizer on mobile, and match both its modifier row and draft-history
  chords to macOS or Windows/Linux conventions. Balance the desktop reference as one split surface
  with a denser scan list and a full-height keyboard pane.
  Move the userscript presentation into the shared Svelte UI package while retaining userscript-owned
  state and operations. Preserve Wplace visual parity, responsive colour grids, template-local menus,
  and both logged-in and logged-out control-rail geometry across the custom-element boundary.

## 0.4.2

### Patch Changes

- 6946906: Prevent template loading and low marker budgets from blocking map frames by removing obsolete bitmap mipmaps and tile-count import limits, bounding overlay uploads, moving contrast outlines below Wplace art, and sampling marker visibility on the GPU.

## 0.4.1

### Patch Changes

- 79c097a: Show finished and frozen template state, with lifecycle actions for administrators.

## 0.4.0

### Minor Changes

- 1d59e43: Add native `.wplace` export, resettable appearance sliders, a global mismatch-marker rail toggle,
  configurable global and per-template contrast outlines for unpainted overlay pixels, unpainted-only
  focused-template colour navigation with configurable blank-or-wrong priority, focused-template
  remaining counts in the paint palette, recursive folder publish and unpublish actions, and the
  remaining accessibility fixes from the interface audit.

## 0.3.2

### Patch Changes

- 61cb5fa: Keep the last valid timelapse tile visible while replacements load without leaking later observations into earlier frames, prevent template moves from deleting a newer source revision, and keep drag-panning smooth by avoiding synchronous WebGL state, repeated layout and preference reads, unnecessary server-template pixel capture, redundant marker draws, and a separate compositor surface for every visible template control. Marker retention and rendering now stay identical while panning or zooming, while dense far-zoom overlays use a cheaper distributed sample until movement stops. Recently viewed mismatch answers remain available for pan-back, and server mismatch masks persist across reloads while refreshing in the background instead of making markers wait for the network; paint invalidation is ordered against persisted reads and writes so stale masks cannot return. Profiling reports now include visible template, source-pixel, tile-intersection, overlay-sampling, marker-retention, server-mask memory, and moving-only workload metrics so dense-view bottlenecks can be compared directly.

## 0.3.1

### Patch Changes

- b0984e5: Keep dense mismatch and selected-colour markers useful without overwhelming slower clients.
  
  - Protect isolated markers while sharing a configurable dense-marker target evenly across crowded parts of the visible viewport.
  - Avoid mismatch-list and GPU work for templates whose markers are disabled, using count-only scans where local progress still needs them.
  - Restore template overlays and markers after Wplace replaces its basemap style during light or dark theme changes.
- dca1e86: Minify release installers to cut their download and parse size by more than half while keeping local development builds readable.
- 26f38c5: Keep dense mismatch markers responsive while panning and zooming by reusing density and clipping
  work across incremental camera transforms without bypassing the configured viewport limit.

## 0.3.0

### Minor Changes

- 7b9030a: Rework the userscript rendering and mismatch pipelines so large template collections stay responsive while panning, loading, and painting.

  - Move expensive mismatch expansion off the main thread, bound its queue, discard forgotten work, and keep exact local tile observations authoritative over stale server masks.
  - Bound per-frame overlay work with upload budgets, adaptive minification, stable marker-density levels, packed marker data, and GPU cache eviction.
  - Stop completion events from rebuilding the whole menu unless the active progress sort can actually change row order; batch structural tree refreshes and skip redundant control passes.
  - Reduce retained memory with compact RGB lookup tables, bounded capture caches, adaptive tile retention, and prompt cleanup of obsolete worker and mismatch buffers.
  - Capture only tiles intersecting visible templates or active tools, while ensuring previews become eligible immediately when capture interest expands.
  - Add focused profiling for Caelestis CPU, worker, GPU, frame cadence, long tasks, heap use, and known buffers.

  In a representative profile with roughly 90 visible templates, average measured GPU time fell from 3.25 ms to 2.46 ms, GPU p95 from 6.29 ms to 4.07 ms, marker-render p95 from 3.6 ms to 2.8 ms, and the slow-frame share from 1.40% to 0.91%. Known buffers fell from 149.6 MiB to 114.8 MiB, including a mismatch-cache reduction from 35.2 MiB to 0.48 MiB. Results vary by hardware and workload, but the multi-second marker stalls that prompted this work are no longer present in the reproduced profiles.

## 0.2.8

### Patch Changes

- bc73eb5: Add opt-in performance profiling for Caelestis CPU, GPU, buffers, frame timing, and long tasks.

## 0.2.7

### Patch Changes

- c5756b2: Mark only unpainted or mismatched pixels for the selected colour.

## 0.2.6

### Patch Changes

- 4fb0313: Load mismatch markers from server telemetry while keeping local paint updates immediate.

## 0.2.5

### Patch Changes

- 2c63f93: Keep every visible mismatch and selected-colour marker while culling cached marker data outside the viewport.

## 0.2.4

### Patch Changes

- f9f1b9e: Render all server templates that fit the aggregate pixel budget instead of dropping overlays after legacy template and bitmap caps.

## 0.2.3

### Patch Changes

- ea5bbc3: Import templates directly into servers, add configurable selected-colour markers, keep server progress stable while tiles load, and hide local controls with their parent folders.

## 0.2.2

### Patch Changes

- b1a6639: Resize template menus when appearance groups expand and keep pixel-style sliders live while tweening.

## 0.2.1

### Patch Changes

- a922236: Exclude unpublished templates from folder and server progress totals while keeping their individual progress visible.

## 0.2.0

### Minor Changes

- 9a74581: Release the current Caelestis userscript as version 0.2.0.

## 0.1.1

### Patch Changes

- 7da8563: Default origin-only template servers to the `/backend` base path while preserving explicitly configured base paths.

## 0.1.0

### Minor Changes

- 8ae1ce7: Publish the first versioned Caelestis userscript with automatic updates from GitHub Releases.
