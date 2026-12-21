/**
 * `pnpm context:capture [dir]`: renders Caelestis's interfaces in headless Chromium with every
 * message marked, and writes one screenshot and one static render per surface, the files renders
 * share, and `manifest.json` into `dir` (default
 * `.scratch/context`), for Glossa to show translators where each message appears.
 *
 * Needs `@caelestis/i18n` and `@caelestis/ui` built (`pnpm turbo build --filter=@caelestis/ui`).
 * Pass app names after the directory to capture only those: `pnpm context:capture out userscript`.
 */
import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { captureFrontend } from '../../apps/frontend/context/capture.mjs'
import { captureMuseum } from '../../apps/museum/context/capture.mjs'
import { captureUserscript } from '../../apps/userscript/context/capture.mjs'
import { captureWeb } from '../../apps/web/context/capture.mjs'
import { createOutput, launchBrowser } from './browser.mjs'
import { captureMessagesSource, messageKeys } from './messages.mjs'

const APPS = {
  userscript: captureUserscript,
  frontend: captureFrontend,
  museum: captureMuseum,
  web: captureWeb,
}

const [dir = '.scratch/context', ...only] = process.argv.slice(2)
const out = resolve(dir)
const commit =
  process.env.GITHUB_SHA ?? execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
const messages = await captureMessagesSource()
const output = await createOutput(out, commit, await messageKeys())
const browser = await launchBrowser()
const failed = []
try {
  for (const [app, capture] of Object.entries(APPS)) {
    if (only.length > 0 && !only.includes(app)) continue
    console.log(`${app}:`)
    try {
      await capture({ endpoint: browser.endpoint, output, messages })
    } catch (error) {
      // One app failing to render still leaves the others' context worth uploading.
      failed.push(app)
      console.error(`${app} failed:`, error)
    }
  }
} finally {
  await browser.close()
}
await output.finish()

const { $schema, ...catalog } = JSON.parse(
  await readFile(new URL('../../packages/i18n/messages/en.json', import.meta.url), 'utf8'),
)
const covered = new Set(output.screenshots.flatMap((shot) => shot.messages.map(({ key }) => key)))
const uncovered = Object.keys(catalog).filter((key) => !covered.has(key))
await writeFile(join(out, 'uncovered.txt'), uncovered.map((key) => `${key}\n`).join(''))
const total = Object.keys(catalog).length
const rendered = output.screenshots.filter((shot) => shot.render).length
console.log(
  `${output.screenshots.length} screenshots, ${rendered} with a render; ` +
    `${total - uncovered.length} of ${total} messages ` +
    `appear in one (${Math.round(((total - uncovered.length) / total) * 100)}%). ` +
    `Uncovered keys: ${join(dir, 'uncovered.txt')}`,
)
if (failed.length > 0) {
  console.error(`Failed to capture: ${failed.join(', ')}`)
  process.exitCode = 1
}
