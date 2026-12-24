import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

/** The source each catalog serves. Shared components belong to the userscript's. */
const SOURCES = {
  userscript: ['apps/userscript/src', 'packages/ui/src'],
  dashboard: ['apps/frontend/src'],
  website: ['apps/web/src'],
  museum: ['apps/museum/src'],
}

test('each message is in one catalog, and one that several apps use is in the userscript catalog', async () => {
  const catalogOf = new Map()
  const problems = []
  for (const app of Object.keys(SOURCES)) {
    const path = join(import.meta.dirname, 'messages', app, 'en.json')
    const { $schema, ...messages } = JSON.parse(await readFile(path, 'utf8'))
    for (const key of Object.keys(messages)) {
      if (catalogOf.has(key)) problems.push(`${key} is in both ${catalogOf.get(key)} and ${app}`)
      else catalogOf.set(key, app)
    }
  }
  for (const [app, directories] of Object.entries(SOURCES)) {
    for (const directory of directories) {
      const root = join(import.meta.dirname, '../..', directory)
      for (const file of await readdir(root, { recursive: true })) {
        if (!/\.(ts|svelte)$/.test(file)) continue
        const source = await readFile(join(root, file), 'utf8')
        if (!source.includes("import * as m from '@caelestis/i18n/messages'")) continue
        for (const [, key] of source.matchAll(/\bm\.(\w+)/g)) {
          const catalog = catalogOf.get(key) ?? app
          if (catalog !== app && catalog !== 'userscript')
            problems.push(
              `${directory}/${file} uses ${key} from ${catalog}; move it to messages/userscript`,
            )
        }
      }
    }
  }
  assert.deepEqual(problems, [])
})
