# Review round 2: gpt-6.3-astra

Reviewed `docs/wiki-rewrite` at `0a15a88d`, all 50 in-scope pages. Compose storage combinations and both Helm examples were rendered; no live Wplace session, deploy or restore was run. Paths are relative to `apps/docs/vault/` unless they start with `apps/`, `packages/` or `deploy/`. `U` = `apps/userscript/src`, `UI` = `packages/ui/src`, `B` = `apps/backend/src`, `F` = `apps/frontend`.

## Verdict

**8/10.** Painters get a clear route from install to first pixel. Biggest remaining problems:

1. Importing a backup ZIP into a server can publish artwork immediately, while several pages promise imports stay unpublished.
2. Instructions rely on feedback readers don't get: success messages are off by default (**Action feedback**), the token status line doesn't tell Read from Report, and Cloudflare setup can leave an admin looking for a missing Access tokens section.
3. Recovery: the Kubernetes archive procedure can make its own endpoint unreachable, and PostgreSQL restore and rollback are incomplete.

Fix R-10, R-35, R-39, R-40 and R-43 first.

## User stories short of covered

No in-scope story is missing. Partial:

| Stories | Gap |
| --- | --- |
| NS2 | Activation steps for invited Safari-on-Mac beta testers (R-1). |
| AS4 | Picking a colour without a middle mouse button (R-3). |
| FS7, NS6 | Finding and showing unpositioned PNGs after a ZIP import (R-11). |
| NS8 | Consistent stacking instructions and the server-progress exception (R-8, R-48). |
| NS10, AS10 | What the backup leaves behind (R-16). |
| NS15 | What an unsynced friend edit means on other devices (R-25). |
| FS17, NS19, AS18 | Claim prerequisites, reciprocal visibility, claim failures (R-22–R-24). |
| FS18, NS18 | Reading observations and colour counts correctly (R-19, R-20). |
| AS21 | The server's own tile observations (R-19). |
| AS22 | Which templates the Finish calendar includes (R-21). |
| FS22, AS16 | Copy confirmation, backup publication, a real member check (R-10, R-27, R-28). |
| NS22 | Mixed-publication folders and the import exception (R-29). |
| FS25, NS26, AS26 | Admin dashboard on a split Cloudflare deployment (R-30). |
| NS25 | Which branding field appears in the header (R-37). |
| FS28, AS30 | Protecting the dashboard without blocking the extension (R-34). |
| FS29, NS28, AS32 | Reaching Access tokens after connecting as admin (R-35). |
| FS31 | Publication and branding expectations; already-connected Cloudflare path (R-36, R-37). |
| AS31 | Deployment-specific recovery after revoking the dashboard token (R-38). |
| FS32, NS30, AS35, AS36 | Kubernetes archive access, PostgreSQL restore, maintenance sequencing (R-39–R-45). |
| FS33, AS28 | Diagnoses with the wrong cause or a missing prerequisite (R-4, R-24, R-48). |

## Findings

### Start here

- **R-1 · P1 · Incomplete** — Install, line 18. Safari on Mac says only "private TestFlight beta"; invited testers get no route. Add: install through their invitation, enable Caelestis under Safari → Settings → Extensions, allow `wplace.live`, reload. Evidence: `apps/safari/README.md:11-15`; Troubleshooting already has the activation steps.
- **R-2 · P2 · Reader context** — Install, lines 56-60. Only one installation runs the panel. Say "Open Settings → About in whichever copy is running" and explain the buttons' direction. `U/build-transfer.ts:19-23`.
- **R-3 · P1 · Incomplete** — Your first template, line 36. "middle-click a template square" is impossible on iPhone, which links here. Give the Wplace picker route first (pick a colour, tap a matching pixel, **Paint**), middle-click as the shortcut. `U/wplace-picker.ts:89-106,149-168`.
- **R-4 · P1 · Inaccurate** — Join your group's server, lines 38 and 50; Settings and shortcuts, line 25. Read and Report both show **Your token can read this server.**; invisibility can also come from a hidden tab, presence sharing off, or no live connection. Say the status line confirms admin access but doesn't distinguish Read from Report; check sharing, foreground tab and connection before asking the lead. `UI/settings/SettingsPanel.svelte:156-163`, `U/ui/settings-controller.ts:116-120`, `U/presence-client.ts:203,352-371`.
- **R-5 · P1 · Inaccurate** — Join your group's server, line 48. "If the server shows no templates, your lead hasn't published any yet." The UI distinguishes **Loading folders…**, **Retry**, **No matches.** and **No templates published yet.**; only the last supports that. `U/ui/tree-server-rows.ts:313-346`.
- **R-6 · P1 · Inaccurate** — Join your group's server, line 16; Invite painters, line 18. "Anyone who opens it connects as you." The link grants the token's permissions; paint reports use the recipient's own Wplace account. Use "Anyone with the link can use its permissions. Keep it private." `U/invite.ts:10-15`, `U/paint-reports.ts:134-139,164-169`, `B/routes/telemetry-live.ts:170-177,222-223`.

