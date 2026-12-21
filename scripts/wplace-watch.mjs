#!/usr/bin/env node
/**
 * Watches wplace.live's client bundle for signs of an upcoming event.
 *
 * Usage: `node scripts/wplace-watch.mjs <state-dir>`
 *
 * Keeps the last build's fingerprint in `<state-dir>/fingerprint.json`. When Wplace ships a new
 * build, it compares the two and, if the new build looks like event preparation, notifies every
 * channel the environment configures (see `notifiers`), or prints the report if none. Past events left these
 * traces before they started: a `PUBLIC_*_URL` for the event's backend (Territory Weekend), and
 * English messages naming the event, its rewards and its dates (Seven Seals, the Christmas villages).
 * A CronJob in the homelab's `wplace-archive` namespace runs it every 15 minutes.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const ORIGIN = 'https://wplace.live'
const USER_AGENT = 'Mozilla/5.0'
/** ntfy turns message bodies over 4096 bytes into attachments; stay under it with headroom. */
const NTFY_LIMIT = 3500
/** Lines a push notification shows before the system cuts it off. */
const NOTIFICATION_LINES = 3

/** Whole words that past and likely events use, so `quest` never matches inside `request`. */
const EVENT_WORDS =
  /\b(?:seasons?|weekends?|rewards?|prizes?|presents?|gifts?|villages?|christmas|xmas|halloween|easter|valentines?|new year|anniversary|countdown|arenas?|territor(?:y|ies)|seals?|quests?|challenges?|limited time|start date|end date)\b/

/**
 * "Event" names a game event only outside logs and DOM code: Wplace also has alliance activity
 * events, audit log events, Wayback paint events and pointer events.
 */
const EVENT = /\bevents?\b/
const LOG_OR_DOM =
  /\b(?:activity|audit|wayback|staff|dashboard|logs?|listener|dispatcher|handler|pointer|touch|mouse|hwm|sequence|row|search|id)\b/

