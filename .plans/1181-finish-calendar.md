# #1181 Show a calendar of each template's estimated finish

## Summary
A Finish calendar control opens its own month calendar menu. Each published server template on the
world with a completion estimate is an event at the moment its pace reaches the finish, using the
panel's own estimate and pace window. Selecting an event flies to the template.

## Acceptance criteria
- [x] Calendar control opens its own menu; the main Caelestis menu is unchanged.
- [x] Server templates with a completion estimate show as events at the estimated finish; the estimate matches the panel's.
- [x] Month navigation and keyboard navigation work; fits at 390 px.
- [x] Typecheck, lint, tests pass; tests cover which templates appear on which dates.
- [x] Screenshots (desktop + 390 px) in the PR body.

## TODOs
- [x] Extract the panel's completion estimate into `packages/ui/src/progress/history/completion-pace.ts`; the panel uses it.
- [x] Finish calendar menu component, model and element in `@caelestis/ui`, with a component test.
- [x] Userscript: finish events from server history (with test), menu host, feature switch, layout item and rail toggle.
- [x] Changeset, CONTEXT.md term, full checks, browser QA and screenshots.

## Notes
- Finished templates with a recorded `finishedAt` show on that date as finished; finished ones without it don't appear.
- Published world templates only: unpublished drafts stay out, as in every rollup.
- The pace window is the one the panel uses (`caelestis.pace-window`).
- Browser QA: local Node backend (SQLite) seeded with ten days of tile observations through
  `seedTileObservation`; Chromium launched with `--disable-features=LocalNetworkAccessChecks` so
  wplace.live can reach `127.0.0.1`. The panel said "~16 d" where the calendar put the same
  template 393 h out; once the template's pixels loaded, both moved to Dec 17 together.
- `pnpm test` at 50% concurrency timed out three unrelated userscript tests under load; the
  userscript suite alone passes 739/739.
