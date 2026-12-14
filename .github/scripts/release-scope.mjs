import { spawnSync } from 'node:child_process'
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
 *   release-scope.mjs apps|archiver                rewrites ./.changeset/config.json for that release
 *   release-scope.mjs apps|archiver <command...>   runs the command under that release's config,
 *                                                  then restores the config as it was, even on failure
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
  const [release, ...command] = process.argv.slice(2)
  const path = resolve('.changeset/config.json')
  const original = readFileSync(path, 'utf8')
  writeFileSync(path, `${JSON.stringify(scopedConfig(JSON.parse(original), release), null, 2)}\n`)
  if (command.length > 0) {
    try {
      const { status } = spawnSync(command[0], command.slice(1), { stdio: 'inherit' })
      process.exitCode = status ?? 1
    } finally {
      writeFileSync(path, original)
    }
  }
}
