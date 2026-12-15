# Usage wiki rewrite plan

Sources, each an independent review of `apps/docs/vault/` at `56ebe365`:

- [claude-fable-5-2.md](claude-fable-5-2.md): 111 findings (7 P0, 58 P1, 46 P2)
- [gpt-6.3-astra.md](gpt-6.3-astra.md): 102 findings (28 P0, 61 P1, 13 P2)
- [gemini-4-neon.md](gemini-4-neon.md): 97 findings (11 P0, 56 P1, 30 P2)

Finding ids such as F-CS1 refer to the fable report, numbers such as N62 to the neon report. Astra's findings are cited by page and heading.

## What is wrong

1. **Navigation is out of date.** The 10 December release (userscript 1.17.0) turned Settings into nested pages and moved the Caelestis button. Every page that names a Settings path, the server connection flow and the token pages now send readers to controls that aren't there. Both reviewers rate this P0.
2. **Pages follow the interface, not tasks.** Each real task spans two to four pages, and three pages mix painters, members and admins. "Share a template with my group" never appears as one procedure: no setup flow tells the lead to **Publish**.
3. **Screenshots are stale.** None is newer than 6 December. About 40 show the October panel, the desktop install step uses an iPhone capture, and nine images are unused.
4. **Shipped or pending features are missing.** All three reviewers found Friends, Finish calendar, folder ZIP export, the world timelapse (archive.caelest.is), Safari on Mac, and overlapping templates (only the top one draws and counts). Also missing: Android, how to update, the Diamond marker preset, the **Lifecycle** filter name, the panel's Favourites and Painters drawers, and several Settings controls (Visible marker limit, Dark theme, Tile borders, Features).
5. **The Territory Weekend pages are stale.** They and three cross-references describe an event that ended on 30 November.
6. **Server guides have gaps that block or endanger a deploy.**
   - Confirmed by astra and neon: Cloudflare setup omits the required `SOCIAL_REFRESH` queue. The Helm pages omit the SQLite and filesystem option. The archive CLI build command misses its dependencies.
   - Astra only, so verify before fixing: the Helm example enables public ingress. Upgrades from MariaDB give no export step since backend 2.0.0 dropped MariaDB. Several update and backup blocks restart the stack before the backup. An invite created on `localhost` points members at their own machines.
   - **Edit server details** now sits in the server's ⋮ menu, not on its row (neon N62, astra).

## New structure

One page per user story, grouped by reader. Settings and shortcuts stays as the single reference page. Moved pages keep redirects so old links work.

| Section | Pages |
| --- | --- |
| **Start here** | Install (desktop, Android, Safari on Mac) · iPhone and iPad · Your first template (create, place, paint one pixel) · Join your group's server · Keep Caelestis up to date |
| **Paint** | Find what's left to paint (core loop) · Make the overlay readable (markers) · Prepare an image (studio, led by outcomes) · Paint an alliance canvas · Arrange your controls · Charge and level reminders |
| **Your templates** | Bring templates in · Organise your library · Export, back up or move to another browser |
| **Paint with a group** | Follow progress (incl. Finish calendar, overlapping templates) · See other painters and claim areas · Friends · Control what you share |
| **Lead a group** | Share and publish artwork · Invite painters · Manage a template's history (dates, Finished/Frozen, backfill, alerts) · Moderate (bans and linked accounts) |
| **Watch** | Dashboard · World timelapse |
| **Run a server** | Choose a deployment · Docker · Cloudflare · Kubernetes · Set up your server for a group · Let your group reach it · Update safely (the only page with update commands) · Back up, restore and move · Server troubleshooting · Docker reference |
| **Reference** | Settings and shortcuts · Glossary (rail, draft, charges, tile, claim) · Troubleshooting (painters) |

**Past events** sits outside the main navigation: `Territory-event-capture-lobbies.md` and `Event-servers.md` move there as archived pages, marked with the event dates, because their features may return in later events. Main pages don't link to them.

## Phases

1. **Accuracy pass, one PR.** Fix every P0 in place, before restructuring, so the live wiki stops misleading readers now:
   - Settings paths.
   - **Fly to**.
   - The studio replacement size.
   - The connection and token steps.
   - The three-dot display button.
   - iPhone and iPad, and Safari on Mac: say the app is in TestFlight and not yet public, and remove the join link.
   - The Territory pages: move both under **Past events**, outside the navigation, and drop the three cross-references.
   - The server-guide P0s from item 6, each checked against the code first.
   - The paint-report privacy statement (F-SS5) and the linked-accounts "no Wplace ID is stored" claim. Check both against the code. If the code differs from the UI text, that's a bug to fix, not a docs edit.
2. **Restructure and rewrite.** Build the structure above, folding in the P1 and P2 findings page by page. Opus writes, and an independent review checks it against the same brief. User stories from both reports serve as acceptance criteria: each must read "covered".
3. **New pages.** Friends, Finish calendar, folder export, world timelapse, updating, moderation, "Set up your server for a group", painter troubleshooting additions (F-TR4), glossary.
4. **One capture session.** Capture after the text settles, in one UI style, from an isolated demo server, following `Development/Documentation-screenshots.md`. Wplace runs only in the debug Chromium on the Mac. A Wplace account must be signed in there for the painting captures. Delete the unused images. Highest value first:
   1. Desktop moon beside Favorite places.
   2. Connect to a server, four steps.
   3. Publish and invite as an admin, with the member's view.
   4. Your first template: the **Create from image** menu, then a pixel-zoom capture with markers, the selected colour and its count.
   5. Edit layout: a GIF of five seconds or less, plus the bar.
   6. Marker kinds, annotated on one patch of map; the same marker at two zoom levels.
   7. iPhone app setup: app screen, Safari permission, moon.
   8. Template rows and the **New template** menu.
   9. Settings top level, Privacy and sharing, Other painters.
   10. Progress graph, Pace window, backfill calendar.
   11. Claims, assigning a painter, the painter menu.
   12. Friends and Finish calendar.
   13. Dashboard recaptures plus the Leaderboard.
   14. A diagram: browser → HTTPS proxy → frontend → backend, marking `ORIGIN` and WebSocket forwarding.

## Decisions for the owner

1. **iPhone distribution:** decided. The Caelestis app for iPhone, iPad and Safari on Mac is in TestFlight, not yet public. The wiki says so and links no join page. The Userscripts route stays the way to paint on iPhone today. The owner adds the public TestFlight link once it opens.
