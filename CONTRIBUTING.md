# Contributing to Caelestis

Thank you for helping improve Caelestis. By participating, you agree to follow the
[Code of Conduct](CODE_OF_CONDUCT.md). Report vulnerabilities through the
[security process](SECURITY.md), not a public issue.

## Before you start

Search the issue tracker before opening a report. For a larger change, open an issue first so its
behavior and scope are clear. Keep each issue and pull request focused on one coherent change.

## Local setup

Caelestis requires Node.js 22.19 or newer. Corepack installs the pnpm version pinned in
`package.json`.

```sh
corepack enable
pnpm install
pnpm dev
```

`pnpm dev` starts the backend, frontend, and userscript tasks. Cloudflare credentials are optional
for local development. Use a package filter when you only need one app:

```sh
pnpm --filter @caelestis/frontend dev
```

## Checks

TypeScript packages use the native TypeScript 7 compiler. The Svelte packages also install
TypeScript 6 because `svelte-package` and Svelte transforms require its JavaScript compiler API.
Their `svelte-check --tsgo` commands use the TypeScript 7 alias `@typescript/native` for diagnostics.
Keep this [upstream-supported setup](https://github.com/sveltejs/language-tools/tree/master/packages/svelte-check#typescript-7-supports)
until Svelte declaration generation supports the native compiler API.

The root test command runs one package at a time. Each Vitest process already parallelizes its
files; competing worker pools distort the rasterization timing assertions.

Read [TESTING.md](TESTING.md) when adding or reviewing tests. Each case must protect a meaningful
contract and earn its runtime and maintenance cost.

Run focused tests while you work. Before opening a pull request, run every full check affected by
the change:

```sh
pnpm lint
pnpm check
pnpm test
pnpm build
```

`pnpm test` includes tooling, real local persistence, and package interaction contracts. It needs no
database service or browser. Use a package filter and test filename for focused work.

Run these separate checks when the change affects their boundary:

| Command | Boundary and prerequisites |
| --- | --- |
| `pnpm test:shuffle` | Repeat the default suite with shuffled Vitest cases and files. |
| `pnpm test:coverage` | Package line, branch, and function diagnostics in `test-results/coverage/`; no percentage gate. |
| `pnpm test:browser` | Production worker, refresh recovery, canvas behavior, and the open main menu's page height in an owned debug Chromium tab; reuses `CDP_PORT` or port 9222, otherwise starts an isolated browser. |
| `pnpm test:runtime` | Real HTTP/WebSocket lifecycle with temporary SQLite. |
| `pnpm test:performance` | Warmed classification/encoding benchmark, separate from default and coverage runs. |
| `pnpm test:worker` | Shared host configuration, the job table, the composed Worker over local Durable Objects, and a migrated local D1 binding. |
| `pnpm test:databases` | Shared PostgreSQL contracts in a disposable Docker container. |
| `pnpm test:services` | PostgreSQL and S3 contracts against explicitly supplied disposable endpoints. |

The service command requires `CAELESTIS_TEST_POSTGRES_URL` and `CAELESTIS_TEST_S3_ENDPOINT`.
Each database case owns a temporary schema.
S3 uses the test credentials and bucket lifecycle in `packages/storage/src/test/contract.test.ts`.

Deployment and load validation remain separate. See [stack testing](docs/stack-testing.md).
The [suite map](docs/testing/README.md) records the chosen contracts and exclusions.

## Release notes

Run `pnpm changeset` for each atomic, user-visible change. Target every affected deployable app:
userscript, frontend, backend, or `@caelestis/wplace-museum`. Do not target shared, ui, or wire-schema directly.
Documentation, tests, and internal maintenance do not need a Changeset.

Wplace Museum also carries the Wplace archiver (`tools/wplace-archive`). It releases on its own
pull request, `chore(release): version the archiver`, so give it a Changeset of its own. The other
apps release together on `chore(release): version apps`.

## Pull requests

- Link the issue the pull request completes. Write `Ships #N` when the pull request adds a
  Changeset: the issue stays open until the release pull request merges and closes it. Write
  `Closes #N` otherwise.
- Use a conventional title such as `fix(userscript): preserve template placement`.
- Rebase on the latest `main` and keep unrelated changes out of the branch.
- Describe the problem, the outcome, and the checks you ran.
- If the pull request touches UI, include labelled before-and-after screenshots
  and/or video of the affected UI or behavior. Use comparable viewport sizes,
  data, and interaction steps. Show motion or interaction with video or a GIF
  when screenshots cannot convey the change. For new UI, show the previous
  entry point or workflow as the before state. Attach or embed the media in the
  pull request; test results do not replace visual evidence.
- Allow maintainer edits on pull requests from forks.

## AI disclosure

This project is [0rwx](https://0rwx.com) `AI:W`: AI writes most of the code, and every release is reviewed in use and at the architecture level before it ships. Each PR carries its own level, `AI:0`, `AI:R`, `AI:W` or `AI:X`. State yours in your PR description.

The label is here for transparency with users, not to judge contributions. If your code is good and does its job well, use as much AI as you like. A good product is the goal.