### Paint

- **R-7 · P2 · Visual** — Prepare an image, lines 19 and 75. Kept studio screenshots show older controls; recapture the crop view with **Content** and the desktop workspace with **Opacity**. `UI/studio/TemplateStudio.svelte:390,484-487`.
- **R-8 · P1 · Inaccurate** — Make the overlay readable, line 68; Organise your library, line 42. "The lower template's pixels under it disappear from the map and from its counts." World-map server templates keep their server counts; qualify as browser-calculated progress, as Follow progress line 50 does. `U/ui/tree-facts.ts:58-73`.
- **R-9 · P2 · Visual** — Make the overlay readable, line 40. Same-size crops of 12 × 8 pixels erase the size difference the comparison shows; use equal screen-sized crops at native scale on the same landmark.

### Your templates

- **R-10 · P0 · Inaccurate** — Bring templates in, line 31; also Share and publish artwork line 23, Set up your server for a group line 24, Glossary line 121. "A template you import into a server stays unpublished." **Import template** takes backup ZIPs through the same importer as **Restore backup**, and templates saved as published are published on the destination immediately. State the exception before the import step; for a private review, restore into **Local** and copy templates individually. Export, back up or move already describes republication correctly. `U/ui/tree-import.ts:201`, `U/application/import-archive.ts:235-246`, `U/application/import-to-server.ts:76-80`.
- **R-11 · P1 · Incomplete** — Bring templates in, lines 38-41; Start here index line 11. An unpositioned PNG in a ZIP starts hidden. Add: find it under **Local**, turn on its eye, **Move**, place, confirm. `U/application/import-archive.ts:122-126,206-215`.
- **R-12 · P1 · Incomplete** — Bring templates in, lines 13 and 49. Touch screens have no hover buttons: press and hold the row, then **Import template** or **Capture from canvas**. `UI/tree/TemplateTree.svelte:651-655`, `U/ui/tree-menu.ts:355-375`.
- **R-13 · P2 · Inaccurate** — Bring templates in, line 43. The import success message is hidden by default (warnings still show); tell readers to check the folder and mention **Action feedback**. `U/settings.ts:528`, `U/ui/notification-host.ts:258-266`, `U/ui/tree-import.ts:176-181`.
- **R-14 · P1 · Incomplete** — Organise your library, lines 27-34. Dragging a whole Local folder onto a server removes it from Local once the transfer succeeds; add a row for folders crossing between Local and servers and between servers. `U/ui/tree-drop.ts:85-103,174-182`, `U/application/transplant.ts:512-567`.
- **R-15 · P2 · Inaccurate** — Organise your library, line 38. Members can't delete shared templates; roots aren't deletable. "Use **Delete** on a template or folder you can edit." `U/ui/tree-menu.ts:297-300,345-346,432-435`, `U/ui/tree-delete.ts:210-214`.
- **R-16 · P1 · Incomplete** — Export, back up or move, lines 11 and 31. The backup doesn't keep tags or explicit custom ordering; name those exclusions. `U/application/environment-backup.ts:73-90`, `U/templates/backup.ts:28-55,85-108`.
- **R-17 · P2 · Inaccurate** — Export, back up or move, line 34. The count message needs **Action feedback**; the download is the confirmation. `U/ui/tree-import.ts:89-96`.

