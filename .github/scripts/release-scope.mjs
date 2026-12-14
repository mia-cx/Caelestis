import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * The Wplace archiver (tools/wplace-archive) and its player site (apps/timelapse) release on their
 * own pull request, apart from the apps. `@caelestis/timelapse` carries the version and changelog
 * for both.
 *
 * `.changeset/config.json` ignores neither, so `pnpm changeset` offers every releasable package.
 * Each release narrows the config while it reads and versions its Changesets, then restores it:
 * the app release ignores the archiver's packages, and the archiver release ignores every other.
 * Changesets keeps a Changeset whose packages are all ignored, so each consumes only its own.
 *
 *   release-scope.mjs apps|archiver   rewrites ./.changeset/config.json for that release
 */
export const ARCHIVER_PACKAGES = ['@caelestis/timelapse']

/** The Changesets config that versions only `release`'s packages. */
export const scopedConfig = (config, release) => {
  if (release === 'archiver')
    return { ...config, ignore: ['**', ...ARCHIVER_PACKAGES.map((name) => `!${name}`)] }
  if (release === 'apps')
    return { ...config, ignore: [...new Set([...config.ignore, ...ARCHIVER_PACKAGES])] }
  throw new Error(`Unknown release: ${release}; expected apps or archiver`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const path = resolve('.changeset/config.json')
  const config = scopedConfig(JSON.parse(readFileSync(path, 'utf8')), process.argv[2])
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`)
}
