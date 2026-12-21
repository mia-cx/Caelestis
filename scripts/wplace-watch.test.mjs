import assert from 'node:assert/strict'
import { test } from 'node:test'
import { eventReport, fingerprint } from './wplace-watch.mjs'

/** A build shaped like Wplace's: public env, an English catalog chunk, and a code chunk. */
const build = ({ env = {}, messages = {}, code = '' }) => {
  const catalog = { close: 'Close', ...messages }
  // Real catalogs export thousands of messages; filler keeps this one over the catalog threshold.
  for (let index = 0; index < 1000; index++) catalog[`filler_${index}`] = `Filler ${index}`
  const ids = Object.keys(catalog).map((_, index) => `m${index}`)
  const defs = Object.values(catalog).map((text, index) => `${ids[index]}=\`${text}\``)
  const exports = Object.keys(catalog).map((key, index) => `${ids[index]} as ${key}`)
  const envText = Object.entries({ PUBLIC_ENV: 'prod', ...env }).map(
    ([key, value]) => `${key}:"${value}"`,
  )
  return fingerprint(
    new Map([
      ['_app/env.js', `export const env={${envText.join(',')}}`],
      ['_app/immutable/chunks/en.js', `var ${defs.join(',')};export{${exports.join(',')}};`],
      ['_app/immutable/chunks/app.js', `const a={type:\`report_ignored\`};${code}`],
    ]),
  )
}

test('a build that prepares an event reports its backend, its messages and its code', () => {
  const report = eventReport(
    build({}),
    build({
      env: { PUBLIC_HARVEST_URL: 'https://backend.example/harvest' },
      messages: { harvest_event_title: 'Harvest Festival', harvest_starts: 'Saturday, Oct 03' },
      code: 'n.type===`harvest_event_reward`',
    }),
  )
  assert.match(report, /`PUBLIC_HARVEST_URL`: `https:\/\/backend.example\/harvest` \(new\)/)
  assert.match(report, /`harvest_event_title`: Harvest Festival/)
  assert.match(report, /`harvest_starts`: Saturday, Oct 03/)
  assert.match(report, /`harvest_event_reward`/)
})

test('an announcement that names the event only in its text is reported', () => {
  const report = eventReport(
    build({ messages: { banner_title: 'Welcome' } }),
    build({
      messages: {
        banner_title: 'Territory Weekend starts tomorrow!',
        banner_hint: 'The event starts tomorrow! Search the map to take part.',
      },
    }),
  )
  assert.match(report, /`banner_title`: Territory Weekend starts tomorrow!/)
  assert.match(report, /`banner_hint`: The event starts tomorrow!/)
})

test('a build that only adds ordinary features reports nothing', () => {
  const report = eventReport(
    build({ env: { PUBLIC_MAINTENANCE: 'false' } }),
    build({
      env: { PUBLIC_MAINTENANCE: 'true' },
      messages: {
        settings_grid_size: 'Grid size',
        alliance_join_request_sent: 'Request sent',
        alliance_activity_event_hq_moved: 'moved the headquarters',
      },
      code: 'n.type===`grid_toggled`;r.kind===`requestSent`;new `TouchEvent`',
    }),
  )
  assert.equal(report, undefined)
})
