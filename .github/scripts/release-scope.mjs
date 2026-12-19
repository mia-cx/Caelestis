import { spawnSync } from 'node:child_process'
import { closeSync, constants, openSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * The Wplace archiver (tools/wplace-archive) and its player site (apps/museum) release on their
 * own pull request, apart from the apps. `@caelestis/wplace-museum` carries the version and changelog
 * for both.
 *
 * `.changeset/config.json` ignores neither, so `pnpm changeset` offers every releasable package.
 * Each release narrows the config while it reads and versions its Changesets, then restores it:
 * the app release ignores the archiver's packages, and the archiver release ignores every other.
 * Changesets keeps a Changeset whose packages are all ignored, so each consumes only its own.
 *
 *   release-scope.mjs apps|archiver                rewrites ./.changeset/config.json for that release
 *   release-scope.mjs apps|archiver|all <command...>   restores pending notes and config on exit
 */
const MUSEUM = '@caelestis/wplace-museum'
export const ARCHIVER_PACKAGES = [MUSEUM]

/** Resolve the pre-rename Museum notes until the first release under the new package name. */
export const museumTarget = (note) =>
  note.replace(/^(---\r?\n['"]?)@caelestis\/timelapse(?=['"]?:)/, `$1${MUSEUM}`)

// Keep each note at its original path so Changesets can credit the commit that added it.
const prepareMuseumNotes = (pending) => {
  for (const name of readdirSync('.changeset')) {
    if (!name.endsWith('.md')) continue
    const file = resolve('.changeset', name)
    const note = readFileSync(file, 'utf8')
    const updated = museumTarget(note)
    if (updated === note) continue
    pending.set(file, note)
    writeFileSync(file, updated)
  }
}

const restoreMuseumNote = (file, note) => {
  let fd
  try {
    fd = openSync(file, constants.O_WRONLY | constants.O_TRUNC)
  } catch (error) {
    // Changesets removes notes it consumes during versioning.
    if (error.code === 'ENOENT') return
    throw error
  }
  try {
    writeFileSync(fd, note)
  } finally {
    closeSync(fd)
  }
}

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
  if (release !== 'all') {
    const config = scopedConfig(JSON.parse(original), release)
    writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`)
  }
  if (command.length > 0) {
    const pending = new Map()
    try {
      if (command.includes('status') || command.includes('version')) prepareMuseumNotes(pending)
      const { status } = spawnSync(command[0], command.slice(1), { stdio: 'inherit' })
      process.exitCode = status ?? 1
    } finally {
      if (release !== 'all') writeFileSync(path, original)
      for (const [file, note] of pending) restoreMuseumNote(file, note)
    }
  }
}
