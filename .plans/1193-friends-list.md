# #1193 Keep a friends list of Wplace players

## Summary

Painters save Wplace players as friends, with a note and tags. The list lives in its own menu,
opened from its own edit layout control, and is a feature that can be switched off. Wplace's pixel
card shows a friend's note and tags and offers Add or Edit. Friends in the painter's own alliance
who share their last pixel get a button that flies the map there. The list syncs through browser
sync storage in the extension and imports and exports Mr. Wplace's Friends book CSV.

## Acceptance criteria

- [x] Add, edit and remove a friend with note and tags from the pixel card and from the friends menu.
- [x] The friends menu opens from its own edit layout control; the Caelestis panel has no friends page.
- [x] The list persists on reload, syncs through `storage.sync` within its size limits, and
      round-trips through Mr. Wplace's CSV.
- [x] Alliance friends with `showLastPixel` show a button that flies the map to their last pixel.
- [x] Typecheck, lint and tests pass; tests cover CSV round-trip and the synced share.
- [x] Screenshots of the friends menu and the pixel card in the PR body.

## TODOs

- [x] Extension storage keeps `caelestis.sync.` keys in `storage.sync` (test: routing and changes).
- [x] Friends store: one synced key per friend within its share of the sync budget, overflow kept
      on the device (test: share limits, reload round-trip, edits on two devices).
- [x] Mr. Wplace CSV import and export (test: table of round-trip and import cases).
- [x] Friends menu component and element in `@caelestis/ui`.
- [x] Friends control, menu host, feature switch and layout item in the userscript.
- [x] Pixel card: note, tags and Add/Edit from the painter Wplace already fetched.
- [x] Alliance last pixels from the member leaderboard, with Fly to.
- [x] Changeset, CONTEXT.md term, full checks, browser QA and screenshots.

## Notes

- Layout sync (#1202) is decided but not built: no code uses `storage.sync` yet. This builds the
  mechanism generically (`caelestis.sync.` key prefix) so layouts can join it.
- Mr. Wplace's CSV header: `id,name,equippedFlag,allianceId,allianceName,memo,tagColor,tagName`,
  with an older variant ending `,addedDate`. One colour tag per friend there; Caelestis keeps
  several plain tags and writes them comma-joined in `tagName`.
- Alliance member leaderboard (`GET /alliance/leaderboard/{period}`) answers an array of entries
  keyed by `userId`, with `lastLatitude` and `lastLongitude` when the member shares their last
  pixel (read from Wplace's client bundle, 2026-12-11).
- Validation: `pnpm lint` (2 pre-existing warnings outside this change), `pnpm turbo check` for
  userscript and ui, userscript tests 716 passed, ui tests 136 passed, `pnpm test:tooling` 47
  passed, release notes check passed, `pnpm build` for the userscript and extension.
- Browser QA on Chromium (CDP 9333, own profile), signed out: added, edited and removed friends from
  the pixel card and the menu, reload kept the list, CSV import merged, Fly to flew with the
  leaderboard fulfilled through CDP (signed-out Wplace answers 401).
- Not verified live: sync between two signed-in browsers; the routing is covered by a test.
