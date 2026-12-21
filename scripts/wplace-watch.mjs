#!/usr/bin/env node
/**
 * Watches wplace.live's client bundle for signs of an upcoming event.
 *
 * Usage: `GITHUB_TOKEN=… node scripts/wplace-watch.mjs <state-dir>`
 *
 * Keeps the last build's fingerprint in `<state-dir>/fingerprint.json`. When Wplace ships a new
 * build, it compares the two and, if the new build looks like event preparation, opens an issue
 * assigned to the owner; without `GITHUB_TOKEN` it prints the report instead. Past events left these
 * traces before they started: a `PUBLIC_*_URL` for the event's backend (Territory Weekend), and
 * English messages naming the event, its rewards and its dates (Seven Seals, the Christmas villages).
 * A CronJob in the homelab's `wplace-archive` namespace runs it every 15 minutes.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const ORIGIN = 'https://wplace.live'
const USER_AGENT = 'Mozilla/5.0'
const ISSUE_REPOSITORY = 'mia-cx/Caelestis'
const ISSUE_ASSIGNEE = 'mia-riezebos'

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

/** Open the report as an issue assigned to the owner, who gets GitHub's notification for it. */
const fileIssue = async (token, title, body) => {
  const response = await fetch(`https://api.github.com/repos/${ISSUE_REPOSITORY}/issues`, {
    method: 'POST',
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
      'user-agent': 'wplace-watch',
    },
    body: JSON.stringify({ title, body, assignees: [ISSUE_ASSIGNEE] }),
  })
  if (!response.ok)
    throw new Error(`Filing the issue failed: ${response.status} ${await response.text()}`)
  return (await response.json()).html_url
}

const main = async (stateDir, token) => {
  const statePath = join(stateDir, 'fingerprint.json')
  const previous = await readJson(statePath)
  const { version } = JSON.parse(await get('/_app/version.json'))
  // The version lands in an issue title, so accept only what Wplace has always sent: digits.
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
    const title = `Wplace build ${version} looks like event preparation`
    const body = `Wplace shipped build \`${version}\` (was \`${previous.version}\`).\n\n${report}\n`
    console.log(token ? `Filed ${await fileIssue(token, title, body)}` : body)
  }
  // Saved last, so a failed run compares the same builds again next time instead of dropping the alert.
  await mkdir(stateDir, { recursive: true })
  await writeFile(statePath, JSON.stringify(current))
}

// biome-ignore lint/suspicious/noUndeclaredEnvVars: This script runs on its own in a CronJob, outside Turbo.
if (import.meta.main) await main(process.argv[2] ?? '.wplace-watch', process.env.GITHUB_TOKEN)