### Paint with a group

- **R-18 · P2 · Structure** — Paint with a group index, line 6. "Each task here needs a connection to your group's server." Friends and Local favourites don't; qualify and give Friends a solo route. `U/features.ts:93-100`, `U/friends.ts:13-22`, `U/ui/work.ts:335-338`.
- **R-19 · P1 · Inaccurate** — Follow progress, line 21; Glossary, line 93. "A change appears there only after someone with Caelestis loads that part of the map." The server also fetches Wplace tiles itself on a schedule. Explain both sources; a missing measurement, a stale observation and an unfinished pixel differ. `B/server/jobs.ts:15-18,38-44`, `B/telemetry/fetcher.ts:238-254,280-304`.
- **R-20 · P1 · Inaccurate** — Follow progress, line 15. **Show colour progress** rows show completed over total (or a percentage when narrow), not pixels still needed; link Find what's left to paint for remaining counts. `UI/progress/ColourProgress.svelte:23-32,47`.
- **R-21 · P2 · Inaccurate** — Follow progress, lines 35 and 44. The Finish calendar reads world-map templates from servers with usable history; a finished template without a recorded finish date can drop out. Add to the reasons list. `U/ui/finish-calendar.ts:53-61`, `U/finish-events.ts:24-38`.
- **R-22 · P1 · Incomplete** — See other painters and claim areas, line 54. A quick claim also needs the Claims feature, an open paint drawer and a live writable connection to a regular server; list these before the gesture. `U/quick-claims.ts:153-162`, `U/presence-client.ts:984-989`.
- **R-23 · P1 · Inaccurate** — Same page, lines 73 and 83. The editor checks a credential exists; writing checks it can write, so a Read connection can open the editor and fail to deliver. Say what to check (Report or Admin, matching season, live connection) and limit routing to eligible servers. `U/claims.ts:54-70`, `U/claim-store.ts:183-185`, `U/claim-routing.ts:440-445,647-653`.
- **R-24 · P1 · Incomplete** — Same page, lines 23-26; Troubleshooting, lines 98-114. The server finds nearby people from the receiving painter's viewport too; both painters need **Share where I am** and Wplace in front, then **Show other painters** on the receiver. `U/presence-client.ts:203,352-366`, `B/presence/coordinator.ts:652-659`.
- **R-25 · P1 · Inaccurate** — Friends, line 53. **Not synced** means the latest version is only on this device; other devices may keep an older version. `U/friends.ts:55-63,365-370`.
- **R-26 · P2 · Inaccurate** — Friends, line 49. The CSV import summary needs **Action feedback**. `U/ui/friends-menu.ts:147-155`.

### Lead a group

- **R-27 · P1 · Inaccurate** — Share and publish artwork, line 14. "Wait for **Copied**" never shows with default settings. Replace steps 5-6: when the copy dialog closes, find the dimmed template under the server. `U/ui/tree-copy.ts:207-209`.
- **R-28 · P1 · Incomplete** — Share and publish artwork, line 25. The private-window dashboard check only proves the Read credential; add the second-browser invite check from Set up your server for a group, line 63, through showing the template, **Fly to** and the paint drawer. `F/src/lib/server/backend.ts:7-12,21-34`.
- **R-29 · P1 · Inaccurate** — Share and publish artwork, line 61. A folder mixing drafts and published templates offers **Publish folder**; **Unpublish folder** only appears when everything is published. The panel's **Delete** accepts published templates; the map overlay's delete needs unpublishing first. `U/ui/tree-menu.ts:243-261,345-346`, `U/ui/tree-delete.ts:188-207`, `U/ui/overlay-actions.ts:623-628`, `B/templates/relational.ts:393-409`.
- **R-30 · P1 · Incomplete** — Moderate painters, line 32; Dashboard, lines 83-93. On Cloudflare the frontend and backend have different addresses; with a personal token the browser calls the backend directly, so admins must enter the backend Worker's address as Server URL, and need a way back to the normal connection. `F/src/lib/api/client.ts:54-57,75-80,94-106`, `F/wrangler.self-hosted.example.toml:8-11`.

