/**
 * Writes `dist/translated/<app>.js` for each app's catalog in `messages/<app>/`: the base locale plus
 * every locale in which that catalog holds a message. Runtimes pick a preferred language only from
 * this list. Paraglide renders the base locale for every missing message, so a locale with an empty
 * catalog would declare a language (`<html lang>`, the screen reader's voice) that the page does not
 * speak. Each app reads its own list, so a translated userscript never makes the museum claim German.
 *
 * Run from the package root after `paraglide-js compile`. It reads the catalogs at build time only.
 *
 * It first checks that the compile kept every base-locale message: when the inlang plugin fails to
 * load, Paraglide only warns and compiles an empty catalog, which would ship an interface with no text.
 */
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const read = async (path) => JSON.parse(await readFile(path, 'utf8'))
const keysIn = async (app, locale) => {
  const { $schema, ...messages } = await read(`messages/${app}/${locale}.json`)
  return Object.keys(messages)
}

const { baseLocale, locales } = await read('project.inlang/settings.json')
const { m } = await import(pathToFileURL(resolve('dist/messages.js')).href)
const apps = await readdir('messages')
const base = (await Promise.all(apps.map((app) => keysIn(app, baseLocale)))).flat()
const missing = base.filter((key) => !(key in m))
if (missing.length > 0) {
  throw new Error(
    `The compiled catalog lacks ${missing.length} ${baseLocale} messages, such as ${missing[0]}`,
  )
}

await mkdir('dist/translated', { recursive: true })
for (const app of apps) {
  const translated = []
  for (const locale of locales) {
    if (locale === baseLocale || (await keysIn(app, locale)).length > 0) translated.push(locale)
  }
  await writeFile(
    `dist/translated/${app}.js`,
    `export const translatedLocales = ${JSON.stringify(translated)}\n`,
  )
  await writeFile(
    `dist/translated/${app}.d.ts`,
    `import type { Locale } from '../runtime.js'\n\n/** The base locale plus every locale in which the ${app} catalog holds a message. */\nexport declare const translatedLocales: readonly Locale[]\n`,
  )
}
