import { flushSync, mount, unmount } from 'svelte'
import { afterEach, expect, it, vi } from 'vitest'
import type { HistorySource, ReadScopeHistory } from './history/index.js'
import ProgressHistory from './ProgressHistory.svelte'

const read = vi.fn<ReadScopeHistory>(async () => ({ archive: [], observed: [], fullArchive: [] }))

/** A folder as the tree passes it: a fresh array of fresh sources on every refresh. */
const folder = (count: number, version = 'v1'): HistorySource[] =>
  Array.from({ length: count }, (_, index) => ({
    template: { id: `t${index}`, version },
    read,
  }))

let component: ReturnType<typeof mount> | null = null
afterEach(() => {
  if (component !== null) unmount(component)
  component = null
  vi.clearAllMocks()
})

it('reads a large folder in one request while the tree keeps passing it as new arrays', async () => {
  const props = $state({
    sources: folder(181),
    progress: { completed: 0, mismatched: 0, unpainted: 0, known: 0, total: 10 },
    paceWindow: '7d' as const,
    onPaceWindow: () => {},
  })
  component = mount(ProgressHistory, { target: document.body, props })
  for (let refresh = 0; refresh < 3; refresh++) {
    props.sources = folder(181)
    flushSync()
  }
  await vi.waitFor(() => expect(document.body.textContent).toContain('No progress history yet.'))
  expect(read).toHaveBeenCalledTimes(1)
  expect(read.mock.calls[0]?.[0]).toHaveLength(181)

  props.sources = folder(181, 'v2')
  flushSync()
  expect(read).toHaveBeenCalledTimes(2)
})
