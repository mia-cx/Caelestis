import { bindings, defineConfig } from 'cf/config'

/**
 * The timelapse Worker for each build mode. `vite build` targets production, and `--mode staging`
 * targets main's latest commit, deployed on each push by .github/workflows/staging.yml.
 * `cf deploy --prebuilt` deploys whichever the build chose.
 */
export default defineConfig(({ mode }) => {
  const worker = {
    name: 'wplace-timelapse',
    compatibilityDate: '2026-08-25',
    domains: ['archive.caelest.is', 'wplace.caelest.is'],
    env: { ASSETS: bindings.assets() },
  }

  return {
    accountId: '492214885e7a580ccc1d141dfdb4dc5f',
    worker:
      mode === 'staging'
        ? {
            ...worker,
            name: 'wplace-timelapse-staging',
            domains: ['staging.archive.caelest.is', 'staging.wplace.caelest.is'],
            // Keeps staging out of search (src/hooks.server.ts).
            env: { ...worker.env, ROBOTS: bindings.text('noindex') },
          }
        : worker,
  }
})
