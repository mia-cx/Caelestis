// @vitest-environment happy-dom
import { millis, sha256Hex, type TileKey } from '@caelestis/shared'
import { flushSync, mount, unmount } from 'svelte'
import { afterEach, expect, it, vi } from 'vitest'
import type { AppState } from '#lib/state/app.svelte.js'
import { appState, manifest, template } from '../../tests/fixtures'

const fixture = vi.hoisted(() => ({
  app: null as unknown as AppState,
  getCanvasTile: vi.fn(async () => ({ url: 'canvas', final: true })),
}))
vi.mock('#lib/api/client.js', () => ({
  getCanvasTile: fixture.getCanvasTile,
  chunkImageUrl: async () => 'chunk',
}))
vi.mock('#lib/image.js', () => ({ loadImage: async (url: string) => ({ url }) }))
vi.mock('#lib/state/app.svelte.js', async (original) => ({
  ...(await original<typeof import('#lib/state/app.svelte.js')>()),
  useApp: () => fixture.app,
}))

import TemplateCanvas from './TemplateCanvas.svelte'

let mounted: ReturnType<typeof mount> | null = null
afterEach(async () => {
  if (mounted) await unmount(mounted)
  mounted = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('asks for the canvas only near the viewport, and for a new hash once it is back there', async () => {
  let cross: (near: boolean) => void = () => {}
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(on: (entries: { isIntersecting: boolean }[]) => void) {
        cross = (near) => {
          on([{ isIntersecting: near }])
          flushSync()
        }
      }
      observe() {}
      disconnect() {}
    },
  )
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(176)
  const drawImage = vi.fn()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () =>
      ({
        canvas: { width: 1, height: 1 },
        setTransform() {},
        clearRect() {},
        drawImage,
      }) as unknown as CanvasRenderingContext2D,
  )
  const art = template({
    bbox: { minX: 100_400, minY: 100_400, maxX: 100_500, maxY: 100_450 },
    chunks: [{ tile: '100/100', hash: 'art' }],
  })
  const hear = (hash: string) => {
    const tile: TileKey = '100/100'
    fixture.app.canvas = new Map([[tile, { tile, hash, observedAt: millis(0) }]])
    flushSync()
  }
  const [first, second, third] = await Promise.all(
    ['1', '2', '3'].map((text) => sha256Hex(new TextEncoder().encode(text))),
  )
  fixture.app = appState({ manifest: manifest({ season: 4, templates: [art] }) })
  hear(first ?? '')
  mounted = mount(TemplateCanvas, { target: document.body, props: { template: art } })
  flushSync()
  expect(fixture.getCanvasTile).not.toHaveBeenCalled()

  cross(true)
  expect(fixture.getCanvasTile.mock.calls).toEqual([[4, { x: 100, y: 100 }, first]])
  await vi.waitFor(() =>
    expect(drawImage.mock.calls.map(([image]) => image.url)).toEqual(
      expect.arrayContaining(['canvas', 'chunk']),
    ),
  )

  cross(false)
  hear(second ?? '')
  hear(third ?? '')
  expect(fixture.getCanvasTile).toHaveBeenCalledTimes(1)
  cross(true)
  expect(fixture.getCanvasTile.mock.calls.slice(1)).toEqual([[4, { x: 100, y: 100 }, third]])
})
