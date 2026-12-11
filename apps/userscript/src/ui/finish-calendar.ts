import {
  DAY_SECONDS,
  historyKey,
  progressHistoryCutoff,
  WORLD_TEMPLATE_SURFACE,
} from '@caelestis/shared'
import type { CaelestisElement, FinishCalendarIntent } from '@caelestis/ui/elements'
import { type HistorySource, PACE_WINDOWS } from '@caelestis/ui/progress-history'
import { warn } from '../debug.js'
import { type FinishSource, finishEvent, type ReadHistory } from '../finish-events.js'
import { type Stop, stopAll } from '../listeners.js'
import { historyReader } from '../server-history.js'
import type { ServerTemplate } from '../server-manifest.js'
import { manifestRows, onManifestChange } from '../server-manifests.js'
import { onServerStatusChange } from '../server-status.js'
import { getState } from '../settings.js'
import { serverTemplateTreeKey } from '../tree-keys.js'
import { paceWindow } from './pace-window.js'
import { applyWplaceTheme } from './theme.js'
import { serverTemplateProgress, treeFacts } from './tree-facts.js'
import { goToServerTemplate } from './tree-navigation.js'

/**
 * The finish calendar, opened from its own control (`c-finish-calendar`): every published world
 * template on a connected server, on the day it finished or its pace reaches the finish. Only
 * servers keep the progress history an estimate comes from, so Local templates have no place here.
 * It is its own element on the page, not a page of the Caelestis panel.
 */

type CalendarElement = CaelestisElement<'caelestis-finish-calendar'>

interface Source extends FinishSource {
  readonly history: HistorySource
  readonly bbox: ServerTemplate['bbox']
}

/** History reads in flight at once, so a large server doesn't crowd out the map's own requests. */
const READS_AT_ONCE = 4
const seconds = (): number => Math.floor(Date.now() / 1_000)

let element: CalendarElement | null = null
let anchor: Element | null = null
/** Each template's history by its history key, kept across opens; reads repeat on each open. */
const histories = new Map<string, ReadHistory>()
/** History keys read, being read, or queued since the calendar opened. */
const requested = new Set<string>()
const queue: Source[] = []
let reading = 0
const listeners = new Set<() => void>()

const historyKeyOf = (source: Source): string => historyKey([source.template])

const sources = (): Source[] => {
  const facts = treeFacts(WORLD_TEMPLATE_SURFACE, undefined)
  return getState().servers.flatMap((server) => {
    const rows = manifestRows(server, WORLD_TEMPLATE_SURFACE)
    const historyOf = historyReader(server, WORLD_TEMPLATE_SURFACE)
    if (rows === undefined || historyOf === undefined) return []
    return rows.templates
      .filter((template) => template.published)
      .map((template) => {
        const history = historyOf(template)
        return {
          key: serverTemplateTreeKey(server, template.id),
          name: template.name,
          finished: template.finished,
          finishedAt: template.finishedAt ?? null,
          progress: serverTemplateProgress(facts, WORLD_TEMPLATE_SURFACE, server, template),
          template: history.template,
          history,
          bbox: template.bbox,
        }
      })
  })
}

export const finishCalendarOpen = (): boolean => anchor !== null

/** Run `listener` whenever the calendar opens or closes. */
export const onFinishCalendarChange = (listener: () => void): Stop => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const render = (): void => {
  if (element === null) return
  if (anchor === null) {
    element.model = { open: false, anchor, events: [], loading: reading > 0 }
    return
  }
  // The window the panel's estimate averages over, so both give the same date.
  const chosen = paceWindow()
  const windowSeconds = PACE_WINDOWS.find((pace) => pace.key === chosen)?.seconds ?? 7 * DAY_SECONDS
  const now = seconds()
  element.model = {
    open: true,
    anchor,
    events: sources().flatMap(
      (source) =>
        finishEvent(source, histories.get(historyKeyOf(source)), now, windowSeconds) ?? [],
    ),
    loading: reading > 0,
  }
}

const readQueue = async (): Promise<void> => {
  for (let source = queue.shift(); source !== undefined; source = queue.shift()) {
    const loadedAt = seconds()
    try {
      const history = await source.history.read([source.template], {
        from: 0,
        to: progressHistoryCutoff(loadedAt),
      })
      histories.set(historyKeyOf(source), { history, loadedAt })
      render()
    } catch (error) {
      warn(`could not read progress history for ${source.name}`, String(error))
    }
  }
  reading -= 1
  render()
}

/**
 * While open, queue each unfinished template whose history has not been asked for since opening,
 * and read them a few at a time. Runs on every manifest change, so late templates join the queue.
 */
const load = (): void => {
  if (anchor === null) return
  for (const source of sources()) {
    const key = historyKeyOf(source)
    if (source.finished || requested.has(key)) continue
    requested.add(key)
    queue.push(source)
  }
  for (; reading < READS_AT_ONCE && queue.length > 0; reading += 1) void readQueue()
}

const refresh = (): void => {
  load()
  render()
}

const setAnchor = (next: Element | null): void => {
  // Reads repeat on each open, unless the last open's reads are still running.
  if (anchor === null && reading === 0) requested.clear()
  anchor = next
  refresh()
  for (const listener of listeners) listener()
}

export const closeFinishCalendar = (): void => setAnchor(null)

/** Open the calendar hanging from `from`, or close it if it already hangs there. */
export const toggleFinishCalendar = (from: Element): void =>
  setAnchor(anchor === from ? null : from)

const act = (intent: FinishCalendarIntent): void => {
  if (intent.type === 'close') {
    closeFinishCalendar()
    return
  }
  const source = sources().find(({ key }) => key === intent.key)
  if (source === undefined) return
  goToServerTemplate(source.bbox, WORLD_TEMPLATE_SURFACE)
  closeFinishCalendar()
}

const mount = (): CalendarElement => {
  const created = document.createElement('caelestis-finish-calendar')
  applyWplaceTheme(created)
  created.addEventListener('caelestis-finish-calendar-intent', (event) => act(event.detail))
  document.body.append(created)
  return created
}

/** The finish calendar feature: its menu, redrawn as progress and manifests change. */
export const startFinishCalendar = (): Stop => {
  element = mount()
  render()
  return stopAll(onServerStatusChange(refresh), onManifestChange(refresh), () => {
    closeFinishCalendar()
    element?.remove()
    element = null
  })
}