### Watch

- **R-31 · P2 · Reader context** — World timelapse, lines 27-37. Add "Click the map before using these shortcuts." `apps/timelapse/src/routes/+page.svelte:338-350`.

### Run a server

- **R-32 · P2 · Incomplete** — Run with Docker, lines 12 and 33-37. Windows readers need a Unix shell and OpenSSL (Git Bash).
- **R-33 · P1 · Incomplete** — Let your group reach it, line 55. nginx must set the forwarded header explicitly; the backend reads the last address in the header. Give an nginx example and how to check the last trusted hop. `B/moderation/sighting.ts:16-23`, `B/server/config.ts:122-124`.
- **R-34 · P1 · Incomplete** — Let your group reach it, line 72. Login on the whole hostname can block extension requests, preflights and WebSockets; protect the dashboard and its `/api` proxy, leave `/backend` to token auth and WebSocket upgrades, verify from a second device. `F/node/server.mjs:33-43,112-114,139-145`, `F/src/lib/deployment.ts:17-19`, `B/app.ts:62`.
- **R-35 · P0 · Incomplete** — Deploy on Cloudflare, lines 112-114. After a successful token update the server's expanded state clears and **Access tokens** only shows while expanded. Add "Go back to Servers and open the server again." Same in the general admin connection steps. `U/ui/settings-controller.ts:119-120,270-275`, `UI/settings/SettingsPanel.svelte:131-139,267`.
- **R-36 · P2 · Structure** — Deploy on Cloudflare, line 134. The next page starts by connecting, which this reader just did; link to the first-template step or say to skip.
- **R-37 · P1 · Inaccurate** — Set up your server for a group, line 45. The dashboard heading is fixed; the header shows the logo image, else logo text, else server name. Explain the priority. `F/src/routes/+layout.svelte:59-67,95-105`, `F/src/routes/+page.svelte:18-22,36-42`, `F/src/lib/server-info.ts:18-19`.
- **R-38 · P1 · Inaccurate** — Set up your server for a group, lines 81-90; Server troubleshooting, line 28. "The backend refuses to start while `CAELESTIS_READ_TOKEN` names a revoked token" is Node only (Docker, Helm). On Cloudflare the read token lives on the frontend Worker; dashboard reads stop but the backend runs. Split recovery by deployment. `B/node/read-token.ts:21-49`, `F/src/lib/server/backend.ts:7-12,21-34`.
- **R-39 · P0 · Incomplete** — Back up, restore and move, lines 113, 131-145, 179-184. "It works the same on every deployment." The chart's frontend readiness fetches the backend manifest, which an active archive operation blocks, so Kubernetes can drop the only Pod from the Service and cut off archive pages, `status` and `finish-export`. Kubernetes operators should port-forward first, e.g. `kubectl -n caelestis port-forward deployment/caelestis-caelestis 13001:3001`, and use `http://127.0.0.1:13001/backend/v1`. `B/app.ts:70-80,94`, `B/routes/archive.ts:17-26`, `F/node/server.mjs:100-109`, `deploy/helm/caelestis/templates/_helpers.tpl:58-65,144-151`, `deploy/helm/caelestis/values.yaml:27`. (Likely related to issue #1336.)
- **R-40 · P0 · Incomplete** — Back up, restore and move, lines 100-109 and 153-175. PostgreSQL backup produces `postgres.dump` and `objects.tar`, but the linked restore expects `images.env` and `data.tar`. Give PostgreSQL its own restore: keep image references at backup time, isolated project with the same Compose files, `docker compose up -d --wait postgres`, `docker compose exec -T postgres pg_restore -U caelestis -d caelestis --exit-on-error < postgres.dump`, extract objects, start apps, verify history. `deploy/compose/postgres.yaml:5-26`, `compose.yaml:22,33-37,51`.
- **R-41 · P1 · Inaccurate** — Back up, restore and move, lines 137 and 194. "The server pauses painting." Wplace keeps accepting paint; Caelestis pauses receiving reports, so paints during a move go unrecorded. Arrange a quiet period. `B/routes/archive.ts:17-26,32-34`, `U/paint-reports.ts:134-144,187`.
- **R-42 · P1 · Incomplete** — Back up, restore and move, lines 134-145. Rerunning the command re-expands `date`, so the resume cursor isn't found. Store the name once (`archive="server-$(date -u +%Y%m%dT%H%M%SZ).ndjson"`), and say how to recover it from the `.cursor` file. `B/archive/cli.ts:111-128,140-148`.
- **R-43 · P0 · Incomplete** — Update safely, lines 24 and 138. Rollback assumes local data; PostgreSQL can use filesystem objects or S3, CNPG can use an external database. Use the backup page's storage decision table; route PostgreSQL+filesystem to dump-and-volume, S3/CNPG to the archive procedure; restore into an isolated empty install first. `deploy/compose/postgres.yaml:5-24`, `deploy/compose/s3.yaml:1-19`, `deploy/compose/cnpg.yaml:1-12`.
- **R-44 · P1 · Structure** — Update safely, lines 72-78. The archive option ("before step 2") comes after the reader has stopped the server; move it ahead of scaling down, and wait for the old Pod to terminate before offline snapshots. `B/routes/archive.ts:45-68`.
- **R-45 · P1 · Incomplete** — Update safely, lines 8 and 99. `finish-export` reopens the server, so writes during migration and validation can be lost on rollback. Give a maintenance procedure or say when new writes are accepted. `B/archive/cli.ts:107-110,147-153`.

