// @vitest-environment happy-dom
import type { HistoryTemplate, ScopeHistory } from '@caelestis/shared'
import type { FinishCalendarModel } from '@caelestis/ui/elements'
import { afterEach, expect, it, vi } from 'vitest'

const manifest = vi.hoisted(() => ({
  templates: [] as object[],
  changed: new Set<() => void>(),
}))
const read = vi.hoisted(() =>
  vi.fn<(templates: readonly HistoryTemplate[]) => Promise<ScopeHistory>>(),
)

vi.mock('../settings.js', () => ({
  getState: () => ({
    servers: [{ url: 'https://example.com', status: 'connected', info: null, season: null }],
  }),
}))
vi.mock('../server-manifests.js', () => ({
  manifestRows: () => ({ nodes: [], templates: manifest.templates }),
  onManifestChange: (listener: () => void) => {
    manifest.changed.add(listener)
    return () => manifest.changed.delete(listener)
  },
}))
vi.mock('../server-history.js', () => ({
  historyReader: () => (template: { id: string; version: string }) => ({
    read,
    template: { id: template.id, version: template.version },
  }),
}))
vi.mock('./tree-facts.js', () => ({
  treeFacts: () => ({}),
  serverTemplateProgress: () => ({
    completed: 0,
    mismatched: 0,
    unpainted: 10,
    known: 10,
    total: 10,
  }),
}))
vi.mock('./tree-navigation.js', () => ({ goToServerTemplate: vi.fn() }))
vi.mock('./theme.js', () => ({ applyWplaceTheme: vi.fn() }))

import { startFinishCalendar, toggleFinishCalendar } from './finish-calendar.js'

const row = (id: string) => ({
  id,
  name: id,
  version: 'v1',
  published: true,
  finished: false,
  bbox: { minX: 0, minY: 0, maxX: 1, maxY: 1 },
})
const calendar = () =>
  document.querySelector('caelestis-finish-calendar') as HTMLElement & {
    model: FinishCalendarModel
  }
const empty: ScopeHistory = { archive: [], observed: [], fullArchive: [] }
const readIds = (): string[] => read.mock.calls.map(([templates]) => templates[0]?.id ?? '')
const manifestArrives = (...ids: string[]): void => {
  manifest.templates = ids.map(row)
  for (const listener of manifest.changed) listener()
}

let stop: (() => void) | null = null
afterEach(() => {
  stop?.()
  stop = null
  manifest.templates = []
})

it('reads history for templates that arrive while it is open, and only once each', async () => {
  const pending: ((history: ScopeHistory) => void)[] = []
  read.mockImplementation(() => new Promise((resolve) => pending.push(resolve)))
  manifest.templates = [row('moon')]
  stop = startFinishCalendar()
  toggleFinishCalendar(document.body.appendChild(document.createElement('button')))
  expect(readIds()).toEqual(['moon'])

  manifestArrives('moon', 'comet')
  expect(readIds()).toEqual(['moon', 'comet'])

  for (const resolve of pending) resolve(empty)
  await vi.waitFor(() => expect(calendar().model.loading).toBe(false))
  manifestArrives('moon', 'comet')
  expect(readIds()).toEqual(['moon', 'comet'])
})
