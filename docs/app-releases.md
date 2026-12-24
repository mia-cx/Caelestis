# App releases

The userscript, frontend, and backend share one Changesets release pull request. Each app keeps its
own version and changelog. Merging the generated pull request publishes the releases.

## Add a release note

Run `pnpm changeset` in a pull request with a user-visible change. Select every deployable app whose
users can see the change:

- `@caelestis/userscript` owns changes visible in the installed userscript or browser extension.
  Both builds share its version.
- `@caelestis/frontend` owns changes visible on the dashboard.
- `@caelestis/backend` owns user-visible API or server behavior changes.

The internal `shared`, `ui`, and `wire-schema` packages stay unversioned. Never select them in a
Changeset. Record their user-visible changes against every affected app instead. For example, a UI
component change bundled into both the userscript and frontend targets both deployable apps.

Choose each app's SemVer bump and write one short sentence for users. One Changeset can target
multiple deployable apps. Pull-request CI rejects a Changeset that mixes an ignored internal
package with a versioned app.

Changes that only affect tests, CI, or internal code do not need a changeset.

A pull request with a Changeset links its issue as `Ships #N`, not `Closes #N`, so the issue stays
open until users get the change. After each push to `main`, `release-issues.mjs` collects the open
issues that pending Changesets ship and lists them as `Closes #N` in the release pull request.
Merging the release closes them.

The docs site in `apps/docs` and the product site in `apps/web` are unversioned too. Their changes
need no changeset: a release deploys each of them from its merge commit when it, or a package it
uses, changed since the previous release. A docs-only change goes out with the next release.

## Staging

Every push to `main` deploys `main` to staging (`staging.yml`), which search engines skip:

- https://staging.caelest.is runs the product site, with the dashboard at `/frontend`, the docs at
  `/docs`, and the backend at `/backend`. The backend has its own D1 database, R2 bucket, and
  queue, and its admin and frontend read tokens are separate from production's.

## Publish

After a Changeset reaches `main`, the App release workflow opens or updates one release pull
request. That pull request consumes pending Changesets and updates each affected app's package and
changelog independently. Ordinary merges to `main` do not deploy or publish. The release PR stays
open until a maintainer chooses to merge it.

Merging the release pull request publishes `userscript-vX.Y.Z` after the userscript's own build,
typecheck, and tests pass. It remains the repository's latest release and includes both installers,
`caelestis-extension.zip`, `caelestis-extension-source.zip`, and their checksums. The userscript
runs without Caelestis servers, so it does not wait for deployment.

The extension zip is one MV3 package for Chrome, Edge, and Firefox. The source archive is the
release commit plus `apps/userscript/build-revision.json` and `BUILD-EXTENSION.md`, so
addons.mozilla.org rebuilds the same files from it without Git. Every Userscript CI run builds both
zips as an artifact and checks the extension with the linter addons.mozilla.org runs, which refuses
any script of 5 MiB or more.

A new userscript release then submits the extension to each store with credentials in the
`extension-stores` environment and skips the rest:

- Chrome Web Store: `CHROME_SERVICE_ACCOUNT_KEY`, `CHROME_PUBLISHER_ID`, `CHROME_ITEM_ID`. A
  submission still in review is cancelled in favour of the new one.
- Microsoft Edge Add-ons: `EDGE_PRODUCT_ID`, `EDGE_CLIENT_ID`, `EDGE_API_KEY`. The API key expires;
  the job warns when Edge rejects it. A store still reviewing the previous version is skipped.
- addons.mozilla.org: `AMO_JWT_ISSUER`, `AMO_JWT_SECRET`. Skipped until the listing exists.

Each store publishes the version once its review approves it. The first Chrome and Edge listings
are made by hand, which is where `CHROME_ITEM_ID` and `EDGE_PRODUCT_ID` come from.

The same merge then ships the rest in a fixed order, each step starting once the one before has
finished, and skipping any app the release left unchanged:

1. The userscript release and the extension store submissions above.
2. The backend: D1 migrations, then the backend Worker.
3. The frontend, unless the backend deploy failed.
4. The Safari apps, uploaded by the Finish release workflow once App release has finished.
5. The docs and the product site, also in Finish release, even when the Safari upload fails.

A failed step never stops the later ones, except that a failed backend holds back the frontend.

When GitHub has no macOS runner free, it drops the Safari job before it starts. The Retry Safari
upload workflow checks every half hour and re-runs the newest release's job for up to a day after
the release. After that, or when the upload fails for any other reason, the Finish release run stays
failed until someone re-runs it.

The Safari upload runs on a fresh Mac that holds no certificate, and it creates none:

1. It archives both apps with an ad hoc signature, which carries each app's entitlements and needs no
   certificate.
2. The export signs them for the App Store with the distribution certificates Apple keeps for the
   team, using the `APP_STORE_CONNECT_KEY` API key.
3. Before each upload, the job checks that the exported app and its extension are signed by the team
   and keep every entitlement they were archived with. If not, it fails and uploads nothing for that
   platform.

Re-running the job is safe: it skips a platform App Store Connect already has. A re-run uses the
upload script from the released commit, so a fix to the script needs a new App release run.

Each deploy runs the production checks and deploys the exact merge commit. Only after an app's
deployment succeeds does the workflow publish its tag:

- `frontend-vX.Y.Z` tags the deployed commit and posts to `DISCORD_RELEASE_WEBHOOK_URL`.
- `backend-vX.Y.Z` tags the deployed commit and does not post to Discord.

Semantic app versions describe releases. Production deployments still use the exact deployment
commit from `github.sha` as their operational build identity.

## Repository setting

GitHub Actions must be allowed to create pull requests. Enable this once under repository Settings,
Actions, General, Workflow permissions. Configure `DISCORD_RELEASE_WEBHOOK_URL` for both userscript
and frontend announcements.