### Reference

- **R-46 · P1 · Inaccurate** — Settings and shortcuts, lines 47-49; Glossary, lines 84-86. **Selected colour** filters the overlay to one colour (`S`); **Target markers** highlight unfinished pixels needing the selected colour (`X`). `U/ui/rail.ts:135-142,160-169,519-549`, `packages/shared/src/shortcuts.ts:137,149-152`.
- **R-47 · P2 · Inaccurate** — Settings and shortcuts, line 10. "Each row shows a short summary": Privacy and sharing, Painting, Accessibility (and sometimes Keyboard) have none. `UI/settings/SettingsPanel.svelte:225-236`.
- **R-48 · P1 · Inaccurate** — Troubleshooting, line 32. Overlap direction reversed; the later template in Custom order wins. `U/templates/catalog.ts:236-279,328,437`, `U/templates/nearest.ts:23-26`.

## Visuals

Capture markers to correct:

- **R-49 · P1** — Set up your server for a group, line 18: **Connect** and "Your token can change this server." can't coexist. Capture token entry with **Connect**, then connected with **Update**, admin status and Access tokens. `UI/settings/SettingsPanel.svelte:156-163,264-267`.
- **R-50 · P1** — Troubleshooting, line 70: list and server page are separate views; two crops.
- **R-51 · P1** — Set up your server for a group, line 51: name and logo text don't both show in the header; capture the chosen logo treatment and Discord button.
- R-9, R-47, R-7 above.

Captures to add:

- **R-52 · P1** — Your first template: the Wplace picker on a phone sampling a template square, and the selected swatch.
- **R-53 · P1** — Organise your library, Choose which template is on top: two overlapping templates, their rows in **Custom order**, and the patch after swapping.
- **R-54 · P1** — Share and publish artwork, Move it on the map: the unpublished template's outline, its outer **⋮** and **Move this overlay**.
- **R-55 · P1** — Share and publish artwork, Replace from image: footprint, replacement preview, **Replace template** confirmation.
- **R-56 · P2** — Export, back up or move, Save part of the map as an image: the selected area with **Export to PNG** (the current image shows a different workflow).
