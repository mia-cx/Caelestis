# #1141 caelest.is opens the alliance app instead of a Caelestis product page

## Summary

A new `apps/web` Worker serves the Caelestis product page and legal pages on `caelest.is`. The alliance app moves to `caelest.is/frontend`, the docs to `caelest.is/docs`, and every old URL redirects.

## Acceptance criteria

- [ ] `caelest.is/` returns the product page with both store links, crawlable.
- [ ] `caelest.is/frontend/` loads the alliance app; nested reloads work.
- [ ] `caelest.is/{artwork,template,folder,social,admin}/…` redirect to `/frontend/…`, query kept.
- [ ] `docs.caelest.is/<path>` 301s to `caelest.is/docs/<path>`; `/privacy/` ends at the privacy policy.
- [ ] `caelestis.mia.cx/…` and `www.caelest.is/…` still reach the right page.
- [ ] A self-hosted frontend build still serves at `/`.
- [ ] Staging mirrors the layout, all `noindex`.

## TODOs

- [x] Frontend: build-time base path (`CAELESTIS_BASE_PATH`), base-aware links, zone route `caelest.is/frontend*`, drop the `/docs` 308 and www redirect.
- [x] Docs: SvelteKit `paths.base: '/docs'` (Svartz host mode follows it), zone route `caelest.is/docs*`, `docs.caelest.is` 301s to it.
- [x] Web: scaffold `apps/web` (SvelteKit, adapter-static behind `src/worker.ts`), owns `caelest.is` + `www`, redirects old app paths, robots + sitemap.
- [x] Web: product homepage with the overlay demo.
- [x] Web: legal pages with dated versions (maal pattern); privacy moves out of the docs vault.
- [x] CI: staging and production deploy web; docs/README/post-release links point at the new paths.
- [x] Validate: lint, check, test, build; local route checks.

## Notes

- `web` deploys with every release like `docs`; it is not a Changeset target (no versioned tags or Discord announcements for a marketing page).
- Cloudflare runs zone routes before custom-domain Workers, so `caelest.is/frontend*`, `/docs*` and `/backend*` routes win over `web`'s custom domain.
- SvelteKit answers 404 outside `paths.base` before hooks run, so the `caelestis.mia.cx` handoff runs in the frontend's Worker entry (vite.config.ts). The `/docs` forward stays for self-hosted dashboards at `/`, now to `caelest.is/docs`.
- Frontend validated: check clean, 127 tests pass, `CAELESTIS_BASE_PATH=/frontend` build puts assets and cursor URLs under `/frontend`.
- Legal versioning copies `mia-cx/maal` on hephaestus: one dated file per version, `import.meta.glob`, newest effective version is current. Plain Markdown with `marked` instead of mdsvex; the version list appears once a policy has two versions.
- Validation: lint clean (one existing backend warning), check + test for frontend, docs and web, `CAELESTIS_BASE_PATH=/frontend` build, release contract tests. Local `wrangler dev` probes of docs and web routes; desktop and phone screenshots in both themes.
- The demo uses the Wplace-palette moon from brand/logo. Celeste's sprite was declined: third-party art.
