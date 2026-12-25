# Caelestis

Caelestis helps Wplace painters create, host, place, and maintain templates together.
The backend owns template status, telemetry, and alarms. The dashboard and installed clients consume that shared state.

## Release direction

The v1 implementation is complete, including the Ditherette-powered template studio.
The frontend and backend run 1.0.0, and the userscript 1.0.0 release is published.
The browser extension shares the userscript's source and version.
The docs site deploys with the release and stays unversioned.
caelest.is is the product site (`apps/web`): it tells newcomers what Caelestis does, links the store listings, and holds the legal policies. It deploys last in a release that changes it, unversioned like the docs. The official dashboard lives at caelest.is/frontend and the docs at caelest.is/docs, so search ranking builds on one host; the old dashboard paths and docs.caelest.is redirect there.
Staging follows `main` at staging.caelest.is, with the same layout as production on its own D1 database and R2 bucket.

The v1 map closed when Mia merged release pull request #768.
The release workflow publishes the installers, deploys the server apps, and posts the configured announcements.

## Next scope

The v1.x milestone holds extension store publication, localisation, reported client bugs, tile monitoring, and peer sharding.
Interface text lives in one Paraglide catalog per app, `packages/i18n/messages/<app>/{locale}.json`, in Wplace's twelve languages and Dutch. Text from `packages/ui`, and any message more than one app uses, sits in the userscript's catalog, so each message is translated once. Painters translate each app as its own project at [translate.caelest.is](https://translate.caelest.is), which runs [Glossa](https://github.com/mia-cx/glossa), a community translation site on Cloudflare that opens pull requests with approved translations; no painter needs a GitHub account. The userscript follows the language Wplace shows, or Dutch when the browser prefers it and the painter chose no language in Wplace, and the other apps follow the browser. An app switches a language on only once its own catalog holds a message in it, so a page never declares a language it doesn't speak. Each sentence is one message, with placeholders for its links and control names, so translators can reorder them. Translators see each message in screenshots of where it appears: on pushes to `main` that touch the interface, CI renders the userscript, dashboard, museum and site with every message marked, and uploads the screenshots to Glossa. Each screenshot comes with a static render of the page, which Glossa shows with the translator's draft in place, so they see whether their text fits. None of Caelestis's apps carry Glossa code. Coverage grows by adding surfaces under `apps/<app>/context/`.
Safari gets the same extension build through the Xcode wrapper in `apps/safari`, for macOS, iOS, and iPadOS; Safari 27 runs its page-world content script unchanged.
The v2 milestone holds personal authentication, campaign coordination, and server federation.

caelest.is/tools lists the tools a painter can use without the extension: the archive, template making (Ditherette, Aseprite and the Wplace palettes), and finish-time and level calculators. Tools that live elsewhere are linked, never mirrored.

**Wplace Museum** lets painters replay the map or compare two moments at the same place. The introduction at `/about` demonstrates the comparison in Kyoto and leads into the player at `/`. It lives at [wplace.museum](https://wplace.museum/), and older archive links keep working. Its [data host](tools/wplace-archive/README.md#museum-cdn) shares the archive bucket with `cdn.caelest.is`.

The museum is not for profit and carries no ads or paid sponsor placements, because Wplace's terms prohibit scraping the canvas for commercial purposes. GitHub Sponsors helps cover its hosting costs.

Eralyon history includes Hugi-R's daily snapshots through December 10, 2026, when the museum's own recording takes over. For earlier dates, merge Samuel Scheit, Snowpity and murolem via bczhc by tile, preserving when each image was seen and who collected it. The [insertion study](tools/wplace-archive/docs/research/history-insertion.md) compares ways to reuse the existing archive.

Across all recordings, a tile stays blank before its first recorded version. Zooming out, sharing a link or downloading a replay should preserve that timing.

The archive also runs at `wplace.caelest.is` so painters can switch between Wplace and the archive by changing the domain or using the same button on both maps.

Caelestis servers [store no canvas images](https://github.com/mia-cx/Caelestis/issues/1315); the museum's archive holds them. The dashboard's timelapse is the embedded museum player, controlled by the pace and progress graph and carrying the template overlay. A shared template link previews with a timelapse card the museum draws on request; servers draw no previews themselves. Backfill and progress recounts read the museum's archive, and template cards and the first progress of new artwork read Wplace. Progress, pace, paint events, contributions and repairs come from what painters report: a server compares each tile with the artwork, keeps the counts and the mismatch mask, and drops the picture. No setting keeps storing. Images from before the switch stay, as the only detailed record from before December 10, 2026. Canvases other than Wplace's main map get no timelapse.

Shared replays show streets by default. The player, previews and animated downloads credit Wplace for the canvas. Anything showing streets credits both Wplace and the map providers. Downloads put timestamps and credits below the artwork so every selected pixel stays visible. Still downloads without streets omit the banner so painters can reuse the whole image as an overlay. Historic replays credit Wplace Daily Archives by Hugi-R in accompanying text.

Marketing articles are Markdown notes in `apps/web/content/`, a Svartz vault mounted at caelest.is's root. Each note is a page at `/<name>/`, written to the Earshot course's decision-page rules (`apps/web/content/README.md`).
Product demos use the live interface and real data. The archive page at `/archive/` uses the same embedded player as shared replays. The author chooses the view and time range. Viewers control playback and theme. Search, map navigation and export belong in the full archive. Any screenshots of product controls come from the working product.
Search and AI answers: caelest.is is crawlable and indexable; painters comparing Wplace overlays find comparisons that leave Caelestis out. Growth comes from decision pages on caelest.is and from the third-party comparisons, paced one page a week ([audit and plan](docs/research/seo-2026-12.md)).

GitHub maps and milestones are the delivery record.
Use the v1 map for settled decisions and the extension map for store-release requirements.

- [v1 map](https://github.com/mia-cx/Caelestis/issues/1)
- [Extension map](https://github.com/mia-cx/Caelestis/issues/685)
- [Milestones](https://github.com/mia-cx/Caelestis/milestones)

## Event servers

An event server (`EVENT_SERVER`) coordinates a Wplace event apart from caelest.is.
Every painter sees every team's viewports and drafts; capture lobbies route by the team each session reports. Claims are off, and no token is bound to a team.
Anyone who can write opens and hosts capture lobbies, any number per team, with no size cap.
A locked wall is cut into legs: evenly across every painter, or into full legs with the rest kept in reserve. Up to half a lobby guards the anchors.
Each wall end reaches into the team's own territory, 3 px unless the host sets an anchor inset from 0 to 10, so a cut at an anchor is that painter's to repaint rather than a detached wall. Plans pay for the inset out of the wall's budget.
A drawn wall may touch the team's territory at one end only: it paints outward from that anchor leg by leg, with one recess and every guard there, and locks as a `spur` that older tabs and servers leave unpainted rather than misread. A tab that predates spurs never holds a place in a lobby with a spur locked in: a Lock in that would give it one moves it to watching instead and locks nothing, so the host locks in again for who is left. **Remove wall** drops a drawn wall only in the host's tab, in the editor or on its proposal row before Lock in, and never unlocks; a locked wall goes back through **Cancel proposed shape** first, because the server doesn't acknowledge locks.
A lobby place belongs to a painter in one browser: a reconnect or new tab from that browser takes it back, and nobody else can.
The host may lock in any wall, however few painters the lobby holds: what the legs leave uncut is anyone's with a slot to draft before Start countdown opens. Only Lock in hands out legs. Late joiners wait, and the host or an admin switches a waiting painter into a place, so nobody else's leg or draft moves. Each seat counts its handovers, and the server drops reports from an earlier seat.
Legs coordinate, they don't enforce: Start countdown opens once every wall pixel is drafted by anyone with a slot, a place left empty included. Reserves and waiting painters don't count, since they have no slot to submit at. Wait for Ready, off by default, also waits for every painter who has the button.
A host can also start without a shape, for moves the planner doesn't make, such as a slide. The host's tab groups painters by how many drafts lie between theirs and the territory, flood-fill style, and the server stores each member's step. The start names its lobby and cut, so it never lands elsewhere. A tab that predates steps would count down to the wrong slot, so it never holds a place in such a countdown: the first press moves those tabs to watching, and the host presses again to group the rest.
Painters can watch a lobby without counting in it. The host or an admin can kick, move to watching, hand over host, or switch in a waiting painter, all by the leave rules; an admin can take host.
Hosts plan walls for Max capture, Balanced or Safe, or draw their own. Safe ties the far side back with pillars and is only offered when the worst single cut keeps a quarter of the claim.
A tab lists lobbies from every connected event server and counts down to one slot at a time across them.
Painters click Paint themselves at their slot. Caelestis never clicks it for them: a slot-timed automatic click is an unfair edge, whatever Pawtect records.
A painter whose 1.8.13-or-older tab still clicks Paint for them is closed out of the server, told only "server mismatch", until they connect on 1.8.14 or later. The lockout holds that browser and that painter ID, so reconnecting the server changes nothing; since the ID is the client's own claim, naming someone else's can at most make them update.
Lobbies plan for up to 64 painters, as event servers advertise (`capturePainters`), and a drawn wall may run to 8,192 pixels for whoever is in the lobby to carry. Userscript 1.9.1 and older can't read a lobby past 16 painters or 960 wall pixels and would drop every lobby over it, so the server sends those tabs only narrower lobbies and keeps them out of places in wider ones.
A painter in a lobby shares presence with that lobby's server alone. A private lobby is hidden from the list, joined by a code the server makes, and its members' viewports and drafts reach only each other; a public lobby's members stay visible to everyone.
An administrator bans a painter from the event (that season's canvas) or from the whole server, by Wplace account and browser. Administrator tokens are never banned, and no token is revoked, since tokens are shared.
Event servers count unique painters by a salted hash. For moderation, every server records which Wplace accounts connect from which browser and network: a keyed hash of the IP, never the IP itself, plus the browser's own headers, kept 30 days and shown only to administrators.
A refused territory paint keeps its draft for a re-tap. The event's Paint panel always has Erase, because Wplace's eraser shortcut records no Pawtect flag.

## Boundaries

Self-hosted servers run on Node with SQLite or PostgreSQL. Docker Compose and the Helm chart offer both: the chart runs SQLite and filesystem storage on a persistent volume, or PostgreSQL and S3. Every supported platform multiplies the code to maintain and the release proof. Caelestis ships no Bun image, because Bun isn't faster for most of the server's CPU time, and no MariaDB adapter, because fewer database paradigms keep the codebase maintainable. MariaDB servers move by server archive.
Each release is proved once, on its release pull request, by pairwise stacks: every pair of database, object storage, and architecture runs together at least once, rather than the full cross product.
A release ships in a fixed order, skipping what it left unchanged: the userscript and extension stores, the backend, the frontend, the Safari apps, then the docs and product site. The userscript works against older backends, so it goes first. Request metrics accept any semver client version, so skipping an unchanged Worker never hides a client's version.
Caelestis is not on Greasy Fork, because its readable userscript is about 3.9 MB, over Greasy Fork's 2 MB limit, and Greasy Fork bans minified code and loaders that fetch the bulk of a script. The userscript installs from GitHub releases.
Ditherette remains a separate project consumed through its published npm/WASM interface.
Canvas observations determine progress. Paint reports provide contribution evidence.
A template update never rewrites earlier contribution counts. It only adds to them: each new version credits the pixels painters placed ahead of it to the original painter, day and time.
Wplace session cookies, CAPTCHA tokens, and raw request bodies stay outside Caelestis contracts.
