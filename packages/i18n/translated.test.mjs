import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

const schema = 'https://inlang.com/schema/inlang-message-format'

test('lists for each app only the locales its own catalog holds a message in', async (t) => {
  const project = await mkdtemp(join(tmpdir(), 'caelestis-i18n-'))
  t.after(() => rm(project, { recursive: true }))
  await mkdir(join(project, 'project.inlang'))
  await mkdir(join(project, 'messages/museum'), { recursive: true })
  await mkdir(join(project, 'dist'))
  await writeFile(
    join(project, 'project.inlang/settings.json'),
    JSON.stringify({ baseLocale: 'en', locales: ['en', 'de', 'fr'] }),
  )
  await writeFile(
    join(project, 'messages/museum/en.json'),
    JSON.stringify({ $schema: schema, hi: 'Hi' }),
  )
  await writeFile(join(project, 'messages/museum/de.json'), JSON.stringify({ $schema: schema }))
  await writeFile(
    join(project, 'messages/museum/fr.json'),
    JSON.stringify({ $schema: schema, hi: 'Salut' }),
  )
  await mkdir(join(project, 'messages/userscript'))
  await writeFile(join(project, 'messages/userscript/en.json'), JSON.stringify({ bye: 'Bye' }))
  await writeFile(join(project, 'messages/userscript/de.json'), JSON.stringify({ bye: 'Tschüss' }))
  await writeFile(join(project, 'messages/userscript/fr.json'), JSON.stringify({}))

  await writeFile(join(project, 'dist/messages.js'), 'export const m = { hi() {}, bye() {} }\n')

  await promisify(execFile)(process.execPath, [join(import.meta.dirname, 'translated.mjs')], {
    cwd: project,
  })

  const museum = await import(join(project, 'dist/translated/museum.js'))
  const userscript = await import(join(project, 'dist/translated/userscript.js'))
  assert.deepEqual(museum.translatedLocales, ['en', 'fr'])
  assert.deepEqual(userscript.translatedLocales, ['en', 'de'])
})

test('fails the build when the compile dropped base-locale messages', async (t) => {
  const project = await mkdtemp(join(tmpdir(), 'caelestis-i18n-'))
  t.after(() => rm(project, { recursive: true }))
  await mkdir(join(project, 'project.inlang'))
  await mkdir(join(project, 'messages/museum'), { recursive: true })
  await mkdir(join(project, 'dist'))
  await writeFile(
    join(project, 'project.inlang/settings.json'),
    JSON.stringify({ baseLocale: 'en', locales: ['en'] }),
  )
  await writeFile(
    join(project, 'messages/museum/en.json'),
    JSON.stringify({ $schema: schema, hi: 'Hi' }),
  )
  // What Paraglide emits when the inlang plugin fails to load: a catalog with no messages.
  await writeFile(join(project, 'dist/messages.js'), 'export const m = {}\n')

  await assert.rejects(
    promisify(execFile)(process.execPath, [join(import.meta.dirname, 'translated.mjs')], {
      cwd: project,
    }),
    /lacks 1 en messages, such as hi/,
  )
})
