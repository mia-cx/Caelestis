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
- [ ] Docs: Svartz `basePath: '/docs'`, zone route `caelest.is/docs*`, `docs.caelest.is` 301s to it.
- [ ] Web: scaffold `apps/web` (SvelteKit, adapter-cloudflare, prerendered), owns `caelest.is` + `www`, redirects old app paths, robots + sitemap.
- [ ] Web: product homepage.
- [ ] Web: legal pages with dated versions and an archive (maal pattern); privacy moves out of the docs vault.
- [ ] CI: staging and production deploy web; docs/README/post-release links point at the new paths.
- [ ] Validate: lint, check, test, build; local route checks.

## Notes

- `web` deploys with every release like `docs`; it is not a Changeset target (no versioned tags or Discord announcements for a marketing page).
- Cloudflare runs zone routes before custom-domain Workers, so `caelest.is/frontend*`, `/docs*` and `/backend*` routes win over `web`'s custom domain.
- SvelteKit answers 404 outside `paths.base` before hooks run, so the `caelestis.mia.cx` handoff runs in the frontend's Worker entry (vite.config.ts). The `/docs` forward stays for self-hosted dashboards at `/`, now to `caelest.is/docs`.
- Frontend validated: check clean, 127 tests pass, `CAELESTIS_BASE_PATH=/frontend` build puts assets and cursor URLs under `/frontend`.
- Legal versioning copies `mia-cx/maal` on hephaestus: `src/legal-content/<policy>/<date>.svx`, `import.meta.glob`, newest effective version is current.
