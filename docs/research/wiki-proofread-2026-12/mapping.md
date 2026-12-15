# Usage wiki rewrite: skeleton mapping

The `docs/wiki-rewrite` branch rebuilds `apps/docs/vault/` into the structure in [plan.md](plan.md). Every paragraph of the old vault (at `a60eab73`) now sits, unchanged apart from link targets, on the page for the task it serves. Five writers rewrite those pages in parallel. This file tells each writer which files they own and which material and review findings land on them.

## How to read a page

Each page opens with two HTML comments under its frontmatter. Svartz drops them from the published HTML and Markdown. Delete both once the page is done.

- `<!-- story: … -->`: the user story the page must satisfy.
- `<!-- findings: … -->`: every open P1 and P2 finding the page must address. `F-` ids are from [claude-fable-5-2.md](claude-fable-5-2.md), `N` numbers from [gemini-4-neon.md](gemini-4-neon.md) (heading `#### N.`), and `A` numbers from [gpt-6.3-astra.md](gpt-6.3-astra.md), numbered here in report order because astra cites findings by page and heading only. The [Findings](#findings) table resolves each id.

New pages (Friends, World timelapse, Glossary, Keep Caelestis up to date, and the section indexes for the new sections) start with only those comments. The `Settings-and-shortcuts.md` headings **Privacy and sharing** and **Other painters** keep a placeholder comment: their tables moved to `Control-what-you-share.md`, and writer 5 adds a short reference entry that links there.

Links between pages use the file name without folder or `.md`, as before: `[Invite painters](Invite-painters#create-a-token)`. A moved page lists its old URL under `aliases:`, which makes Svartz write a redirect page; [`apps/docs/src/worker.ts`](../../../apps/docs/src/worker.ts) `MOVED` redirects the old Markdown copy. A page you rename needs both.

## Writer groups

Each writer owns these files and edits no others. Paths are under `apps/docs/vault/`.

| Writer | Files |
| --- | --- |
| 1. Start here + Your templates | `Start here/Install.md`, `Start here/iPhone-and-iPad.md`, `Start here/Your-first-template.md`, `Start here/Join-your-groups-server.md`, `Start here/Keep-Caelestis-up-to-date.md`, `Your templates/Bring-templates-in.md`, `Your templates/Organise-your-library.md`, `Your templates/Export-back-up-or-move.md` |
| 2. Paint | `Paint/Find-whats-left-to-paint.md`, `Paint/Make-the-overlay-readable.md`, `Paint/Prepare-an-image.md`, `Paint/Paint-an-alliance-canvas.md`, `Paint/Arrange-your-controls.md`, `Paint/Charge-and-level-reminders.md` |
| 3. Paint with a group + Lead a group + Watch | `Paint with a group/Follow-progress.md`, `Paint with a group/See-other-painters-and-claim-areas.md`, `Paint with a group/Friends.md`, `Paint with a group/Control-what-you-share.md`, `Lead a group/Share-and-publish-artwork.md`, `Lead a group/Invite-painters.md`, `Lead a group/Manage-a-templates-history.md`, `Lead a group/Moderate-painters.md`, `Watch/Dashboard.md`, `Watch/World-timelapse.md` |
| 4. Run a server | `Run a server/Choose-a-deployment.md`, `Run a server/Run-with-Docker.md`, `Run a server/Deploy-on-Cloudflare.md`, `Run a server/Kubernetes-with-Helm.md`, `Run a server/Set-up-your-server-for-a-group.md`, `Run a server/Let-your-group-reach-it.md`, `Run a server/Update-safely.md`, `Run a server/Back-up-restore-and-move.md`, `Run a server/Server-troubleshooting.md`, and the five files in `Run a server/Docker reference/` |
| 5. Reference and indexes | `Reference/Settings-and-shortcuts.md`, `Reference/Glossary.md`, `Reference/Troubleshooting.md`, `index.md`, every section `index.md` (`Start here`, `Paint`, `Your templates`, `Paint with a group`, `Lead a group`, `Watch`, `Run a server`, `Reference`, `Past events`), and the two archived pages in `Past events/` |

Nobody owns `Development/` or `images/`. Writer 5's findings on the archived `Past events/` pages are optional: those pages stay out of the navigation until the event returns.

## New pages and where their material came from

| New page | Writer | Built from |
| --- | --- | --- |
| `Start here/Install.md` | 1 | Install, unchanged |
| `Start here/iPhone-and-iPad.md` | 1 | iPhone and iPad, without Charges-full notifications and Update the userscript |
| `Start here/Your-first-template.md` | 1 | Getting started, whole page |
| `Start here/Join-your-groups-server.md` | 1 | Connect to a server, whole page |
| `Start here/Keep-Caelestis-up-to-date.md` | 1 | iPhone and iPad › Update the userscript; otherwise new |
| `Your templates/Bring-templates-in.md` | 1 | Templates › opening, Import artwork, Import a ZIP, Capture artwork from the world map, Use Wplace templates and events |
| `Your templates/Organise-your-library.md` | 1 | Templates › Organise your library, and the Fly to, Move, Use canvas artwork and Update an area rows of Move, replace or export artwork |
| `Your templates/Export-back-up-or-move.md` | 1 | Templates › Back up your library, the two export rows, Snapshot from canvas |
| `Paint/Find-whats-left-to-paint.md` | 2 | Overlay and painting › Find remaining work, Keyboard controls |
| `Paint/Make-the-overlay-readable.md` | 2 | Overlay and painting › opening, Set up markers, Change one template, Show only the colours you need, Hide surrounding art, Measure a distance |
| `Paint/Prepare-an-image.md` | 2 | Template studio, without Revise server artwork |
| `Paint/Paint-an-alliance-canvas.md` | 2 | Alliance canvases, whole page |
| `Paint/Arrange-your-controls.md` | 2 | Wplace panel, without Estimate the time to a level |
| `Paint/Charge-and-level-reminders.md` | 2 | Overlay and painting › Set a charges-full reminder; iPhone and iPad › Charges-full notifications; Wplace panel › Estimate the time to a level |
| `Paint with a group/Follow-progress.md` | 3 | Progress and collaboration › opening, Read a template's progress |
| `Paint with a group/See-other-painters-and-claim-areas.md` | 3 | Progress and collaboration › Favourites, Nearby painters, Claim an area for this painting session, Draw a region claim |
| `Paint with a group/Friends.md` | 3 | New |
| `Paint with a group/Control-what-you-share.md` | 3 | Settings and shortcuts › Privacy and sharing, Other painters; the sentence linking both from Progress and collaboration |
| `Lead a group/Share-and-publish-artwork.md` | 3 | Templates › Manage shared artwork and the Copy to a server row; Template studio › Revise server artwork |
| `Lead a group/Invite-painters.md` | 3 | Authentication and tokens › opening, Token scopes, Create a token, Revoke a token, closing paragraph; Deploy on Cloudflare › Connect painters |
| `Lead a group/Manage-a-templates-history.md` | 3 | Progress and collaboration › Set progress dates, Finished, frozen, and warnings, Backfill a template or folder |
| `Lead a group/Moderate-painters.md` | 3 | Progress and collaboration › Ban a painter, Find linked accounts |
| `Watch/Dashboard.md` | 3 | Dashboard, whole page |
| `Watch/World-timelapse.md` | 3 | New |
| `Run a server/Choose-a-deployment.md` | 4 | Self-hosting › opening, Choose a deployment, What you need (Docker paragraph), Backend replicas, the configuration reference link |
| `Run a server/Run-with-Docker.md` | 4 | Run with Docker, without Connect from Wplace |
| `Run a server/Deploy-on-Cloudflare.md` | 4 | Deploy on Cloudflare, without Connect painters |
| `Run a server/Kubernetes-with-Helm.md` | 4 | Kubernetes with Helm, unchanged |
| `Run a server/Set-up-your-server-for-a-group.md` | 4 | Run with Docker › Connect from Wplace; Self-hosting › After installation, Set up the dashboard for your group; Authentication and tokens › Bootstrap administrator token, Dashboard read token, Open access |
| `Run a server/Let-your-group-reach-it.md` | 4 | Self-hosting › What you need (HTTPS paragraphs); Run with Docker › the localhost invite paragraph; Deploy on Cloudflare › the private-dashboard paragraph; Docker Compose stacks › Test a stack over HTTPS |
| `Run a server/Update-safely.md` | 4 | Deployment and upgrades, whole page |
| `Run a server/Back-up-restore-and-move.md` | 4 | Storage and backups, whole page |
| `Run a server/Server-troubleshooting.md` | 4 | Troubleshooting › the Docker part of The dashboard says it cannot reach the server, A container fails to start, An upgrade failed |
| `Run a server/Docker reference/*` | 4 | Unchanged, except Test a stack over HTTPS left Docker Compose stacks |
| `Reference/Settings-and-shortcuts.md` | 5 | Settings and shortcuts, without the Privacy and sharing and Other painters tables |
| `Reference/Glossary.md` | 5 | New |
| `Reference/Troubleshooting.md` | 5 | Troubleshooting, without the server sections |
| `Paint/index.md` | 5 | Use Caelestis index (its router table) |
| Other section indexes | 5 | Unchanged where they existed; new sections start empty |

## Old headings

Every heading of the old vault, outside `Development/`, and the page it landed on: 158 headings. **Old anchor** says where `old-url#anchor` now takes a reader:

- **kept** (61): the page did not move and still holds the heading.
- **page top** (65): the page moved. Its alias redirects by JavaScript and a meta refresh to a fixed URL, which drops the fragment, so the reader lands at the top of the right page.
- **other page** (32): the heading moved off the alias target, so the reader lands at the top of the wrong page and has to follow its links.

Svartz aliases can't carry anchors, so no frontmatter change preserves these. The table is the record of where each one went.

### `Past events/Event-servers.md` → `Past events/Event-servers.md`

| Old heading | New page | Old anchor |
| --- | --- | --- |
| Enable event mode | `Past events/Event-servers` | kept |
| Invite painters | `Past events/Event-servers` | kept |
| Read the countdown log | `Past events/Event-servers` | kept |
| Read usage | `Past events/Event-servers` | kept |
| Read painters' latency to Wplace | `Past events/Event-servers` | kept |

### `Past events/Territory-event-capture-lobbies.md` → `Past events/Territory-event-capture-lobbies.md`

| Old heading | New page | Old anchor |
| --- | --- | --- |
| Join or watch | `Past events/Territory-event-capture-lobbies` | kept |
| Private lobbies | `Past events/Territory-event-capture-lobbies` | kept |
| Host and choose a wall | `Past events/Territory-event-capture-lobbies` | kept |
| Draw your own wall | `Past events/Territory-event-capture-lobbies` | kept |
| Start without a shape | `Past events/Territory-event-capture-lobbies` | kept |
| Order painters and switch places | `Past events/Territory-event-capture-lobbies` | kept |
| Draft and paint at your slot | `Past events/Territory-event-capture-lobbies` | kept |
| Capture again or leave | `Past events/Territory-event-capture-lobbies` | kept |

### `Past events/index.md` → `Past events/index.md`

No headings.

### `Run a server/Authentication-and-tokens.md` → `Lead a group/Invite-painters.md`

| Old heading | New page | Old anchor |
| --- | --- | --- |
| Token scopes | `Lead a group/Invite-painters` | page top |
| Create a token | `Lead a group/Invite-painters` | page top |
| Revoke a token | `Lead a group/Invite-painters` | page top |
| Bootstrap administrator token | `Run a server/Set-up-your-server-for-a-group` | other page |
| Dashboard read token | `Run a server/Set-up-your-server-for-a-group` | other page |
| Open access | `Run a server/Set-up-your-server-for-a-group`, split: the closing paragraph on keeping tokens private stayed on `Lead a group/Invite-painters` | other page |

### `Run a server/Deploy-on-Cloudflare.md` → `Run a server/Deploy-on-Cloudflare.md`

| Old heading | New page | Old anchor |
| --- | --- | --- |
| Requirements | `Run a server/Deploy-on-Cloudflare` | kept |
| 1. Download and build | `Run a server/Deploy-on-Cloudflare` | kept |
| 2. Sign in and create storage | `Run a server/Deploy-on-Cloudflare` | kept |
| 3. Configure both Workers | `Run a server/Deploy-on-Cloudflare` | kept |
| 4. Deploy the backend | `Run a server/Deploy-on-Cloudflare` | kept |
| 5. Create the dashboard token | `Run a server/Deploy-on-Cloudflare` | kept |
| 6. Deploy the dashboard | `Run a server/Deploy-on-Cloudflare` | kept |
| Connect painters | `Lead a group/Invite-painters`, split: the private-dashboard paragraph went to `Run a server/Let-your-group-reach-it` | other page |

### `Run a server/Deployment-and-upgrades.md` → `Run a server/Update-safely.md`

| Old heading | New page | Old anchor |
| --- | --- | --- |
| Before an update | `Run a server/Update-safely` | page top |
| Docker | `Run a server/Update-safely` | page top |
| Docker from a checkout | `Run a server/Update-safely` | page top |
| Helm | `Run a server/Update-safely` | page top |
| Cloudflare | `Run a server/Update-safely` | page top |
| Check the result | `Run a server/Update-safely` | page top |
| Rollback | `Run a server/Update-safely` | page top |

### `Run a server/Docker reference/Container-images.md` → `Run a server/Docker reference/Container-images.md`

| Old heading | New page | Old anchor |
| --- | --- | --- |
| Images and architectures | `Run a server/Docker reference/Container-images` | kept |
| Find a release pair | `Run a server/Docker reference/Container-images` | kept |
| Pin a release | `Run a server/Docker reference/Container-images` | kept |
| Container settings | `Run a server/Docker reference/Container-images` | kept |

### `Run a server/Docker reference/Docker-Compose-stacks.md` → `Run a server/Docker reference/Docker-Compose-stacks.md`

| Old heading | New page | Old anchor |
| --- | --- | --- |
| Stack files | `Run a server/Docker reference/Docker-Compose-stacks` | kept |
| Set up once | `Run a server/Docker reference/Docker-Compose-stacks` | kept |
| Keep the same file list | `Run a server/Docker reference/Docker-Compose-stacks` | kept |
| Test a stack over HTTPS | `Run a server/Let-your-group-reach-it` | other page |
| Common operations | `Run a server/Docker reference/Docker-Compose-stacks` | kept |

### `Run a server/Docker reference/Docker-Compose-with-CNPG.md` → `Run a server/Docker reference/Docker-Compose-with-CNPG.md`

| Old heading | New page | Old anchor |
| --- | --- | --- |
| Requirements | `Run a server/Docker reference/Docker-Compose-with-CNPG` | kept |
| Setup | `Run a server/Docker reference/Docker-Compose-with-CNPG` | kept |
| Parameters | `Run a server/Docker reference/Docker-Compose-with-CNPG` | kept |
| Storage | `Run a server/Docker reference/Docker-Compose-with-CNPG` | kept |
| Failover and operations | `Run a server/Docker reference/Docker-Compose-with-CNPG` | kept |

### `Run a server/Docker reference/Docker-Compose-with-PostgreSQL.md` → `Run a server/Docker reference/Docker-Compose-with-PostgreSQL.md`

| Old heading | New page | Old anchor |
| --- | --- | --- |
| Setup | `Run a server/Docker reference/Docker-Compose-with-PostgreSQL` | kept |
| Parameters | `Run a server/Docker reference/Docker-Compose-with-PostgreSQL` | kept |
| Volumes | `Run a server/Docker reference/Docker-Compose-with-PostgreSQL` | kept |
| Operations | `Run a server/Docker reference/Docker-Compose-with-PostgreSQL` | kept |

### `Run a server/Docker reference/S3-object-storage.md` → `Run a server/Docker reference/S3-object-storage.md`

| Old heading | New page | Old anchor |
| --- | --- | --- |
| Local RustFS | `Run a server/Docker reference/S3-object-storage` | kept |
| External S3 provider | `Run a server/Docker reference/S3-object-storage` | kept |
| Backups | `Run a server/Docker reference/S3-object-storage` | kept |

### `Run a server/Kubernetes-with-Helm.md` → `Run a server/Kubernetes-with-Helm.md`

| Old heading | New page | Old anchor |
| --- | --- | --- |
| Get the chart | `Run a server/Kubernetes-with-Helm` | kept |
| Start from the example | `Run a server/Kubernetes-with-Helm` | kept |
| Use SQLite and a volume instead | `Run a server/Kubernetes-with-Helm` | kept |
| Create the Secrets | `Run a server/Kubernetes-with-Helm` | kept |
| Configure the chart | `Run a server/Kubernetes-with-Helm` | kept |
| Install from a checkout | `Run a server/Kubernetes-with-Helm` | kept |
| Operation | `Run a server/Kubernetes-with-Helm` | kept |

### `Run a server/Run-with-Docker.md` → `Run a server/Run-with-Docker.md`

| Old heading | New page | Old anchor |
| --- | --- | --- |
| Requirements | `Run a server/Run-with-Docker` | kept |
| 1. Download Caelestis | `Run a server/Run-with-Docker` | kept |
| 2. Configure the server | `Run a server/Run-with-Docker` | kept |
| 3. Start the containers | `Run a server/Run-with-Docker` | kept |
| 4. Open the dashboard | `Run a server/Run-with-Docker` | kept |
| Connect from Wplace | `Run a server/Set-up-your-server-for-a-group`, split: the localhost invite paragraph went to `Run a server/Let-your-group-reach-it` | other page |
| Ports and volumes | `Run a server/Run-with-Docker` | kept |
| Stop or update | `Run a server/Run-with-Docker` | kept |

### `Run a server/Self-hosting.md` → `Run a server/Choose-a-deployment.md`

| Old heading | New page | Old anchor |
| --- | --- | --- |
| Choose a deployment | `Run a server/Choose-a-deployment` | page top |
| What you need | `Run a server/Choose-a-deployment`, split: the HTTPS and private-dashboard paragraphs went to `Run a server/Let-your-group-reach-it` | page top |
| Backend replicas | `Run a server/Choose-a-deployment` | page top |
| After installation | `Run a server/Set-up-your-server-for-a-group` | other page |
| Set up the dashboard for your group | `Run a server/Set-up-your-server-for-a-group` | other page |

### `Run a server/Storage-and-backups.md` → `Run a server/Back-up-restore-and-move.md`

| Old heading | New page | Old anchor |
| --- | --- | --- |
| Move between deployments | `Run a server/Back-up-restore-and-move` | page top |
| What to keep | `Run a server/Back-up-restore-and-move` | page top |
| Take a consistent backup | `Run a server/Back-up-restore-and-move` | page top |
| Default Docker backup | `Run a server/Back-up-restore-and-move` | page top |
| PostgreSQL | `Run a server/Back-up-restore-and-move` | page top |
| Restore | `Run a server/Back-up-restore-and-move` | page top |
| Storage constraints | `Run a server/Back-up-restore-and-move` | page top |

### `Run a server/index.md` → `Run a server/index.md`

No headings.

### `Start here/Connect-to-a-server.md` → `Start here/Join-your-groups-server.md`

| Old heading | New page | Old anchor |
| --- | --- | --- |
| 1. Open Servers | `Start here/Join-your-groups-server` | page top |
| 2. Add the address | `Start here/Join-your-groups-server` | page top |
| 3. Open the server's page | `Start here/Join-your-groups-server` | page top |
| 4. Enter your token | `Start here/Join-your-groups-server` | page top |
| Change or remove a connection | `Start here/Join-your-groups-server` | page top |

### `Start here/Getting-started.md` → `Start here/Your-first-template.md`

| Old heading | New page | Old anchor |
| --- | --- | --- |
| Paint a pixel | `Start here/Your-first-template` | page top |

### `Start here/Install.md` → `Start here/Install.md`

| Old heading | New page | Old anchor |
| --- | --- | --- |
| Install the extension | `Start here/Install` | kept |
| Move from the userscript to the extension | `Start here/Install` | kept |
| Install the userscript | `Start here/Install` | kept |

### `Start here/iPhone-and-iPad.md` → `Start here/iPhone-and-iPad.md`

| Old heading | New page | Old anchor |
| --- | --- | --- |
| Install with Userscripts | `Start here/iPhone-and-iPad` | kept |
| Charges-full notifications | `Paint/Charge-and-level-reminders` | other page |
| Update the userscript | `Start here/Keep-Caelestis-up-to-date` | other page |

### `Start here/index.md` → `Start here/index.md`

No headings.

### `Use Caelestis/Alliance-canvases.md` → `Paint/Paint-an-alliance-canvas.md`

No headings.

### `Use Caelestis/Dashboard.md` → `Watch/Dashboard.md`

| Old heading | New page | Old anchor |
| --- | --- | --- |
| Find the artwork | `Watch/Dashboard` | page top |
| Compare a timelapse with the target | `Watch/Dashboard` | page top |
| Read progress and pace | `Watch/Dashboard` | page top |
| Find remaining colours and contributions | `Watch/Dashboard` | page top |
| Connect the dashboard | `Watch/Dashboard` | page top |

### `Use Caelestis/Overlay-and-painting.md` → `Paint/Make-the-overlay-readable.md`

| Old heading | New page | Old anchor |
| --- | --- | --- |
| Set up markers | `Paint/Make-the-overlay-readable` | page top |
| Change a marker style | `Paint/Make-the-overlay-readable` | page top |
| Change one template | `Paint/Make-the-overlay-readable` | page top |
| Show only the colours you need | `Paint/Make-the-overlay-readable` | page top |
| Find remaining work | `Paint/Find-whats-left-to-paint` | other page |
| Hide surrounding art | `Paint/Make-the-overlay-readable` | page top |
| Measure a distance | `Paint/Make-the-overlay-readable` | page top |
| Set a charges-full reminder | `Paint/Charge-and-level-reminders` | other page |
| Keyboard controls | `Paint/Find-whats-left-to-paint` | other page |

### `Use Caelestis/Progress-and-collaboration.md` → `Paint with a group/Follow-progress.md`

| Old heading | New page | Old anchor |
| --- | --- | --- |
| Read a template's progress | `Paint with a group/Follow-progress` | page top |
| Set progress dates | `Lead a group/Manage-a-templates-history` | other page |
| Finished, frozen, and warnings | `Lead a group/Manage-a-templates-history` | other page |
| Backfill a template or folder | `Lead a group/Manage-a-templates-history` | other page |
| Favourites | `Paint with a group/See-other-painters-and-claim-areas` | other page |
| Nearby painters | `Paint with a group/See-other-painters-and-claim-areas` | other page |
| Ban a painter | `Lead a group/Moderate-painters` | other page |
| Find linked accounts | `Lead a group/Moderate-painters`, split: the closing paragraph linking the sharing settings went to `Paint with a group/Control-what-you-share` | other page |
| Claim an area for this painting session | `Paint with a group/See-other-painters-and-claim-areas` | other page |
| Draw a region claim | `Paint with a group/See-other-painters-and-claim-areas` | other page |

### `Use Caelestis/Settings-and-shortcuts.md` → `Reference/Settings-and-shortcuts.md`

| Old heading | New page | Old anchor |
| --- | --- | --- |
| Servers | `Reference/Settings-and-shortcuts` | page top |
| Features | `Reference/Settings-and-shortcuts` | page top |
| Painting | `Reference/Settings-and-shortcuts` | page top |
| Notifications | `Reference/Settings-and-shortcuts` | page top |
| Privacy and sharing | `Reference/Settings-and-shortcuts`, split: the switch table went to `Paint with a group/Control-what-you-share`; the heading stays as a placeholder | page top |
| Other painters | `Reference/Settings-and-shortcuts`, split: the switch table went to `Paint with a group/Control-what-you-share`; the heading stays as a placeholder | page top |
| Keyboard | `Reference/Settings-and-shortcuts` | page top |
| Accessibility | `Reference/Settings-and-shortcuts` | page top |
| Performance | `Reference/Settings-and-shortcuts` | page top |
| About and diagnostics | `Reference/Settings-and-shortcuts` | page top |
| Danger zone | `Reference/Settings-and-shortcuts` | page top |

### `Use Caelestis/Template-studio.md` → `Paint/Prepare-an-image.md`

| Old heading | New page | Old anchor |
| --- | --- | --- |
| Prepare the image | `Paint/Prepare-an-image` | page top |
| Choose the paint colours | `Paint/Prepare-an-image` | page top |
| Adjust tones and dither | `Paint/Prepare-an-image` | page top |
| Arrange the workspace | `Paint/Prepare-an-image` | page top |
| Revise server artwork | `Lead a group/Share-and-publish-artwork` | other page |

### `Use Caelestis/Templates.md` → `Your templates/Organise-your-library.md`

| Old heading | New page | Old anchor |
| --- | --- | --- |
| Import artwork | `Your templates/Bring-templates-in` | other page |
| Import a ZIP | `Your templates/Bring-templates-in` | other page |
| Back up your library | `Your templates/Export-back-up-or-move` | other page |
| Capture artwork from the world map | `Your templates/Bring-templates-in`, split: the Snapshot from canvas paragraph went to `Your templates/Export-back-up-or-move` | other page |
| Organise your library | `Your templates/Organise-your-library` | page top |
| Move, replace or export artwork | `Your templates/Organise-your-library`, split: the export rows went to `Your templates/Export-back-up-or-move`, the Copy to a server row to `Lead a group/Share-and-publish-artwork` | page top |
| Manage shared artwork | `Lead a group/Share-and-publish-artwork` | other page |
| Use Wplace templates and events | `Your templates/Bring-templates-in` | other page |

### `Use Caelestis/Troubleshooting.md` → `Reference/Troubleshooting.md`

| Old heading | New page | Old anchor |
| --- | --- | --- |
| The Caelestis button is missing | `Reference/Troubleshooting` | page top |
| A menu action is missing | `Reference/Troubleshooting` | page top |
| An invite link does nothing | `Reference/Troubleshooting` | page top |
| A server will not connect | `Reference/Troubleshooting` | page top |
| The dashboard says it cannot reach the server | `Reference/Troubleshooting`, split: the Docker commands went to `Run a server/Server-troubleshooting` | page top |
| Progress looks stale | `Reference/Troubleshooting` | page top |
| Painters or claims are missing | `Reference/Troubleshooting` | page top |
| A container fails to start | `Run a server/Server-troubleshooting` | other page |
| An upgrade failed | `Run a server/Server-troubleshooting` | other page |
| Report a bug | `Reference/Troubleshooting` | page top |

### `Use Caelestis/Wplace-panel.md` → `Paint/Arrange-your-controls.md`

| Old heading | New page | Old anchor |
| --- | --- | --- |
| Edit layout | `Paint/Arrange-your-controls` | page top |
| Save and switch layouts | `Paint/Arrange-your-controls` | page top |
| Estimate the time to a level | `Paint/Charge-and-level-reminders` | other page |

### `Use Caelestis/index.md` → `Paint/index.md`

No headings.

### `index.md` → `index.md`

| Old heading | New page | Old anchor |
| --- | --- | --- |
| Start painting | `index` | kept |
| Run a server | `index` | kept |
| Project links | `index` | kept |

## Findings

Every open P1 and P2 finding from the three reports, each on exactly one page: 264 in all, 104 from fable (58 P1, 46 P2), 86 from neon (56 P1, 30 P2) and 74 from astra (61 P1, 13 P2). The P0s were fixed on main in #1334 and are left out. A finding that spans pages sits on the page where the reader acts. Cross-cutting findings sit on the vault home (writer 5): F-X2 and N97 are really work for the phase 4 capture session, and F-X5 is the restructure this branch does. The summary is the report's own opening words, cut to fit; read the report for the evidence and the fix.

| Id | Severity | Summary | Page |
| --- | --- | --- | --- |
| F-AC1 | P2 | No step says how to reach an editor in Wplace or who may edit an HQ. One sentence. | `Paint/Paint-an-alliance-canvas` |
| F-AC2 | P2 | Three near-identical editor captures follow the steps as a block. None is tied to a step. | `Paint/Paint-an-alliance-canvas` |
| F-AC3 | P2 | "Use image files here. Blue Marble and native world-map files carry world coordinates." Be | `Paint/Paint-an-alliance-canvas` |
| F-AT1 | P1 | "In | `Lead a group/Invite-painters` |
| F-AT2 | P1 | The page serves a group lead ("invite a painter") and a deployer (`ADMIN_TOKEN`, `CAELESTI` | `Lead a group/Invite-painters` |
| F-CF1 | P2 | "Use the Node version in the repository's `Dockerfile` and the pnpm version in `package.js` | `Run a server/Deploy-on-Cloudflare` |
| F-CF2 | P2 | "Use the self-hosted configuration examples. The normal `wrangler.toml` files contain the | `Run a server/Deploy-on-Cloudflare` |
| F-CF3 | P2 | "Connect painters" | `Lead a group/Invite-painters` |
| F-CS2 | P1 | first paragraph | `Start here/Join-your-groups-server` |
| F-CS3 | P1 | "Use | `Start here/Join-your-groups-server` |
| F-CS4 | P2 | "If the owner gave you a complete endpoint, enter that instead." Better: "If the address a | `Start here/Join-your-groups-server` |
| F-CS5 | P2 | `server-connection.png` shows backend versions `1.0.0`; the backend is at 2.1.0. | `Start here/Join-your-groups-server` |
| F-DA1 | P1 | first paragraph | `Watch/Dashboard` |
| F-DA2 | P2 | "Find the artwork" opens with how to install Caelestis. | `Watch/Dashboard` |
| F-DA3 | P1 | world timelapse | `Watch/World-timelapse` |
| F-DA4 | P2 | "Cloudflare servers refresh published templates' share GIFs daily." belongs with self-host | `Watch/Dashboard` |
| F-DA5 | P2 | "Individual lines count reported placements and the painter's Wplace colour." Better: "A p | `Watch/Dashboard` |
| F-DA6 | P2 | Six dashboard captures date from 26 October, before pace lines changed to steps (`82fa942` | `Watch/Dashboard` |
| F-DR1 | P2 | `Docker-Compose-with-PostgreSQL.md`, Parameters | `Run a server/Docker reference/Docker-Compose-with-PostgreSQL` |
| F-DU1 | P1 | four places to update Docker | `Run a server/Update-safely` |
| F-DU2 | P2 | "before this change" | `Run a server/Update-safely` |
| F-ES1 | P1 | Event over (F-X4). | `Past events/Event-servers` |
| F-ES2 | P1 | "Find linked accounts" | `Lead a group/Moderate-painters` |
| F-ES3 | P2 | The three log recipes are `kubectl` only. Docker readers need `docker compose logs backend` | `Past events/Event-servers` |
| F-ES4 | P2 | "The territory event paints over Wplace's territory socket instead: its reply reads as `/p` | `Past events/Event-servers` |
| F-GS1 | P1 | page stops before the goal | `Start here/Your-first-template` |
| F-GS2 | P1 | `placed-template.png` shows the old panel. `select-colour.png` shows a strawberry and the | `Start here/Your-first-template` |
| F-GS3 | P2 | step 1 | `Start here/Your-first-template` |
| F-GS4 | P2 | "Place a draft pixel" assumes the reader knows Wplace's draft-then-submit model. Add: "Wpl | `Start here/Your-first-template` |
| F-IN1 | P1 | "Click the Caelestis moon among the map controls" | `Start here/Install` |
| F-IN2 | P1 | Safari on Mac | `Start here/Install` |
| F-IN3 | P1 | "Move from the userscript to the extension" | `Start here/Install` |
| F-IN4 | P2 | updating | `Start here/Keep-Caelestis-up-to-date` |
| F-IN5 | P2 | which one to choose | `Start here/Install` |
| F-IN6 | P2 | "Your local templates already live in Wplace's site storage." is an implementation detail. | `Start here/Install` |
| F-IP1 | P1 | how the app is distributed | `Start here/iPhone-and-iPad` |
| F-IP2 | P1 | the app route | `Start here/iPhone-and-iPad` |
| F-IP3 | P2 | "Charges-full notifications" sits between the two install routes. Move it after both. The | `Start here/iPhone-and-iPad` |
| F-IX1 | P1 | "I want to…" table | `index` |
| F-IX2 | P2 | "Run a server" | `index` |
| F-IX3 | P1 | hero image | `index` |
| F-KH1 | P1 | PostgreSQL and S3 are no longer required (F-SH1). | `Run a server/Kubernetes-with-Helm` |
| F-KH2 | P2 | "Install from a checkout" is mostly about pinning images. The page creates the namespace b | `Run a server/Kubernetes-with-Helm` |
| F-OP1 | P1 | presets | `Paint/Make-the-overlay-readable` |
| F-OP2 | P1 | markers | `Paint/Make-the-overlay-readable` |
| F-OP3 | P1 | opening | `Paint/Make-the-overlay-readable` |
| F-OP4 | P2 | " | `Paint/Make-the-overlay-readable` |
| F-OP5 | P1 | "Find remaining work", step 1 | `Paint/Find-whats-left-to-paint` |
| F-OP6 | P1 | The painter's core loop, "Find remaining work", is the fourth section, after marker stylin | `Paint/Find-whats-left-to-paint` |
| F-OP7 | P2 | "After a flight or jump, Wplace paints where the mouse last moved until you move it again. | `Paint/Find-whats-left-to-paint` |
| F-OP8 | P2 | charge reminder | `Paint/Charge-and-level-reminders` |
| F-PC1 | P1 | Friends and Finish calendar | `Paint with a group/Friends` |
| F-PC2 | P1 | overlapping templates | `Paint with a group/Follow-progress` |
| F-PC3 | P1 | "Enable | `Paint with a group/See-other-painters-and-claim-areas` |
| F-PC4 | P1 | "Server progress measures observed canvas pixels. Paint reports identify contributors. A c | `Paint with a group/Follow-progress` |
| F-PC5 | P1 | Painter tasks (read progress, favourites), member tasks (painters, claims) and admin tasks | `Paint with a group/Follow-progress` |
| F-PC6 | P1 | two kinds of claim | `Paint with a group/See-other-painters-and-claim-areas` |
| F-PC7 | P2 | Backfill | `Lead a group/Manage-a-templates-history` |
| F-PC8 | P2 | "Finished, frozen, and warnings" | `Lead a group/Manage-a-templates-history` |
| F-PC9 | P1 | `template-progress.png` shows the old panel and no graph, though the text beside it descri | `Paint with a group/Follow-progress` |
| F-RD1 | P1 | stops at localhost | `Run a server/Let-your-group-reach-it` |
| F-RD2 | P1 | "Connect from Wplace" | `Run a server/Set-up-your-server-for-a-group` |
| F-RD3 | P2 | `SEASON` | `Run a server/Run-with-Docker` |
| F-RD4 | P2 | "Stop or update" | `Run a server/Run-with-Docker` |
| F-RI1 | P1 | "Event-server support will be removed after the event ends on 30 November 2026" (F-X4). | `Past events/index` |
| F-SB1 | P1 | The page is titled for backups and opens with "Move between deployments". Order by frequen | `Run a server/Back-up-restore-and-move` |
| F-SB2 | P2 | "Build the archive client with `pnpm --filter @caelestis/backend build`" assumes Node, pnp | `Run a server/Back-up-restore-and-move` |
| F-SB3 | P2 | "A D1 export plus an R2 copy is not a complete equivalent of the portable backup below." B | `Run a server/Back-up-restore-and-move` |
| F-SB4 | P2 | A group lead can back up every template from the panel (Back up on the server's menu, | `Run a server/Back-up-restore-and-move` |
| F-SH1 | P1 | Kubernetes row | `Run a server/Choose-a-deployment` |
| F-SH2 | P1 | the first hour as admin | `Run a server/Set-up-your-server-for-a-group` |
| F-SH3 | P2 | CNPG is never expanded on this page (only on the CNPG stack page, as CloudNativePG). "Back | `Run a server/Choose-a-deployment` |
| F-SI1 | P2 | "[Install Caelestis or move to the extension](Install)" reads as one odd link. Better: "[I | `Start here/index` |
| F-SS2 | P2 | "Expand its entry to see the backend version." | `Reference/Settings-and-shortcuts` |
| F-SS3 | P1 | Not documented: Visible marker limit on Performance (`SettingsPanel.svelte:323-327`); | `Reference/Settings-and-shortcuts` |
| F-SS4 | P1 | `sharing.png` shows headings "Contribution" and "Painters" on one page and lacks Fill pa | `Reference/Settings-and-shortcuts` |
| F-SS5 | P1 | what a report contains | `Paint with a group/Control-what-you-share` |
| F-SS6 | P1 | Danger zone | `Reference/Settings-and-shortcuts` |
| F-SS7 | P2 | "On an alliance HQ, avatar or banner, these controls work inside the editor regardless of | `Reference/Settings-and-shortcuts` |
| F-TE2 | P1 | export a folder | `Your templates/Export-back-up-or-move` |
| F-TE3 | P1 | row pictures | `Your templates/Organise-your-library` |
| F-TE4 | P1 | action table | `Your templates/Organise-your-library` |
| F-TE5 | P1 | Import, steps 2 and 3 | `Your templates/Bring-templates-in` |
| F-TE6 | P2 | "Templates can contain up to 64 megapixels. Caelestis loads artwork into memory as you vie | `Your templates/Bring-templates-in` |
| F-TE7 | P1 | "Use Wplace templates and events" | `Your templates/Bring-templates-in` |
| F-TE8 | P2 | filters | `Your templates/Organise-your-library` |
| F-TE9 | P1 | Eight tasks on one page, with the admin-only "Manage shared artwork" among painter tasks. | `Your templates/Organise-your-library` |
| F-TR1 | P1 | "Settings → Diagnostics" and "Check your Caelestis version in Settings": see F-X1. | `Reference/Troubleshooting` |
| F-TR2 | P2 | "require version 1.1.0 or later" | `Reference/Troubleshooting` |
| F-TR3 | P1 | "A container fails to start", "An upgrade failed" and the `CAELESTIS_READ_TOKEN` paragraph | `Run a server/Server-troubleshooting` |
| F-TR4 | P1 | missing painter problems | `Reference/Troubleshooting` |
| F-TR5 | P2 | "A token status means the server needs a valid credential." Better: "A token badge | `Reference/Troubleshooting` |
| F-TS2 | P1 | "Adjust tones and dither" | `Paint/Prepare-an-image` |
| F-TS3 | P2 | "Prepare the image" repeats Getting started. "Revise server artwork" repeats Templates' "R | `Paint/Prepare-an-image` |
| F-TV2 | P2 | if the page is kept | `Past events/Territory-event-capture-lobbies` |
| F-UI1 | P1 | Territory row | `Past events/index` |
| F-WP1 | P1 | default layout sentence | `Paint/Arrange-your-controls` |
| F-WP2 | P1 | Edit layout | `Paint/Arrange-your-controls` |
| F-WP3 | P2 | "Wplace's profile menu is another stage with its own docks." "Stage" is an internal name ( | `Paint/Arrange-your-controls` |
| F-WP4 | P2 | The page is a tour of the panel, then Edit layout, then the level calculator. "Estimate th | `Paint/Arrange-your-controls` |
| F-X2 | P1 | about 40 screenshots | `index` |
| F-X4 | P1 | Territory Weekend content | `Past events/index` |
| F-X5 | P1 | whole vault | `index` |
| F-X6 | P1 | terms used before they are explained | `Reference/Glossary` |
| N1 | P1 | Landing-page hero screenshot shows pre-pixel UI and old panel layout | `index` |
| N2 | P1 | Landing-page task table omits Friends, Finish calendar, and World timelapse | `index` |
| N3 | P2 | Landing page exposes storage backends while omitting Kubernetes | `index` |
| N4 | P2 | Duplicate `order: 2` in `Start here/` frontmatter | `Start here/index` |
| N6 | P1 | No installation path for Safari on macOS | `Start here/Install` |
| N7 | P1 | Desktop install reuses an iOS screenshot with a stale rail position and alarm badge | `Start here/Install` |
| N8 | P2 | Passive, wordy migration sentence | `Start here/Install` |
| N9 | P1 | Legacy Userscripts workaround overshadows the official Safari app | `Start here/iPhone-and-iPad` |
| N10 | P1 | Missing screenshots for the native iOS app and stale moon button capture | `Start here/iPhone-and-iPad` |
| N11 | P2 | TestFlight is not explained to first-time iOS painters | `Start here/iPhone-and-iPad` |
| N12 | P1 | First-run screenshot contradicts the "no server needed" promise and shows old UI | `Start here/Your-first-template` |
| N13 | P1 | Touch/mobile readers have no way to "Right-click Local" | `Start here/Your-first-template` |
| N14 | P2 | First-time painter context gap when placing pixels | `Start here/Your-first-template` |
| N16 | P1 | All four connection screenshots are stale, and one shows the retired `caelestis.mia.cx` do | `Start here/Join-your-groups-server` |
| N17 | P2 | Developer jargon ("complete endpoint") in a painter guide | `Start here/Join-your-groups-server` |
| N18 | P1 | Territory Weekend removal date has passed but is written in the future tense | `Past events/index` |
| N19 | P1 | Section task table omits Friends, Finish calendar, folder ZIP export, and World timelapse | `Paint/index` |
| N20 | P1 | Default layout description omits Friends and Finish calendar on the right edge | `Paint/Arrange-your-controls` |
| N21 | P1 | Panel overview omits the Favourites/Painters drawers and panel resizing | `Paint/Arrange-your-controls` |
| N22 | P1 | Popout screenshot shows old header; Edit layout and Level calculator have no visuals | `Paint/Arrange-your-controls` |
| N23 | P1 | Three unrelated tasks are bundled into `Wplace-panel.md` | `Paint/Arrange-your-controls` |
| N25 | P1 | Folder / Local / server ZIP export is completely missing | `Your templates/Export-back-up-or-move` |
| N26 | P1 | Overlapping template priority (z-order) is undocumented | `Your templates/Organise-your-library` |
| N27 | P1 | Outdated row-control description and wrong filter category name ("states") | `Your templates/Organise-your-library` |
| N28 | P1 | Six screenshots on `Templates.md` are stale and show removed controls | `Your templates/Organise-your-library` |
| N29 | P1 | Server-admin template management is mixed into the painter's library page | `Lead a group/Share-and-publish-artwork` |
| N30 | P2 | Minor omissions on backups, confirmations, and Replace artwork | `Your templates/Export-back-up-or-move` |
| N32 | P1 | Unexplained colour-science jargon in "Adjust tones and dither" | `Paint/Prepare-an-image` |
| N33 | P2 | Dense combined step for Levels and Curves | `Paint/Prepare-an-image` |
| N34 | P2 | Missing visuals for Studio Opacity popover and phone bottom sheet | `Paint/Prepare-an-image` |
| N36 | P1 | Template marker presets omit Diamond | `Paint/Make-the-overlay-readable` |
| N37 | P1 | Outdated Dangerous settings links | `Paint/Find-whats-left-to-paint` |
| N38 | P1 | Omits default marker states, overlapping templates, and opacity-key fallback | `Paint/Make-the-overlay-readable` |
| N39 | P1 | Stale screenshots and missing visuals for the new Appearance editor, Overflow markers, Hid | `Paint/Make-the-overlay-readable` |
| N40 | P2 | Convoluted colour-picking exception sentence | `Paint/Find-whats-left-to-paint` |
| N41 | P1 | Outdated Dangerous settings reference and missing selected-colour toggle on the allian | `Paint/Paint-an-alliance-canvas` |
| N42 | P2 | Alliance editor captures predate the target-marker rail button | `Paint/Paint-an-alliance-canvas` |
| N43 | P1 | Completely omits Finish calendar and Friends | `Paint with a group/Follow-progress` |
| N44 | P1 | Outdated sharing settings link and omits map-edge Claims button | `Paint with a group/See-other-painters-and-claim-areas` |
| N45 | P1 | Four screenshots are stale — and `backfill-running.png` directly contradicts the text besi | `Lead a group/Manage-a-templates-history` |
| N46 | P1 | Mixes everyday painter tasks with server-admin tools and splits moderation across two sect | `Lead a group/Moderate-painters` |
| N47 | P2 | Undefined terms: "Eralyon archive" and "season 0" | `Lead a group/Manage-a-templates-history` |
| N49 | P1 | Missing Settings controls: Visible marker limit, Dark theme, Tile borders, About, and Feat | `Reference/Settings-and-shortcuts` |
| N50 | P1 | Seven screenshots on `Settings-and-shortcuts.md` are stale, and Settings root / Features h | `Reference/Settings-and-shortcuts` |
| N51 | P1 | "Pawtect" is used without defining what it is | `Reference/Settings-and-shortcuts` |
| N52 | P1 | Six of eleven dashboard screenshots show the retired rounded UI and old Install the user | `Watch/Dashboard` |
| N53 | P1 | Dashboard page omits Linked accounts, theme toggle, timelapse duration presets, and the Wo | `Watch/Dashboard` |
| N54 | P2 | Opening paragraph leads with domain-migration history | `Watch/Dashboard` |
| N55 | P1 | Past event end date still written in future tense, plus stale `"this version of Caelestis"` | `Past events/Territory-event-capture-lobbies` |
| N56 | P2 | Version-compatibility caveats interrupt painter steps | `Past events/Territory-event-capture-lobbies` |
| N57 | P1 | Outdated Settings paths, accordion wording, and obsolete 1.1.0 version note | `Reference/Troubleshooting` |
| N58 | P1 | Stale rounded-UI screenshots (missing Performance profiling) | `Reference/Troubleshooting` |
| N59 | P1 | Self-hoster Docker/database failures sit inside the painter Troubleshooting page | `Run a server/Server-troubleshooting` |
| N60 | P1 | Expired Territory Weekend date in future tense | `Past events/index` |
| N61 | P2 | Section intro skips server branding and moderation guides | `Run a server/index` |
| N64 | P1 | Dashboard result screenshot shows old Install the userscript button and an active warn | `Run a server/Set-up-your-server-for-a-group` |
| N65 | P2 | Acronym "CNPG" used before definition | `Run a server/Choose-a-deployment` |
| N66 | P1 | Token management path uses old "expand the server" accordion wording | `Lead a group/Invite-painters` |
| N67 | P1 | Three token-management screenshots are stale | `Lead a group/Invite-painters` |
| N68 | P2 | Admin token scope omits moderation permissions and ban immunity | `Lead a group/Invite-painters` |
| N69 | P1 | Wplace connection instructions skip Settings → Servers and use old accordion wording | `Run a server/Set-up-your-server-for-a-group` |
| N70 | P1 | Three screenshots on `Run-with-Docker.md` show the old rounded UI | `Run a server/Run-with-Docker` |
| N71 | P2 | Missing link to HTTPS reverse-proxy setup when hosting remotely | `Run a server/Let-your-group-reach-it` |
| N73 | P1 | Step 5 skips Settings → Servers and opening the server page | `Run a server/Deploy-on-Cloudflare` |
| N74 | P1 | Three screenshots show old rounded UI and retired dashboard button | `Run a server/Deploy-on-Cloudflare` |
| N75 | P2 | Assumes `openssl` and `npx` without explaining plan prerequisites | `Run a server/Deploy-on-Cloudflare` |
| N77 | P1 | Stale empty-dashboard screenshot | `Run a server/Kubernetes-with-Helm` |
| N78 | P2 | Omits Traefik IngressRoute example and release-name Service caveat | `Run a server/Kubernetes-with-Helm` |
| N79 | P1 | Find linked accounts is buried inside the temporary Event servers page even though it | `Lead a group/Moderate-painters` |
| N80 | P1 | Outdated Settings path, incomplete `/v1/server` capability note, and misleading visibility | `Past events/Event-servers` |
| N81 | P1 | `create-report.png` is stale, truncated, and lacks context; Linked accounts has no visual | `Past events/Event-servers` |
| N82 | P2 | Log inspection commands assume Kubernetes only | `Past events/Event-servers` |
| N84 | P2 | Missing backup note for Helm SQLite / filesystem PVCs | `Run a server/Back-up-restore-and-move` |
| N85 | P2 | Awkward double-negative Cloudflare backup warning | `Run a server/Back-up-restore-and-move` |
| N86 | P1 | Helm upgrade section omits SQLite PVC locking requirement | `Run a server/Update-safely` |
| N87 | P2 | References to past edits ("before this change", "adapter v8") assume reader history | `Run a server/Update-safely` |
| N88 | P2 | Release-pair asset instructions lack a concrete example | `Run a server/Docker reference/Container-images` |
| N89 | P2 | Duplicates common Compose commands already documented in `Run-with-Docker.md` | `Run a server/Docker reference/Docker-Compose-stacks` |
| N90 | P2 | Inconsistent "Required" value for `SEASON` | `Run a server/Docker reference/Docker-Compose-with-PostgreSQL` |
| N91 | P2 | Omits standard CNPG Secret names | `Run a server/Docker reference/Docker-Compose-with-CNPG` |
| N92 | P2 | Legacy MinIO-to-RustFS migration note interrupts fresh-install instructions | `Run a server/Docker reference/S3-object-storage` |
| N93 | P1 | Missing guide: Friends list and pixel-card notes | `Paint with a group/Friends` |
| N94 | P1 | Missing guide: Finish calendar | `Paint with a group/Follow-progress` |
| N95 | P1 | Missing guide: World timelapse (`archive.caelest.is`) | `Watch/World-timelapse` |
| N96 | P1 | Group-admin workflows are fragmented across five pages in two top-level sections | `Lead a group/index` |
| N97 | P2 | 13 orphaned, stale PNGs remain in `apps/docs/vault/images/` | `index` |
| A1 | P1 | index.md › Start painting and Run a server, lines 13–31 (Structure) | `index` |
| A2 | P1 | index.md › Opening, line 9 (Missing or wrong visual) | `index` |
| A3 | P1 | Start here/index.md › Lines 6–10 (Structure) | `Start here/index` |
| A4 | P1 | Start here/Install.md › Install the extension, lines 10–17 (Incomplete) | `Start here/Install` |
| A5 | P1 | Start here/Install.md › Install the extension, step 2 (Missing or wrong visual) | `Start here/Install` |
| A6 | P1 | Start here/Getting-started.md › Lines 6–11 (Incomplete) | `Start here/Your-first-template` |
| A7 | P1 | Start here/Getting-started.md › Paint a pixel, lines 17–22 (Reader context) | `Start here/Your-first-template` |
| A8 | P1 | Start here/Getting-started.md › Lines 13 and 20 (Missing or wrong visual) | `Start here/Your-first-template` |
| A9 | P1 | Start here/iPhone-and-iPad.md › Opening, line 6 (Incomplete) | `Start here/iPhone-and-iPad` |
| A10 | P2 | Start here/iPhone-and-iPad.md › Install with Userscripts, step 6 (Missing or wrong visual) | `Start here/iPhone-and-iPad` |
| A11 | P1 | Start here/Connect-to-a-server.md › Steps 2–4 (Missing or wrong visual) | `Start here/Join-your-groups-server` |
| A12 | P1 | Start here/Connect-to-a-server.md › Step 2 (Phrasing) | `Start here/Join-your-groups-server` |
| A13 | P1 | Start here/Connect-to-a-server.md › Opening and end of step 4 (Incomplete) | `Start here/Join-your-groups-server` |
| A14 | P1 | Use Caelestis/Wplace-panel.md › Opening and Edit layout, lines 8–45 (Missing or wrong visual) | `Paint/Arrange-your-controls` |
| A15 | P2 | Use Caelestis/Wplace-panel.md › Edit layout, line 33 (Phrasing) | `Paint/Arrange-your-controls` |
| A16 | P1 | Use Caelestis/Wplace-panel.md › Default layout, line 45, pending (Incomplete) | `Paint with a group/Friends` |
| A17 | P1 | Use Caelestis/Alliance-canvases.md › Opening and step 1 (Reader context) | `Paint/Paint-an-alliance-canvas` |
| A18 | P1 | Use Caelestis/Alliance-canvases.md › Steps 3–4 (Incomplete) | `Paint/Paint-an-alliance-canvas` |
| A19 | P2 | Use Caelestis/Dashboard.md › Opening, line 5 (Structure) | `Watch/Dashboard` |
| A20 | P1 | Use Caelestis/Dashboard.md › Find the artwork, steps 1–3 (Incomplete) | `Watch/Dashboard` |
| A21 | P2 | Use Caelestis/Dashboard.md › Find the artwork, lines 9–17 (Missing or wrong visual) | `Watch/Dashboard` |
| A22 | P2 | Use Caelestis/Dashboard.md › Read progress and pace, who (Phrasing) | `Watch/Dashboard` |
| A23 | P1 | Use Caelestis/Dashboard.md › Compare a timelapse and Find remaining colours, lines 22, 54–58 (Incomplete) | `Watch/Dashboard` |
| A24 | P1 | Use Caelestis/Dashboard.md › Connect the dashboard, line 66 (Incomplete) | `Watch/Dashboard` |
| A25 | P1 | Use Caelestis/Dashboard.md › Compare a timelapse, pending (Structure) | `Watch/World-timelapse` |
| A26 | P1 | Use Caelestis/Overlay-and-painting.md › Set up markers and Find remaining work, lines 13–27, 43–53 (Missing or | `Paint/Make-the-overlay-readable` |
| A27 | P1 | Use Caelestis/Overlay-and-painting.md › Find remaining work (Incomplete) | `Paint/Find-whats-left-to-paint` |
| A28 | P1 | Use Caelestis/Overlay-and-painting.md › Keyboard controls, line 71 (Incomplete) | `Paint/Find-whats-left-to-paint` |
| A29 | P2 | Use Caelestis/Overlay-and-painting.md › Hide surrounding art through Set a charges-full reminder, lines 55–67 | `Paint/Make-the-overlay-readable` |
| A30 | P1 | Use Caelestis/Progress-and-collaboration.md › Lines 7–93 (Structure) | `Paint with a group/Follow-progress` |
| A31 | P1 | Use Caelestis/Progress-and-collaboration.md › Read a template's progress, lines 9–15 (Reader context) | `Paint with a group/Follow-progress` |
| A32 | P1 | Use Caelestis/Progress-and-collaboration.md › Read a template's progress, pending (Incomplete) | `Paint with a group/Follow-progress` |
| A33 | P1 | Use Caelestis/Progress-and-collaboration.md › Warnings, line 37 (Incomplete) | `Lead a group/Manage-a-templates-history` |
| A34 | P1 | Use Caelestis/Progress-and-collaboration.md › Backfill, steps 2–3 (Missing or wrong visual) | `Lead a group/Manage-a-templates-history` |
| A35 | P1 | Use Caelestis/Progress-and-collaboration.md › Favourites, lines 54–56 (Incomplete) | `Paint with a group/See-other-painters-and-claim-areas` |
| A36 | P2 | Use Caelestis/Progress-and-collaboration.md › Nearby painters, line 62 (Inaccurate) | `Paint with a group/See-other-painters-and-claim-areas` |
| A37 | P1 | Use Caelestis/Progress-and-collaboration.md › Draw a region claim, lines 85–93 (Incomplete) | `Paint with a group/See-other-painters-and-claim-areas` |
| A38 | P1 | Use Caelestis/Settings-and-shortcuts.md › Sharing and painters, lines 38–55 (Reader context) | `Paint with a group/Control-what-you-share` |
| A39 | P1 | Use Caelestis/Settings-and-shortcuts.md › “Share where I am”, line 44, also `Progress-and-collaboration (Inacc` | `Paint with a group/Control-what-you-share` |
| A40 | P1 | Use Caelestis/Settings-and-shortcuts.md › Wplace appearance and performance, lines 73–77 (Incomplete) | `Reference/Settings-and-shortcuts` |
| A41 | P2 | Use Caelestis/Settings-and-shortcuts.md › Keyboard shortcuts, pending (Incomplete) | `Reference/Settings-and-shortcuts` |
| A42 | P1 | Use Caelestis/Template-studio.md › Prepare the image, step 5 (Structure) | `Paint/Prepare-an-image` |
| A43 | P1 | Use Caelestis/Template-studio.md › Prepare the image, step 2 (Incomplete) | `Paint/Prepare-an-image` |
| A44 | P2 | Use Caelestis/Template-studio.md › Adjust tones and dither, lines 42–55 (Reader context) | `Paint/Prepare-an-image` |
| A45 | P1 | Use Caelestis/Templates.md › Back up your library, lines 23–27, pending (Incomplete) | `Your templates/Export-back-up-or-move` |
| A46 | P1 | Use Caelestis/Templates.md › Back up, Capture and Export, lines 23–37, 61–62, pending (Structure) | `Your templates/Export-back-up-or-move` |
| A47 | P1 | Use Caelestis/Templates.md › Lines 13, 43, 66 and `Progress-and-collaboration (Missing or wrong visual)` | `Your templates/Organise-your-library` |
| A48 | P1 | Use Caelestis/Templates.md › Organise your library, line 45 (Incomplete) | `Your templates/Organise-your-library` |
| A49 | P1 | Use Caelestis/Templates.md › Move, replace or export and Manage shared artwork, lines 59–72 (Incomplete) | `Lead a group/Share-and-publish-artwork` |
| A50 | P2 | Use Caelestis/Territory-event-capture-lobbies.md › Draw your own wall, line 82 (Phrasing) | `Past events/Territory-event-capture-lobbies` |
| A51 | P2 | Use Caelestis/Territory-event-capture-lobbies.md › Host and choose a wall, lines 34, 38, 78 (Missing or wrong | `Past events/Territory-event-capture-lobbies` |
| A52 | P1 | Use Caelestis/Troubleshooting.md › An invite link does nothing, line 20 (Inaccurate) | `Reference/Troubleshooting` |
| A53 | P1 | Use Caelestis/Troubleshooting.md › Painters or claims are missing, lines 58–64 (Incomplete) | `Reference/Troubleshooting` |
| A54 | P2 | Use Caelestis/Troubleshooting.md › Dashboard, container and upgrade failures, lines 36–48, 66–83 (Structure) | `Run a server/Server-troubleshooting` |
| A55 | P1 | Run a server/index.md › Lines 8–12 (Structure) | `Run a server/index` |
| A56 | P1 | Run a server/Self-hosting.md › Choose a deployment, lines 16–17 (Incomplete) | `Run a server/Choose-a-deployment` |
| A57 | P1 | Run a server/Self-hosting.md › What you need and After installation, lines 23–41 (Reader context) | `Run a server/Let-your-group-reach-it` |
| A58 | P1 | Run a server/Self-hosting.md › Set up the dashboard, step 1, pending (Missing or wrong visual) | `Run a server/Set-up-your-server-for-a-group` |
| A59 | P1 | Run a server/Authentication-and-tokens.md › Revoke a token, line 37 (Incomplete) | `Lead a group/Invite-painters` |
| A60 | P1 | Run a server/Deploy-on-Cloudflare.md › Connect painters, lines 132–138 (Incomplete) | `Run a server/Set-up-your-server-for-a-group` |
| A61 | P1 | Run a server/Deployment-and-upgrades.md › Docker and Rollback, lines 15–36, 98–102 (Structure) | `Run a server/Update-safely` |
| A62 | P1 | Run a server/Event-servers.md › Enable event mode, step 3 (Inaccurate) | `Past events/Event-servers` |
| A63 | P1 | Run a server/Event-servers.md › Find linked accounts, lines 22–33 (Structure) | `Lead a group/Moderate-painters` |
| A64 | P1 | Run a server/Kubernetes-with-Helm.md › Opening and Create the Secrets, pending (Incomplete) | `Run a server/Kubernetes-with-Helm` |
| A65 | P2 | Run a server/Kubernetes-with-Helm.md › Get the chart, lines 7–17 (Incomplete) | `Run a server/Kubernetes-with-Helm` |
| A66 | P1 | Run a server/Storage-and-backups.md › Move between deployments, steps 3–5 (Incomplete) | `Run a server/Back-up-restore-and-move` |
| A67 | P1 | Run a server/Storage-and-backups.md › PostgreSQL through Restore, lines 110–151 (Incomplete) | `Run a server/Back-up-restore-and-move` |
| A68 | P1 | Run a server/Docker reference/Container-images.md › Pin a release, lines 33–40 (Structure) | `Run a server/Docker reference/Container-images` |
| A69 | P1 | Run a server/Docker reference/Docker-Compose-stacks.md › Test a stack over HTTPS, line 55 (Incomplete) | `Run a server/Let-your-group-reach-it` |
| A70 | P1 | Run a server/Docker reference/Docker-Compose-stacks.md › Common operations, line 65 (Inaccurate) | `Run a server/Docker reference/Docker-Compose-stacks` |
| A71 | P1 | Run a server/Docker reference/Docker-Compose-with-CNPG.md › Setup, lines 19–32 (Incomplete) | `Run a server/Docker reference/Docker-Compose-with-CNPG` |
| A72 | P1 | Run a server/Docker reference/Docker-Compose-with-CNPG.md › Failover and operations, lines 62–65 (Structure) | `Run a server/Docker reference/Docker-Compose-with-CNPG` |
| A73 | P1 | Run a server/Docker reference/Docker-Compose-with-PostgreSQL.md › Operations, lines 53–62 (Structure) | `Run a server/Docker reference/Docker-Compose-with-PostgreSQL` |
| A74 | P1 | Run a server/Docker reference/S3-object-storage.md › Local RustFS, line 40 (Incomplete) | `Run a server/Docker reference/S3-object-storage` |

## User stories

Every row of the three reports' user-story tables, and the page that must cover it. After the rewrite, each row must read "covered". Where two pages share a story, the first one leads and links the second.

### claude-fable-5-2

| # | Reader | Story | Page |
| --- | --- | --- | --- |
| FS1 | Painter | Install Caelestis on a desktop browser | `Start here/Install` |
| FS2 | Painter | Install on iPhone or iPad | `Start here/iPhone-and-iPad` |
| FS3 | Painter | Move from the userscript to the extension | `Start here/Install` |
| FS4 | Painter | Update Caelestis | `Start here/Keep-Caelestis-up-to-date` |
| FS5 | Painter | Place my image on Wplace | `Start here/Your-first-template` |
| FS6 | Painter | Paint my template: see what is left, pick a colour, paint only what is needed | `Paint/Find-whats-left-to-paint` |
| FS7 | Painter | Bring templates from Blue Marble or a ZIP | `Your templates/Bring-templates-in` |
| FS8 | Painter | Tidy my library: folders, tags, search, hide | `Your templates/Organise-your-library` |
| FS9 | Painter | Export or back up my templates, or send them to someone | `Your templates/Export-back-up-or-move` |
| FS10 | Painter | Make the overlay readable: marker styles, colours, hide art | `Paint/Make-the-overlay-readable` |
| FS11 | Painter | Rearrange or hide controls on the map | `Paint/Arrange-your-controls` |
| FS12 | Painter | Get told when my charges are full | `Paint/Charge-and-level-reminders` |
| FS13 | Painter | Keep a friends list | `Paint with a group/Friends` |
| FS14 | Painter | Paint an alliance HQ, avatar or banner | `Paint/Paint-an-alliance-canvas` |
| FS15 | Painter | Watch the whole canvas change over time | `Watch/World-timelapse` |
| FS16 | Member | Join my group's server | `Start here/Join-your-groups-server` |
| FS17 | Member | See what others are doing and not collide with them | `Paint with a group/See-other-painters-and-claim-areas` |
| FS18 | Member | See how a shared template is going and when it finishes | `Paint with a group/Follow-progress` |
| FS19 | Member | Control what I share | `Paint with a group/Control-what-you-share` |
| FS20 | Member | Follow progress from a browser, without Wplace | `Watch/Dashboard` |
| FS21 | Lead | Invite painters | `Lead a group/Invite-painters` |
| FS22 | Lead | Share a template with the group and publish it | `Lead a group/Share-and-publish-artwork` |
| FS23 | Lead | Update shared artwork | `Lead a group/Share-and-publish-artwork` |
| FS24 | Lead | Mark work finished, set dates, import old history | `Lead a group/Manage-a-templates-history` |
| FS25 | Lead | Moderate: ban a painter, find linked accounts | `Lead a group/Moderate-painters` |
| FS26 | Lead | Run a Territory capture | `Past events/Territory-event-capture-lobbies` (archived) |
| FS27 | Self-hoster | Choose how to deploy | `Run a server/Choose-a-deployment` |
| FS28 | Self-hoster | Run it with Docker and let my group reach it | `Run a server/Run-with-Docker`, then `Run a server/Let-your-group-reach-it` |
| FS29 | Self-hoster | Deploy on Cloudflare | `Run a server/Deploy-on-Cloudflare` |
| FS30 | Self-hoster | Deploy on Kubernetes | `Run a server/Kubernetes-with-Helm` |
| FS31 | Self-hoster | First hour as admin: connect, add art, publish, invite, brand | `Run a server/Set-up-your-server-for-a-group` |
| FS32 | Self-hoster | Update safely, back up, restore, move | `Run a server/Update-safely`, `Run a server/Back-up-restore-and-move` |
| FS33 | Anyone | Fix something that is not working | `Reference/Troubleshooting`, `Run a server/Server-troubleshooting` |

### gemini-4-neon

| # | Reader | Story | Page |
| --- | --- | --- | --- |
| NS1 | Solo painter | Install Caelestis on Chrome or Firefox | `Start here/Install` |
| NS2 | Solo painter | Install Caelestis on Safari (macOS) | `Start here/Install` |
| NS3 | Solo painter | Install Caelestis on iPhone or iPad | `Start here/iPhone-and-iPad` |
| NS4 | Solo painter | Move settings from the userscript to the extension | `Start here/Install` |
| NS5 | Solo painter | Turn an image into a template and place it on Wplace | `Start here/Your-first-template`, `Paint/Prepare-an-image` |
| NS6 | Solo painter | Import `.wplace`, Blue Marble, or ZIP batches | `Your templates/Bring-templates-in` |
| NS7 | Solo painter | Capture or snapshot existing canvas art to PNG/template | `Your templates/Bring-templates-in`, `Your templates/Export-back-up-or-move` |
| NS8 | Solo painter | Organise, filter, sort, and stack overlapping templates | `Your templates/Organise-your-library` |
| NS9 | Solo painter | Export a template or an entire folder as a ZIP | `Your templates/Export-back-up-or-move` |
| NS10 | Solo painter | Back up and restore my Local template library | `Your templates/Export-back-up-or-move` |
| NS11 | Solo painter | Style overlay pixels, markers, and colours while painting | `Paint/Make-the-overlay-readable` |
| NS12 | Solo painter | Customise map controls, panel rail, and profile menu (**Edit layout**) | `Paint/Arrange-your-controls` |
| NS13 | Solo painter | Estimate time to a Wplace level / set a charges-full reminder | `Paint/Charge-and-level-reminders` |
| NS14 | Solo painter | Place a template on an alliance HQ, avatar, or banner | `Paint/Paint-an-alliance-canvas` |
| NS15 | Solo painter | Keep a **Friends** list with notes, tags, CSV sync, and pixel-card shortcuts | `Paint with a group/Friends` |
| NS16 | Solo painter | Browse the archived world canvas timelapse (`archive.caelest.is`) | `Watch/World-timelapse` |
| NS17 | Group painter | Connect to a group's server (invite link or manual address + token) | `Start here/Join-your-groups-server` |
| NS18 | Group painter | Track shared progress, pace graphs, and when templates finish | `Paint with a group/Follow-progress` |
| NS19 | Group painter | See nearby painters, share my viewport, and claim regions | `Paint with a group/See-other-painters-and-claim-areas`, `Paint with a group/Control-what-you-share` |
| NS20 | Group painter | Browse shared templates, timelapses, and stats on the web dashboard | `Watch/Dashboard` |
| NS21 | Group painter | Join or host a Territory Weekend capture lobby | `Past events/Territory-event-capture-lobbies` (archived) |
| NS22 | Group lead / admin | Manage shared templates (publish, replace, resize, move, progress dates, Finished/Frozen) | `Lead a group/Share-and-publish-artwork`, `Lead a group/Manage-a-templates-history` |
| NS23 | Group lead / admin | Backfill template or folder history from Eralyon | `Lead a group/Manage-a-templates-history` |
| NS24 | Group lead / admin | Create and revoke access tokens / invite links | `Lead a group/Invite-painters` |
| NS25 | Group lead / admin | Customise server name, branding, home copy, and Discord link | `Run a server/Set-up-your-server-for-a-group` |
| NS26 | Group lead / admin | Moderate painters (ban/unban and inspect **Linked accounts**) | `Lead a group/Moderate-painters` |
| NS27 | Self-hoster | Deploy with Docker Compose (SQLite, PostgreSQL, CNPG, S3/RustFS) | `Run a server/Run-with-Docker`, `Run a server/Docker reference/` |
| NS28 | Self-hoster | Deploy on Cloudflare Workers | `Run a server/Deploy-on-Cloudflare` |
| NS29 | Self-hoster | Deploy on Kubernetes with Helm | `Run a server/Kubernetes-with-Helm` |
| NS30 | Self-hoster | Back up, upgrade, roll back, or migrate a server with server archives | `Run a server/Back-up-restore-and-move`, `Run a server/Update-safely` |

### gpt-6.3-astra

| # | Story | Page |
| --- | --- | --- |
| AS1 | Install the extension or userscript on desktop | `Start here/Install` |
| AS2 | Install on Android or enable the Safari app on iPhone or iPad | `Start here/Install`, `Start here/iPhone-and-iPad` |
| AS3 | Move my settings between installations | `Start here/Install` |
| AS4 | Place a photo and submit my first pixel | `Start here/Your-first-template` |
| AS5 | Crop, resize and limit an image to colours I own | `Paint/Prepare-an-image` |
| AS6 | Bring positioned artwork from Blue Marble or Wplace | `Your templates/Bring-templates-in` |
| AS7 | Move or revise shared art without losing work | `Lead a group/Share-and-publish-artwork` |
| AS8 | Capture a piece of the world map as a template | `Your templates/Bring-templates-in` |
| AS9 | Export a whole folder as individual files | `Your templates/Export-back-up-or-move` |
| AS10 | Transfer my library to a second browser | `Your templates/Export-back-up-or-move` |
| AS11 | Make a hard-to-see overlay legible and find unfinished pixels | `Paint/Make-the-overlay-readable`, `Paint/Find-whats-left-to-paint` |
| AS12 | Arrange controls and save a layout | `Paint/Arrange-your-controls` |
| AS13 | Estimate when my charges refill or I reach a level | `Paint/Charge-and-level-reminders` |
| AS14 | Paint an alliance banner, avatar or HQ | `Paint/Paint-an-alliance-canvas` |
| AS15 | Join an existing server and find my group's work | `Start here/Join-your-groups-server` |
| AS16 | Publish artwork and verify another member can paint it | `Lead a group/Share-and-publish-artwork`, `Lead a group/Invite-painters` |
| AS17 | Decide what others see about me | `Paint with a group/Control-what-you-share` |
| AS18 | Find a teammate and reserve an area | `Paint with a group/See-other-painters-and-claim-areas` |
| AS19 | Assign a template to a painter and take them off it | `Paint with a group/See-other-painters-and-claim-areas` |
| AS20 | Save friends and find their last shared pixel | `Paint with a group/Friends` |
| AS21 | Check progress and compare contributions with observed paint | `Watch/Dashboard`, `Paint with a group/Follow-progress` |
| AS22 | Plan work from a calendar of finish dates | `Paint with a group/Follow-progress` |
| AS23 | Import older history, finish a piece or investigate damage | `Lead a group/Manage-a-templates-history` |
| AS24 | Watch a shared template's timelapse | `Watch/Dashboard` |
| AS25 | Watch or export an arbitrary area of the world | `Watch/World-timelapse` |
| AS26 | Moderate a regular server | `Lead a group/Moderate-painters` |
| AS27 | Join or host Territory Weekend | `Past events/Territory-event-capture-lobbies`, `Past events/Event-servers` (archived) |
| AS28 | Diagnose an absent control, connection or claim | `Reference/Troubleshooting` |
| AS29 | Run a local Docker server and open the dashboard | `Run a server/Run-with-Docker` |
| AS30 | Open my server to a group over HTTPS | `Run a server/Let-your-group-reach-it` |
| AS31 | Issue, replace and revoke credentials | `Lead a group/Invite-painters`, `Run a server/Set-up-your-server-for-a-group` |
| AS32 | Deploy on Cloudflare | `Run a server/Deploy-on-Cloudflare` |
| AS33 | Deploy with Helm | `Run a server/Kubernetes-with-Helm` |
| AS34 | Choose database and object storage | `Run a server/Choose-a-deployment`, `Run a server/Docker reference/Docker-Compose-stacks` |
| AS35 | Upgrade or roll back without losing history | `Run a server/Update-safely` |
| AS36 | Move installations or prove a restore works | `Run a server/Back-up-restore-and-move` |

## Added in the move

A script compared every non-blank line of the old vault with the new one, ignoring link targets. Each old line appears on the new pages exactly as often as before. The only text not taken from the old vault:

- The frontmatter, the story and findings comments, and the two placeholder comments in `Settings-and-shortcuts.md`.
- Headings that give a moved block a home: **Export artwork** (`Export-back-up-or-move`), **What you need** and **Invite links need the public address** (`Let-your-group-reach-it`), **The dashboard says it cannot reach the server** (`Server-troubleshooting`, the same heading as the painter page's), and **Privacy and sharing** and **Other painters** now exist on both `Control-what-you-share` and `Settings-and-shortcuts`.
- The table header `| Action | When to use it |` on `Export-back-up-or-move` and `Share-and-publish-artwork`, whose rows came out of one table on the old Templates page.
- **Ban a painter** and **Find linked accounts** moved up from `###` to `##` on `Moderate-painters`, since their parent section stayed behind.

## Dropped

Nothing. Every paragraph, table, list and image reference of the old vault is on a new page.

## Placement calls the plan left open

- **Measure a distance** and **Tile borders** have no story in the plan. They sit on `Make-the-overlay-readable`, beside the other map tools.
- The **panel tour** (the Local, Reload tiles, Pop out menu table) has no story either. It stays at the top of `Arrange-your-controls`, the successor of the Wplace panel page.
- **Favourites** sits on `See-other-painters-and-claim-areas`: astra (A35) treats a favourite as a claim on a whole template, which leads assign to painters.
- The deployer's token settings (**Bootstrap administrator token**, **Dashboard read token**, **Open access**) have no story. They moved off the lead's `Invite-painters` page to `Set-up-your-server-for-a-group`, as F-AT2 asks.
- The iPhone page's **Charges-full notifications** moved to `Charge-and-level-reminders`, and its **Update the userscript** to `Keep-Caelestis-up-to-date`.
- `Development/` now sorts after the new sections (`order: 9`).
