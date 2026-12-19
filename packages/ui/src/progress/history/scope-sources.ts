import * as m from '@caelestis/i18n/messages'
import type { HistoryTemplate, ScopeHistory, ScopeHistoryRange } from '@caelestis/shared'

/** Reads a scope's summed history from the server that keeps it, in one request. */
export type ReadScopeHistory = (
  templates: readonly HistoryTemplate[],
  range: ScopeHistoryRange,
) => Promise<ScopeHistory>

/** One template in a scope and how its server reads a scope's history. */
export interface HistorySource {
  readonly template: HistoryTemplate
  readonly read: ReadScopeHistory
}

const EMPTY: ScopeHistory = { archive: [], observed: [], fullArchive: [] }

/** The sources' summed history, read from the one server they share. */
export const readHistorySources = (
  sources: readonly HistorySource[],
  range: ScopeHistoryRange,
): Promise<ScopeHistory> => {
  const read = sources[0]?.read
  if (read === undefined) return Promise.resolve(EMPTY)
  if (sources.some((source) => source.read !== read))
    return Promise.reject(new Error(m.progress_one_server()))
  return read(
    sources.map((source) => source.template),
    range,
  )
}
