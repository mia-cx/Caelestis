import { describe, expect, it } from 'vitest'
import type { CustomLayer, MapLike } from '../map-handle.js'
import { installLayerStack, LAYER_IDS, reconcileLayerStack } from './layer-stack.js'

/** A map whose style is just a draw order, bottom first, that layers are added to and moved in. */
const mapWith = (order: string[]) =>
  ({
    style: { _order: order },
    getLayer: (id: string) => (order.includes(id) ? { id } : undefined),
    addLayer: (layer: { id: string }, before?: string) => {
      order.splice(before === undefined ? order.length : order.indexOf(before), 0, layer.id)
    },
    moveLayer: (id: string, before?: string) => {
      order.splice(order.indexOf(id), 1)
      order.splice(before === undefined ? order.length : order.indexOf(before), 0, id)
    },
  }) as unknown as MapLike

/** Reconcile as frames would, until the order stops changing; the order it settles on. */
const settle = (map: MapLike, order: string[]) => {
  for (let frame = 0; frame < 10; frame++) {
    const before = order.join()
    reconcileLayerStack(map)
    if (order.join() === before) return order
  }
  throw new Error(`never settled: ${order.join()}`)
}

const TERRITORY = ['territory-canvas', 'territory-home-0', 'territory-border']

describe('the layer stack', () => {
  installLayerStack(
    Object.fromEntries(
      Object.entries(LAYER_IDS).map(([role, id]) => [role, { id } as CustomLayer]),
    ) as Record<keyof typeof LAYER_IDS, CustomLayer>,
  )

  it('keeps templates, markers and viewports over the territory tint Wplace adds after them', () => {
    const order = ['background', 'pixel-art-layer', 'pixel-hover']
    const map = mapWith(order)
    settle(map, order)
    // The event's map loads after ours, its layers going in under the crosshair.
    order.splice(order.indexOf('pixel-hover'), 0, ...TERRITORY)
    expect(settle(map, order)).toEqual([
      'background',
      LAYER_IDS.outline,
      'pixel-art-layer',
      ...TERRITORY,
      LAYER_IDS.overlay,
      LAYER_IDS.markers,
      LAYER_IDS.presence,
      'pixel-hover',
      LAYER_IDS.pickCell,
    ])
  })
})
