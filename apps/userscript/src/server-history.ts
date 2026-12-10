import {
  type ArchiveProgressSample,
  historyKey,
  isRecord,
  type ProgressSample,
  type ScopeHistory,
  scopeHistoryRequest,
} from '@caelestis/shared'
import type { ReadScopeHistory } from '@caelestis/ui/progress-history'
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
  if (archive === null || observed === null || fullArchive === null)
    throw new Error('The server returned invalid progress history.')
  return { archive, observed, fullArchive }
}

/** Scope reads kept across tree renders: a few graphs open at once, each over a step or two. */
const CACHED_SCOPES = 32
const scopes = new Map<string, Promise<ScopeHistory>>()

/**
 * Reads scopes from one connected server, one request each. Rows, the details pane and tree
 * refreshes that ask for the same scope and range share one read; a failed read is forgotten so
 * the next one asks again.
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
    const pending = serverRequest(server, '/telemetry/progress', {
      method: 'POST',
      json: scopeHistoryRequest(templates, range),
      limits: 'background',
      read: 'json',
    }).then(({ response, body }) => {
      if (!response.ok) throw new Error(`Server said ${response.status} to /telemetry/progress.`)
      return parseScopeHistory(body)
    })
    scopes.set(key, pending)
    pending.catch(() => {
      if (scopes.get(key) === pending) scopes.delete(key)
    })
    for (const oldest of scopes.keys()) {
      if (scopes.size <= CACHED_SCOPES) break
      scopes.delete(oldest)
    }
    return pending
  }