/** A weekday date as Wplace writes event start and end dates: "Friday, Jan 02". */
const WEEKDAY_DATE = /\b(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day, [A-Z][a-z]{2} \d{1,2}\b/

/** Locale catalogs export thousands of messages; code chunks export far fewer. */
const CATALOG_EXPORTS = 1000

/** Code strings worth comparing: identifiers, snake_case keys and paths, not prose or CSS. */
const CODE_STRING = /[`"']([A-Za-z_/][\w./:${}-]{2,79})[`"']/g

const MAX_LISTED = 40

/** Snake, kebab and camel case split into lowercase words. */
const words = (text) =>
  text
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/[^a-z]+/g, ' ')

/**
 * Whether a message key or code string, with the message's text if any, names a game event.
 * Log or DOM context comes from the identifier alone, so ordinary prose never hides an
 * announcement. A camelCase identifier such as `TouchEvent` is code, not an event.
 */
const eventLike = (identifier, text = '') => {
  const all = `${words(identifier)} ${words(text)}`
  if (EVENT_WORDS.test(all)) return true
  const context = /[a-z][A-Z]/.test(identifier) || LOG_OR_DOM.test(words(identifier))
  return EVENT.test(all) && !context
}

/**
 * Reduce a build's files to what an event changes.
 * @param {Map<string, string>} files published path to file text
 */
export const fingerprint = (files) => {
  const env = {}
  const messages = {}
  const strings = new Set()
  for (const [path, text] of files) {
    if (path === '_app/env.js') {
      for (const [, key, value] of text.matchAll(/(PUBLIC_\w+):"([^"]*)"/g)) env[key] = value
      continue
    }
    const exports = [...text.matchAll(/([\w$]+) as ([\w$]+)/g)]
    if (exports.length < CATALOG_EXPORTS) {
      for (const [, value] of text.matchAll(CODE_STRING)) strings.add(value)
      continue
    }
    const defs = new Map(
      Array.from(text.matchAll(/(?:^|[,;\s])([\w$]+)=`([^`]*)`/g), ([, id, value]) => [id, value]),
    )
    const catalog = Object.fromEntries(
      exports.flatMap(([, id, key]) => (defs.has(id) ? [[key, defs.get(id)]] : [])),
    )
    if (catalog.close === 'Close') Object.assign(messages, catalog)
  }
  return { env, messages, strings: [...strings].sort() }
}

/**
 * Describe what a new build adds that looks like an event, or `undefined` when nothing does.
 * @param {ReturnType<typeof fingerprint>} before
 * @param {ReturnType<typeof fingerprint>} after
 */
export const eventReport = (before, after) => {
  // A new key is how an event backend appeared (PUBLIC_TERRITORY_URL); flags and rotated keys are routine.
  const env = Object.entries(after.env).filter(
    ([key, value]) => !(key in before.env) || (before.env[key] !== value && eventLike(key, value)),
  )
  const messages = Object.entries(after.messages).filter(
    ([key, text]) => before.messages[key] !== text,
  )
  const eventMessages = messages.filter(
    ([key, text]) => eventLike(key, text) || WEEKDAY_DATE.test(text),
  )
  const known = new Set(before.strings)
  const eventStrings = after.strings.filter((value) => !known.has(value) && eventLike(value))
  if (!env.length && !eventMessages.length && !eventStrings.length) return undefined

  const section = (title, lines) =>
    lines.length
      ? [
          `### ${title}`,
          '',
          ...lines.slice(0, MAX_LISTED),
          ...(lines.length > MAX_LISTED ? [`- …and ${lines.length - MAX_LISTED} more`] : []),
          '',
        ]
      : []
  // Message text is Wplace's prose, outside code spans: a zero-width space keeps `@name` from pinging.
  const quote = (text) => text.replaceAll('\n', ' ').replaceAll('`', "'").replaceAll('@', '@\u200b')
  return [
    ...section(
      'Public config',
      env.map(
        ([key, value]) =>
          `- \`${key}\`: \`${value}\`${key in before.env ? ` (was \`${before.env[key]}\`)` : ' (new)'}`,
      ),
    ),
    ...section(
      'Event-like messages',
      eventMessages.map(([key, text]) => `- \`${key}\`: ${quote(text)}`),
    ),
    ...section(
      'Event-like code strings',
      eventStrings.map((value) => `- \`${value}\``),
    ),
    `${messages.length - eventMessages.length} other English messages are new or changed.`,
  ].join('\n')
}

const get = async (path) => {
  const response = await fetch(new URL(path, ORIGIN), { headers: { 'user-agent': USER_AGENT } })
  if (!response.ok) throw new Error(`GET ${path}: ${response.status}`)
  return response.text()
}

/** Every script and stylesheet a file references, as paths from the origin. */
const references = (text, from) => {
  const found = new Set()
  for (const [path] of text.matchAll(/_app\/immutable\/[\w./-]+?\.(?:js|css)\b/g)) found.add(path)
  for (const [, path] of text.matchAll(/["'`](\.{1,2}\/[\w./-]+?\.(?:js|css))["'`]/g))
    found.add(new URL(path, `${ORIGIN}/${from}`).pathname.slice(1))
  return found
}

/** Download every script and stylesheet the home page reaches, one request at a time. */
const crawl = async () => {
  const files = new Map()
  const queue = [...references(await get('/'), '')]
  const seen = new Set(queue)
  for (const path of queue) {
    const text = await get(`/${path}`)
    files.set(path, text)
    for (const next of references(text, path)) {
      if (seen.has(next)) continue
      seen.add(next)
      queue.push(next)
    }
  }
  return files
}

const readJson = async (path) => {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return undefined
    throw error
  }
}

/** The whole lines of `text` that fit in `limit` UTF-8 bytes, marking any it leaves out. */
const fitBytes = (text, limit) => {
  const marker = '\n…'
  if (Buffer.byteLength(text) <= limit) return text
  const kept = []
  let size = Buffer.byteLength(marker)
  for (const line of text.split('\n')) {
    size += Buffer.byteLength(line) + 1
    if (size > limit) break
    kept.push(line)
  }
  return kept.join('\n') + marker
}

const post = async (name, url, init) => {
  // A redirect (say, to a login page) would end in someone else's 200, so it counts as a failure.
  const response = await fetch(url, { method: 'POST', redirect: 'error', ...init })
  if (!response.ok) throw new Error(`${name}: ${response.status} ${await response.text()}`)
}

/**
 * Every notifier the environment configures. Each takes a short title, a few short lines for
 * the notification itself, and the full Markdown report.
 */
const notifiers = (env) =>
  [
    // ntfy: phone and browser push from https://ntfy.sh or a self-hosted server. Topics are public,
    // so NTFY_TOPIC should be unguessable.
    env.NTFY_TOPIC && {
      name: 'ntfy',
      send: ({ title, report }) =>
        post('ntfy', `${env.NTFY_URL ?? 'https://ntfy.sh'}/${env.NTFY_TOPIC}`, {
          headers: { title, markdown: 'yes', tags: 'calendar' },
          body: fitBytes(report, NTFY_LIMIT),
        }),
    },
    // Wplace Museum: browser push to everyone who turned on event notifications there.
    env.MUSEUM_NOTIFY_URL && {
      name: 'museum',
      send: ({ title, lines }) =>
        post('museum', env.MUSEUM_NOTIFY_URL, {
          headers: {
            authorization: `Bearer ${env.MUSEUM_NOTIFY_TOKEN}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ title, body: lines.join('\n') }),
        }),
    },
  ].filter(Boolean)

/**
 * Send to every notifier. Throws if all of them failed, so the run repeats the comparison next
 * time; a partial failure is logged and fails the job, but doesn't resend to the ones that worked.
 */
const notify = async (targets, message) => {
  const results = await Promise.allSettled(targets.map(({ send }) => send(message)))
  const failures = results.flatMap((result) =>
    result.status === 'rejected' ? [result.reason] : [],
  )
  for (const failure of failures) console.error(failure)
  if (failures.length === targets.length) throw new Error('Every notifier failed.')
  if (failures.length) process.exitCode = 1
  console.log(`Notified ${targets.length - failures.length} of ${targets.length}.`)
}

const main = async (stateDir, env) => {
  const statePath = join(stateDir, 'fingerprint.json')
  const previous = await readJson(statePath)
  const { version } = JSON.parse(await get('/_app/version.json'))
  // The version lands in notifications, so accept only what Wplace has always sent: digits.
  if (!/^\d+$/.test(version))
    throw new Error(`Unexpected Wplace version: ${JSON.stringify(version)}`)
  if (previous?.version === version) return console.log(`Wplace build ${version} unchanged.`)

  const current = { version, ...fingerprint(await crawl()) }
  const report = previous && eventReport(previous, current)
  console.log(
    previous
      ? `Wplace build ${previous.version} → ${version}: ${report ? 'looks like an event' : 'nothing event-like'}.`
      : `Baseline build ${version}.`,
  )
  if (report) {
    const targets = notifiers(env)
    const message = {
      title: 'Wplace may be preparing an event',
      lines: report
        .split('\n')
        .filter((line) => line.startsWith('- '))
        .slice(0, NOTIFICATION_LINES)
        .map((line) => line.slice(2).replaceAll('`', '')),
      report: `Wplace shipped build \`${version}\` (was \`${previous.version}\`).\n\n${report}\n`,
    }
    if (targets.length) await notify(targets, message)
    else console.log(message.report)
  }
  // Saved last, so a failed run compares the same builds again next time instead of dropping the alert.
  await mkdir(stateDir, { recursive: true })
  // Written beside it and renamed over it, so a run killed mid-write leaves the old fingerprint whole.
  await writeFile(`${statePath}.tmp`, JSON.stringify(current))
  await rename(`${statePath}.tmp`, statePath)
}

if (import.meta.main) await main(process.argv[2] ?? '.wplace-watch', process.env)
