import { execFileSync, spawnSync } from 'node:child_process'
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
 *   release-scope.mjs apps|archiver|all <changeset arguments...>   runs the Changesets CLI
 */
const MUSEUM = '@caelestis/wplace-museum'
export const ARCHIVER_PACKAGES = [MUSEUM]

/** Resolve the pre-rename Museum notes until the first release under the new package name. */
export const museumTarget = (note) =>
  note.replace(/^(---\r?\n['"]?)@caelestis\/timelapse(?=['"]?:)/, `$1${MUSEUM}`)

// Changesets selects notes by diffing against the merge base. Resolve that set before
// translating any names, or an untouched note would count as a change since the ref.
const changedNotes = (args) => {
  const since = args.findLastIndex((arg) => arg === '--since' || arg.startsWith('--since='))
  if (since < 0) return
  const ref = args[since] === '--since' ? args[since + 1] : args[since].slice('--since='.length)
  if (!ref) throw new Error('--since needs a Git ref')
  const diff = ['diff', '--name-only', '-z', '--merge-base', '--end-of-options', ref, '--']
  return new Set(execFileSync('git', [...diff, '.changeset'], { encoding: 'utf8' }).split('\0'))
}

const prepareMuseumNotes = (pending, changed) => {
  for (const entry of readdirSync('.changeset', { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue
    const file = `.changeset/${entry.name}`
    if (changed && !changed.has(file)) continue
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
  const [release, ...args] = process.argv.slice(2)
  const path = resolve('.changeset/config.json')
  const original = readFileSync(path, 'utf8')
  if (release !== 'all') {
    const config = scopedConfig(JSON.parse(original), release)
    writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`)
  }
  if (release === 'all' || args.length > 0) {
    const pending = new Map()
    try {
      if (args.includes('status') || args.includes('version')) {
        prepareMuseumNotes(pending, changedNotes(args))
      }
      const cli = fileURLToPath(import.meta.resolve('@changesets/cli/bin.js'))
      const { error, status } = spawnSync(process.execPath, [cli, ...args], { stdio: 'inherit' })
      if (error) throw error
      process.exitCode = status ?? 1
    } finally {
      if (release !== 'all') writeFileSync(path, original)
      for (const [file, note] of pending) restoreMuseumNote(file, note)
    }
  }
}
