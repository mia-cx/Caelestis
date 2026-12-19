import * as m from '@caelestis/i18n/messages'
import {
  type ArchiveProgress,
  type ArchiveProgressSample,
  type HistoryTemplate,
  historyKey,
  isRecord,
  type ProgressSample,
  readScopeHistory,
  resolveProgressWindows,
  type ScopeHistory,
  type ScopeHistoryRange,
  scopeHistoryRequest,
  type TemplateHistoryReads,
  type TemplateSurface,
} from '@caelestis/shared'
import type { HistorySource, ReadScopeHistory } from '@caelestis/ui/progress-history'
import type { ServerTemplate } from './server-manifest.js'
import { manifestRows } from './server-manifests.js'
import { serverRequest } from './server-request.js'
import type { ServerConnection } from './settings.js'

/** A server's saved and imported progress, read with the connection's `read` credential. */

const whole = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const count = (value: unknown): value is number | null => value === null || whole(value)

const parseSample = (raw: unknown): ProgressSample | null => {
  if (
    !isRecord(raw) ||
    !whole(raw.at) ||
    !count(raw.correct) ||
    !count(raw.mismatched) ||
    !whole(raw.total) ||
    (raw.revision !== undefined && typeof raw.revision !== 'string')
  )
    return null
  return {
    at: raw.at,
    correct: raw.correct,
    mismatched: raw.mismatched,
    total: raw.total,
    ...(typeof raw.revision === 'string' ? { revision: raw.revision } : {}),
    ...(raw.boundary === true ? { boundary: true } : {}),
  }
}

const parseArchiveSample = (raw: unknown): ArchiveProgressSample | null => {
  const sample = parseSample(raw)
  if (sample === null || !isRecord(raw) || !whole(raw.snapshotId)) return null
  const { boundary: _boundary, ...counts } = sample
  return { ...counts, snapshotId: raw.snapshotId }
}

const malformed = (): never => {
  throw new Error(m.history_invalid())
}

/** Every entry parsed, or null when the list or any entry is malformed. */
const parseList = <T>(raw: unknown, parse: (entry: unknown) => T | null): readonly T[] | null => {
  if (!Array.isArray(raw)) return null
  const parsed = raw.map(parse)
  return parsed.every((entry): entry is T => entry !== null) ? parsed : null
}

const parseScopeHistory = (body: unknown): ScopeHistory => {
  const archive = isRecord(body) ? parseList(body.archive, parseArchiveSample) : null
  const observed = isRecord(body) ? parseList(body.observed, parseSample) : null
  const fullArchive = isRecord(body) ? parseList(body.fullArchive, parseArchiveSample) : null
  if (archive === null || observed === null || fullArchive === null) return malformed()
  return { archive, observed, fullArchive }
}

const NOT_FOUND = 404
const METHOD_NOT_ALLOWED = 405
const NO_ARCHIVE: ArchiveProgress = { basis: null, samples: [] }
/** Templates an older server's scope reads at once, as the tree did before the scope route. */
const PER_TEMPLATE_CONCURRENCY = 4

/** A GET that resolves 404 as absent, as a template the caller cannot see. */
const readJson = async (
  server: ServerConnection,
  route: string,
  query: Record<string, string | number>,
): Promise<unknown> => {
  const { response, body } = await serverRequest(server, route, {
    query,
    limits: 'background',
    read: 'json',
  })
  if (response.status === NOT_FOUND) return null
  if (!response.ok) throw new Error(m.server_api_status_route({ status: response.status, route }))
  return body
}

