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
- [x] Export Local templates, or one server's environment, to a single file.
- [x] Restoring in a fresh profile reproduces folder tree (empty folders too), templates,
      placement, pixels.
- [x] Restoring never overwrites: templates arrive as new templates; same-named folders in the
      same place are reused, as archive import already does.
- [x] Format is versioned and size-bounded; malformed files fail with a clear error.
- [x] Typecheck, lint and tests pass; tests cover round trip and malformed input.
- [x] Screenshot of the entry points in the PR body.

## TODOs
- [x] ZIP writer beside the reader (`templates/zip.ts`).
- [x] Backup manifest: write and parse, versioned and bounded (`templates/backup.ts`).
- [x] Archive import reads the manifest: real folder names, empty folders, template settings.
- [x] Admission creates empty folders and applies visibility/appearance in Local.
- [x] Export: gather Local or one server's environment into a backup file.
- [x] Root menu entries: Back up, Restore backup.
- [x] Tests: round trip Local, malformed manifest.
- [x] Changeset, docs, browser QA, PR.

## Notes
- Scope is the canvas the tree shows (world, or the open alliance canvas), as the tree does.
- Server templates' per-browser visibility/appearance are the restorer's own; a server restore
  recreates folders, templates, placement and pixels.
- Browser QA (Chromium, fresh profile): Restore backup rebuilt a seed library (nested,
  hidden and empty folders, a name with `/`); Back up then wrote a ZIP that `unzip -t` accepts,
  with the same manifest and artwork hashes as the seed.
- Not exercised in a browser: a server environment's backup (no server in the QA profile).
