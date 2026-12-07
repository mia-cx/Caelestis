import { flushSync, mount, unmount } from 'svelte'
import { afterEach, expect, it, vi } from 'vitest'
import type { HistoryReads, HistorySource } from './history/index.js'
import ProgressHistory from './ProgressHistory.svelte'

const reads = {
  archive: vi.fn<HistoryReads['archive']>(async () => ({ basis: null, samples: [] })),
  progress: vi.fn<HistoryReads['progress']>(() => async () => []),
} satisfies HistoryReads

const sources = (): HistorySource[] => [{ template: { id: 'a', version: 'v1' }, reads }]

let component: ReturnType<typeof mount> | null = null
afterEach(() => {
  if (component !== null) unmount(component)
  component = null
  vi.clearAllMocks()
})

it('reads a scope once while the tree keeps passing it as new arrays', async () => {
  const props = $state({
    sources: sources(),
    progress: { completed: 0, mismatched: 0, unpainted: 0, known: 0, total: 10 },
    paceWindow: '7d' as const,
    onPaceWindow: () => {},
  })
  component = mount(ProgressHistory, { target: document.body, props })
  for (let refresh = 0; refresh < 3; refresh++) {
    props.sources = sources()
    flushSync()
  }
  await vi.waitFor(() => expect(document.body.textContent).toContain('No progress history yet.'))
  expect(reads.archive).toHaveBeenCalledTimes(1)

  props.sources = [{ template: { id: 'a', version: 'v2' }, reads }]
  flushSync()
  expect(reads.archive).toHaveBeenCalledTimes(2)
})
