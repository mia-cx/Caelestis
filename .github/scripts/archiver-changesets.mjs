import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * The Wplace archiver (tools/wplace-archive) and its player site (apps/timelapse) release on their
 * own pull request, apart from the apps. `@caelestis/timelapse` carries the version and changelog
 * for both.
 *
 * `.changeset/config.json` ignores these packages, so the app release never versions them. The
 * archiver release rewrites that config to ignore every other package before it versions. Changesets
 * keeps a changeset whose packages are all ignored, so each release consumes only its own.
 *
 *   archiver-changesets.mjs scope   rewrites ./.changeset/config.json for the archiver release
 */
export const ARCHIVER_PACKAGES = ['@caelestis/timelapse']

/** The Changesets config that versions only the archiver's packages. */
export const archiverConfig = (config) => ({
  ...config,
  ignore: ['**', ...ARCHIVER_PACKAGES.map((name) => `!${name}`)],
})

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] !== 'scope') throw new Error('Usage: archiver-changesets.mjs scope')
  const path = resolve('.changeset/config.json')
  const config = archiverConfig(JSON.parse(readFileSync(path, 'utf8')))
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`)
}