/** Each template's own reads, for a server that predates `POST /telemetry/progress`. */
const templateHistoryReads = (server: ServerConnection): TemplateHistoryReads<HistoryTemplate> => ({
  archive: async ({ id, version }) => {
    const body = await readJson(server, `/archive/templates/${encodeURIComponent(id)}`, {
      version,
    })
    if (body === null) return NO_ARCHIVE
    if (!isRecord(body)) return malformed()
    const samples = parseList(body.samples, parseArchiveSample) ?? malformed()
    const basis = body.basis
    if (basis === null) return { basis: null, samples }
    if (!isRecord(basis) || typeof basis.versionId !== 'string' || !whole(basis.total))
      return malformed()
    return { basis: { versionId: basis.versionId, total: basis.total }, samples }
  },
  progress:
    ({ id }, notBefore) =>
    async (from, to) => {
      const body = await readJson(server, `/telemetry/progress/${encodeURIComponent(id)}`, {
        from,
        to,
        ...(notBefore === undefined ? {} : { notBefore }),
      })
      if (body === null) return []
      return (isRecord(body) ? parseList(body.samples, parseSample) : null) ?? malformed()
    },
})

/** Servers that answered the scope route 404 or 405: they sum each template's reads instead. */
const perTemplateServers = new Set<string>()

/** A scope read, and whether the server left something out of it, so it is not worth keeping. */
interface ScopeRead {
  readonly history: ScopeHistory
  readonly partial: boolean
}

const readScope = async (
  server: ServerConnection,
  templates: readonly HistoryTemplate[],
  range: ScopeHistoryRange,
): Promise<ScopeRead> => {
  if (!perTemplateServers.has(server.url)) {
    const { response, body } = await serverRequest(server, '/telemetry/progress', {
      method: 'POST',
      json: scopeHistoryRequest(templates, range),
      limits: 'background',
      read: 'json',
    })
    if (response.ok)
      return {
        history: parseScopeHistory(body),
        partial: response.headers.get('cache-control')?.includes('no-store') === true,
      }
    if (response.status !== NOT_FOUND && response.status !== METHOD_NOT_ALLOWED)
      throw new Error(
        m.server_api_status_route({ status: response.status, route: '/telemetry/progress' }),
      )
    perTemplateServers.add(server.url)
  }
  const history = await readScopeHistory(templates, templateHistoryReads(server), range, {
    concurrency: PER_TEMPLATE_CONCURRENCY,
  })
  return { history, partial: false }
}

/** Scope reads kept across tree renders: a few graphs open at once, each over a step or two. */
const CACHED_SCOPES = 32
const scopes = new Map<string, Promise<ScopeHistory>>()

/**
 * Reads scopes from one connected server, one request each. Rows, the details pane and tree
 * refreshes that ask for the same scope and range share one read; a failed or partial read is
 * forgotten so the next one asks again.
 */
export const serverScopeReads =
  (server: ServerConnection): ReadScopeHistory =>
  (templates, range) => {
    const key = `${server.url} ${server.token ?? ''} ${range.from}:${range.to} ${historyKey(templates)}`
    const held = scopes.get(key)
    if (held !== undefined) {
      scopes.delete(key)
      scopes.set(key, held)
      return held
    }
    const read = readScope(server, templates, range)
    const pending = read.then(({ history }) => history)
    const forget = () => {
      if (scopes.get(key) === pending) scopes.delete(key)
    }
    scopes.set(key, pending)
    read.then(({ partial }) => {
      if (partial) forget()
    }, forget)
    for (const oldest of scopes.keys()) {
      if (scopes.size <= CACHED_SCOPES) break
      scopes.delete(oldest)
    }
    return pending
  }

/** A template's progress history: its effective window, read from this server. */
export type HistoryOf = (template: ServerTemplate) => HistorySource

/** How to read each template's history on `surface`; the server keeps it for world templates only. */
export const historyReader = (
  server: ServerConnection,
  surface: TemplateSurface,
): HistoryOf | undefined => {
  if (surface.kind !== 'world') return undefined
  const windows = resolveProgressWindows(
    manifestRows(server, surface) ?? { nodes: [], templates: [] },
  )
  const read = serverScopeReads(server)
  return ({ id, version }) => {
    const progressWindow = windows.get(id)
    return {
      read,
      template: { id, version, ...(progressWindow === undefined ? {} : { progressWindow }) },
    }
  }
}
