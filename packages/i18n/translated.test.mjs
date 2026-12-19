import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

const schema = 'https://inlang.com/schema/inlang-message-format'

test('lists the base locale and each locale whose catalog holds a message', async (t) => {
  const project = await mkdtemp(join(tmpdir(), 'caelestis-i18n-'))
  t.after(() => rm(project, { recursive: true }))
  await mkdir(join(project, 'project.inlang'))
  await mkdir(join(project, 'messages'))
  await mkdir(join(project, 'dist'))
  await writeFile(
    join(project, 'project.inlang/settings.json'),
    JSON.stringify({ baseLocale: 'en', locales: ['en', 'de', 'fr'] }),
  )
  await writeFile(join(project, 'messages/en.json'), JSON.stringify({ $schema: schema, hi: 'Hi' }))
  await writeFile(join(project, 'messages/de.json'), JSON.stringify({ $schema: schema }))
  await writeFile(
    join(project, 'messages/fr.json'),
    JSON.stringify({ $schema: schema, hi: 'Salut' }),
  )

  await writeFile(join(project, 'dist/messages.js'), "export const m = { hi: () => 'Hi' }\n")

  await promisify(execFile)(process.execPath, [join(import.meta.dirname, 'translated.mjs')], {
    cwd: project,
  })

  const { translatedLocales } = await import(join(project, 'dist/translated.js'))
  assert.deepEqual(translatedLocales, ['en', 'fr'])
})

test('fails the build when the compile dropped base-locale messages', async (t) => {
  const project = await mkdtemp(join(tmpdir(), 'caelestis-i18n-'))
  t.after(() => rm(project, { recursive: true }))
  await mkdir(join(project, 'project.inlang'))
  await mkdir(join(project, 'messages'))
  await mkdir(join(project, 'dist'))
  await writeFile(
    join(project, 'project.inlang/settings.json'),
    JSON.stringify({ baseLocale: 'en', locales: ['en'] }),
  )
  await writeFile(join(project, 'messages/en.json'), JSON.stringify({ $schema: schema, hi: 'Hi' }))
  // What Paraglide emits when the inlang plugin fails to load: a catalog with no messages.
  await writeFile(join(project, 'dist/messages.js'), 'export const m = {}\n')

  await assert.rejects(
    promisify(execFile)(process.execPath, [join(import.meta.dirname, 'translated.mjs')], {
      cwd: project,
    }),
    /lacks 1 en messages, such as hi/,
  )
})
