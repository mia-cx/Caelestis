/**
 * Writes `dist/translated.js`: the base locale plus every locale whose catalog holds a message.
 * Runtimes pick a preferred language only from this list. Paraglide renders the base locale for
 * every missing message, so a locale with an empty catalog would declare a language (`<html lang>`,
 * the screen reader's voice) that the page does not speak.
 *
 * Run from the package root after `paraglide-js compile`. It reads the catalogs at build time only.
 *
 * It first checks that the compile kept every base-locale message: when the inlang plugin fails to
 * load, Paraglide only warns and compiles an empty catalog, which would ship an interface with no text.
 */
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const read = async (path) => JSON.parse(await readFile(path, 'utf8'))

const { baseLocale, locales } = await read('project.inlang/settings.json')
const { $schema, ...base } = await read(`messages/${baseLocale}.json`)
const { m } = await import(pathToFileURL(resolve('dist/messages.js')).href)
const missing = Object.keys(base).filter((key) => !(key in m))
if (missing.length > 0) {
  throw new Error(
    `The compiled catalog lacks ${missing.length} ${baseLocale} messages, such as ${missing[0]}`,
  )
}

const translated = []
for (const locale of locales) {
  const { $schema, ...messages } = await read(`messages/${locale}.json`)
  if (locale === baseLocale || Object.keys(messages).length > 0) translated.push(locale)
}

await writeFile(
  'dist/translated.js',
  `export const translatedLocales = ${JSON.stringify(translated)}\n`,
)
await writeFile(
  'dist/translated.d.ts',
  `import type { Locale } from './runtime.js'\n\n/** The base locale plus every locale whose catalog holds a message. */\nexport declare const translatedLocales: readonly Locale[]\n`,
)
