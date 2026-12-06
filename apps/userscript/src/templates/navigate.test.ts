import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.resetModules()
  vi.doUnmock('../map-handle.js')
})

/** `navigateTo` with Wplace's map as the capture left it, and the page URL it would set. */
const withMap = async (map: unknown) => {
  vi.doMock('../map-handle.js', () => ({ getMap: () => map }))
  const { navigateTo } = await import('./navigate.js')
  const before = window.location.href
  return { navigateTo, moved: () => window.location.href !== before }
}

const target = { x: 1_000_000, y: 1_000_000, width: 40, height: 40 }

it.each([
  ['no map', null],
  ['a detached map', { getCanvas: () => ({ isConnected: false }), flyTo: vi.fn() }],
  [
    'a map that fails to fly',
    {
      getCanvas: () => ({ isConnected: true }),
      flyTo: () => {
        throw new Error('torn down')
      },
    },
  ],
])('stays on the page with %s when a reload is not allowed', async (_, map) => {
  const { navigateTo, moved } = await withMap(map)
  expect(navigateTo(target, { reload: false })).toBe(false)
  expect(moved()).toBe(false)
})

it('flies a live map', async () => {
  const flyTo = vi.fn()
  const { navigateTo } = await withMap({ getCanvas: () => ({ isConnected: true }), flyTo })
  expect(navigateTo(target, { reload: false })).toBe(true)
  expect(flyTo).toHaveBeenCalledOnce()
  // Web Mercator: world pixel 1,000,000 of 2,048,000 on both axes.
  const [lng, lat] = flyTo.mock.calls[0]?.[0].center ?? []
  expect(lng).toBeCloseTo(-4.21875, 6)
  expect(lat).toBeCloseTo(4.214943, 6)
})
