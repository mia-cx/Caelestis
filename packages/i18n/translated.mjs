/**
 * Writes `dist/translated.js`: the base locale plus every locale whose catalog holds a message.
 * Runtimes pick a preferred language only from this list. Paraglide renders the base locale for
 * every missing message, so a locale with an empty catalog would declare a language (`<html lang>`,
 * the screen reader's voice) that the page does not speak.
 *
 * Run from the package root after `paraglide-js compile`. It reads the catalogs at build time only.
 */
import { readFile, writeFile } from 'node:fs/promises'

const read = async (path) => JSON.parse(await readFile(path, 'utf8'))

const { baseLocale, locales } = await read('project.inlang/settings.json')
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
