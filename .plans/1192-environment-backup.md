# #1192 Back up the whole template library and send it to other players

## Summary
A painter backs up one environment to a single file: the whole Local templates library, or
everything one server holds. Restoring the file in another browser brings that environment back
as it was: folders (empty ones too), templates, placement, pixels, and each Local template's
visibility and appearance.

The backup is a ZIP archive the existing archive import already reads: each template is a
`.wplace` file with its Caelestis block, in directories that follow its folders, plus a versioned
`caelestis-backup.json` manifest that carries what directories cannot: exact folder names,
empty folders, and per-template settings. Other data (friends, #1193) can join the manifest
later under its own key.

## Acceptance criteria
- [ ] Export Local templates, or one server's environment, to a single file.
- [ ] Restoring in a fresh profile reproduces folder tree (empty folders too), templates,
      placement, pixels.
- [ ] Restoring never overwrites: templates arrive as new templates; same-named folders in the
      same place are reused, as archive import already does.
- [ ] Format is versioned and size-bounded; malformed files fail with a clear error.
- [ ] Typecheck, lint and tests pass; tests cover round trip and malformed input.
- [ ] Screenshot of the entry points in the PR body.

## TODOs
- [ ] ZIP writer beside the reader (`templates/zip.ts`).
- [ ] Backup manifest: write and parse, versioned and bounded (`templates/backup.ts`).
- [ ] Archive import reads the manifest: real folder names, empty folders, template settings.
- [ ] Admission creates empty folders and applies visibility/appearance in Local.
- [ ] Export: gather Local or one server's environment into a backup file.
- [ ] Root menu entries: Back up, Restore backup.
- [ ] Tests: round trip Local, malformed manifest.
- [ ] Changeset, docs, browser QA, PR.

## Notes
- Scope is the canvas the tree shows (world, or the open alliance canvas), as the tree does.
- Server templates' per-browser visibility/appearance are the restorer's own; a server restore
  recreates folders, templates, placement and pixels.
