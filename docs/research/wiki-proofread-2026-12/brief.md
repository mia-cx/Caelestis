# Wiki proofread brief

You are a subagent. Don't run memo. Read-only review: do not edit, commit, or push anything. Write only your report file.

## Goal

The Caelestis user wiki (`apps/docs/vault/`, published at https://caelest.is/docs) is out of date. The owner wants it rewritten as user stories: each page helps a reader accomplish a task ("I want to place my artwork on Wplace", "I want my alliance to share progress"). How the code works internally does not belong in it, except where a self-hoster must know it to run a server.

Your review feeds a rewrite plan. Two other models review the same pages independently, so report what you find, not what you assume others will catch.

## What Caelestis is

A browser extension and userscript (`apps/userscript`, also shipped as a Safari app in `apps/safari`) that places image templates over the Wplace map, plus an optional server: a backend (`apps/backend`) for shared templates, progress and collaboration, and a web dashboard (`apps/frontend`). Readers are, roughly:

- Painters who install the extension and paint a template alone.
- Members of a group that runs a server and shares templates.
- Group leads and admins who manage tokens, templates and events.
- Self-hosters who deploy the backend and frontend.

## Scope

Every `.md` file under `apps/docs/vault/` except `Development/` (contributor docs; skim them only for the screenshot rules). The images live in `apps/docs/vault/images/`; you can open PNGs to check what they show.

Ground truth is the current code on this branch and the release notes: `apps/*/CHANGELOG.md` and pending `.changeset/*.md`. `git log --since=2026-10-01 -- apps/userscript apps/frontend apps/backend` shows what shipped recently. `apps/docs/vault/Development/Documentation-screenshots.md` holds the house rules for screenshots. `DIRECTION.md` at the repo root states product decisions.

## Flag

1. **Inaccurate**: a claim the code or release notes contradict, including labels, menu paths, defaults, limits, dates, and links that no longer resolve. Cite the code (`path:line`) or changelog entry that proves it.
2. **Incomplete**: a shipped, user-visible feature or task with no page or no steps; a page that stops before the reader reaches their goal; a missing prerequisite. Name the feature and where it lives in the code.
3. **Phrasing**: unclear, ambiguous, jargon-heavy, or wordy sentences. Quote the sentence and give a better one.
4. **Reader context**: text that assumes knowledge this page's reader lacks (an undefined term, an internal name, an implementation detail a painter doesn't need), or explains what the reader already knows. Say which reader the page serves and what they lack.
5. **Missing or wrong visual**: a step where a screenshot, annotated image, short GIF or diagram would replace a paragraph, or an existing image that is stale, unrelated to the step beside it, or breaks the screenshot rules. Describe exactly what the capture should show.
6. **Structure**: a page that isn't organised around a task, tasks split across pages that belong together, content in the wrong section, dead or duplicate pages.

## Report

Write your report to `docs/research/wiki-proofread-2026-12/<your-model-id>.md` (for example `gpt-6.3-astra.md`). Shape:

1. **Verdict**: three to five sentences on the wiki's overall state.
2. **User stories**: a table of the tasks readers come to do, each marked covered, partly covered (where it breaks), or missing.
3. **Findings**, grouped by page in vault order. Each finding: category (from the list above), severity (`P0` wrong or blocks the task, `P1` hurts most readers, `P2` polish), the location (file and heading or quoted text), the problem, the evidence, and the fix.
4. **Missing visuals**: one consolidated list, highest value first, each with page, step, and what the capture shows.

Your last chat message: the report path and your finding counts by severity.
