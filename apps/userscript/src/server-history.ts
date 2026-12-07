import { type ArchiveProgressSample, isRecord, type ProgressSample } from '@caelestis/shared'
import type { ArchiveProgress, HistoryReads } from '@caelestis/ui/progress-history'
import { serverRequest } from './server-request.js'
import type { ServerConnection } from './settings.js'

/** A server's saved and imported progress, read with the connection's `read` credential. */

const NOT_FOUND = 404
const NO_ARCHIVE: ArchiveProgress = { basis: null, samples: [] }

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

const readJson = async (
  server: ServerConnection,
  route: string,
  query: Record<string, string | number>,
): Promise<{ readonly status: number; readonly body: unknown }> => {
  const { response, body } = await serverRequest(server, route, {
    query,
    limits: 'background',
    read: 'json',
  })
  if (!response.ok && response.status !== NOT_FOUND)
    throw new Error(`Server said ${response.status} to ${route}.`)
  return { status: response.status, body }
}

const malformed = (): never => {
  throw new Error('The server returned invalid progress history.')
}

/** `HistoryReads` for one connected server. */
export const serverHistoryReads = (server: ServerConnection): HistoryReads => ({
  archive: async (template) => {
    const { status, body } = await readJson(
      server,
      `/archive/templates/${encodeURIComponent(template.id)}`,
      { version: template.version },
    )
    if (status === NOT_FOUND) return NO_ARCHIVE
    if (!isRecord(body)) return malformed()
    const samples = parseList(body.samples, parseArchiveSample) ?? malformed()
    const basis = body.basis
    if (basis === null) return { basis: null, samples }
    if (!isRecord(basis) || typeof basis.versionId !== 'string' || !whole(basis.total))
      return malformed()
    return { basis: { versionId: basis.versionId, total: basis.total }, samples }
  },
  progress: (template, notBefore) => async (from, to) => {
    const { status, body } = await readJson(
      server,
      `/telemetry/progress/${encodeURIComponent(template.id)}`,
      { from, to, ...(notBefore === undefined ? {} : { notBefore }) },
    )
    if (status === NOT_FOUND) return []
    return (isRecord(body) ? parseList(body.samples, parseSample) : null) ?? malformed()
  },
})
