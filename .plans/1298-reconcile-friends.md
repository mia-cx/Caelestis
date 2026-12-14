# #1298 Reconcile friends across devices with stamped changes, and mark unsynced friends

## Summary

Friends sync per key, last writer wins, with no record of when a change happened. A device that
holds back an over-budget edit can bring a friend back after another device removed them. Port
Spaar's state-based merge: stamp each field group with a hybrid logical clock, keep removals as
stamped tombstones, merge per group. Each device keeps its own copy of every friend, so a write
that loses at the sync layer is merged back. Friends whose synced key doesn't hold this device's
copy show "Not synced" in the friends menu.

## Acceptance criteria

- [x] A removal on device B beats an older held-back edit on device A; A drops the friend.
- [x] Edits to different fields of one friend on two devices both survive.
- [x] Merging the same change twice, late, or out of order gives the same list.
- [x] Existing unstamped friends migrate without loss.
- [x] Tombstones are bounded (30 days, never larger than the friend they replace).
- [x] Friends kept only on this device show "Not synced" in the friends menu.
- [x] Sync budget rules from #1294 still hold.

## TODOs

- [x] Stamped entries, merge, tombstones and device copy in `friends.ts`, with tests over simulated devices.
- [x] "Not synced" mark in the friends menu.
- [x] Changeset.
- [x] Typecheck, lint, tests; browser QA of the mark.

## Notes

- Stamps are one number, ms since 2026 bumped past every stamp seen, so they cost a few bytes in
  the stored tuple; ties break on the value, so no device id is needed.
- One stamp per save. A removal drops every group stamped before it, so tombstones stay small; a
  re-add rewrites every group, so dropping them never changes what any device shows.
