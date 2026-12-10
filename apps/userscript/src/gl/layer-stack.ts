import { log, warn } from '../debug.js'
import { type CustomLayer, getMap, type MapLike, onMapAttached } from '../map-handle.js'
import { onTileFrame } from '../tile-frame.js'
import {
  CROSSHAIR_LAYER,
  isDraftLayer,
  isTerritoryLayer,
  PIXEL_ART_LAYER,
} from '../wplace-raster.js'

/** Our MapLibre layers' ids, by role. */
export const LAYER_IDS = {
  outline: 'caelestis-outline',
  art: 'caelestis-art',
  overlay: 'caelestis-overlay',
  markers: 'caelestis-markers',
  tileBorders: 'caelestis-tile-borders',
  presence: 'caelestis-presence',
  measure: 'caelestis-measure',
} as const

type Role = keyof typeof LAYER_IDS

/** Where one of our layers belongs, read off the current draw order. */
interface Placement {
  /** Layers that must draw before this one. */
  readonly after: readonly string[]
  /** Layers that must draw after this one. */
  readonly before: readonly string[]
  /** Insert or move it in front of this layer; undefined is the top, null is "not yet". */
  readonly anchor: string | undefined | null
}

/**
 * The declared order, bottom to top:
 *
 *     outline < pixel-art < art < territory < overlay < Wplace's drafts < markers < tile borders
 *       < presence < measure < crosshair < pick cell
 *
 * The outline sits under Wplace's art, so painted pixels cover it. While the art outside templates
 * is hidden, our art layer stands in for Wplace's right after it, so painted pixels inside templates
 * still cover the outline and still take the territory tint. The territory event tints the
 * art with each team's colour; templates, markers and other painters' viewports go over that tint,
 * or it hides them. Wplace adds its territory layers whenever the event's map loads, before or after
 * ours, so ours move above them, and one it adds over a draft moves under the draft (`lowerTint`).
 * The overlay sits under a pixel waiting to be placed, which is what makes placing one look like it
 * covers the template; a marker annotates a pixel, so it cannot sit beneath it. Tile borders cross
 * everything on the art, and other painters' shapes cross them. The measure tool's line crosses
 * all of that, and stays under Wplace's crosshair with presence. The pick cell clears one cell to a template colour for Wplace's picker
 * to read, so it draws last of these.
 */
const placements = (order: readonly string[]): Record<Role, Placement> => {
  const present = (id: string): string | undefined => (order.includes(id) ? id : undefined)
  const pixelArt = present(PIXEL_ART_LAYER)
  const pixelArtAt = pixelArt === undefined ? -1 : order.indexOf(pixelArt)
  const crosshair = present(CROSSHAIR_LAYER)
  const crosshairAt = crosshair === undefined ? order.length : order.indexOf(crosshair)
  const tintOverArt = order.filter(
    (id, index) => isTerritoryLayer(id) && index > pixelArtAt && index < crosshairAt,
  )
  // Only drafts under the crosshair can be ordered against; one above it is out of our reach.
  const drafts = order.filter((id, index) => isDraftLayer(id) && index < crosshairAt)
  const markersAt = order.indexOf(LAYER_IDS.markers)
  const markersFollowArt =
    markersAt >= 0 && (pixelArt === undefined || markersAt > order.indexOf(pixelArt))
  const overlayAnchor = drafts[0] ?? (markersFollowArt ? LAYER_IDS.markers : crosshair)
  // The tint under where a layer goes in: one anchored below a territory layer, as the overlay is
  // before markers still under the tint, waits for that anchor to move up first.
  const tint = (anchor: string | undefined) => {
    const at = anchor === undefined ? order.length : order.indexOf(anchor)
    return order.filter((id, index) => isTerritoryLayer(id) && index < Math.min(at, crosshairAt))
  }
  return {
    outline: {
      after: [],
      before: [PIXEL_ART_LAYER],
      anchor: pixelArt ?? null,
    },
    art: {
      after: [LAYER_IDS.outline, PIXEL_ART_LAYER],
      before: [...tintOverArt, LAYER_IDS.overlay, ...drafts, CROSSHAIR_LAYER],
      // Straight after Wplace's art, wherever it is: the layer above it, or the top.
      anchor:
        pixelArt === undefined
          ? null
          : order.slice(pixelArtAt + 1).find((id) => id !== LAYER_IDS.art),
    },
    overlay: {
      after: [PIXEL_ART_LAYER, LAYER_IDS.outline, LAYER_IDS.art, ...tint(overlayAnchor)],
      before: [...drafts, LAYER_IDS.markers, CROSSHAIR_LAYER],
      anchor: overlayAnchor,
    },
    markers: {
      after: [LAYER_IDS.overlay, ...drafts, ...tint(crosshair)],
      before: [CROSSHAIR_LAYER],
      anchor: crosshair,
    },
    tileBorders: {
      after: [LAYER_IDS.markers, ...drafts, ...tint(crosshair)],
      before: [LAYER_IDS.presence, CROSSHAIR_LAYER],
      anchor: present(LAYER_IDS.presence) ?? crosshair ?? null,
    },
    presence: {
      after: [PIXEL_ART_LAYER, LAYER_IDS.markers, ...tint(crosshair)],
      before: [LAYER_IDS.measure, CROSSHAIR_LAYER],
      anchor: present(LAYER_IDS.measure) ?? crosshair ?? null,
    },
    measure: {
      after: [LAYER_IDS.presence, LAYER_IDS.tileBorders, ...tint(crosshair)],
      before: [CROSSHAIR_LAYER],
      anchor: crosshair ?? null,
    },
  }
}

const inPlace = (order: readonly string[], id: string, placement: Placement): boolean => {
  const at = order.indexOf(id)
  const indices = (ids: readonly string[]) =>
    ids.map((other) => order.indexOf(other)).filter((index) => index >= 0)
  return (
    indices(placement.after).every((index) => index < at) &&
    indices(placement.before).every((index) => index > at)
  )
}

let stack: Record<Role, CustomLayer> | null = null

/**
 * Move any territory layer Wplace put above one of its drafts back under the first: Wplace inserts
 * both under its crosshair, so a score wave that arrives while a pixel waits to be placed lands over
 * the draft, and the overlay, which stays under the draft, would sit beneath the wave.
 */
const lowerTint = (map: MapLike): void => {
  const order = map.style?._order ?? []
  const crosshairAt = order.includes(CROSSHAIR_LAYER)
    ? order.indexOf(CROSSHAIR_LAYER)
    : order.length
  const draft = order.find((id, index) => isDraftLayer(id) && index < crosshairAt)
  if (draft === undefined) return
  const draftAt = order.indexOf(draft)
  const above = order.filter(
    (id, index) => isTerritoryLayer(id) && index > draftAt && index < crosshairAt,
  )
  for (const id of above) {
    try {
      map.moveLayer(id, draft)
      log(`${id} moved under Wplace's draft`)
    } catch (error) {
      warn(`could not move ${id}`, String(error))
    }
  }
}

/**
 * Add whichever of our layers the map lacks, and move any that are out of order.
 *
 * A Wplace theme change swaps the basemap style. MapLibre keeps custom layers across that diff but
 * keeps their numeric position too, and the basemaps differ in length, so a layer can land below
 * `pixel-art-layer`: it still renders, but before the tile quads it needs are recorded. Wplace also
 * adds a draft layer per tile being painted, and its territory layers once the event's map loads,
 * above ours. Being present is therefore not enough.
 *
 * Each layer is reconciled on its own, bottom first, so one failure leaves the others in place.
 */
export const reconcileLayerStack = (map: MapLike): void => {
  if (stack === null) return
  lowerTint(map)
  for (const role of Object.keys(LAYER_IDS) as Role[]) {
    const layer = stack[role]
    try {
      const order = map.style?._order ?? []
      const placement = placements(order)[role]
      if (map.getLayer(layer.id) === undefined) {
        if (placement.anchor === null) continue
        map.addLayer(layer, placement.anchor)
        log(
          `${layer.id} inserted ${placement.anchor === undefined ? 'on top' : `before ${placement.anchor}`}`,
        )
        continue
      }
      if (placement.anchor === null || inPlace(order, layer.id, placement)) continue
      map.moveLayer(layer.id, placement.anchor)
      log(`${layer.id} moved back into place`)
    } catch (error) {
      warn(`could not place ${layer.id}`, String(error))
    }
  }
}

/**
 * Keep our layers in Wplace's map: added once its style loads, and checked on every frame that
 * carries tiles. The check reads the draw order and moves nothing while it is right.
 *
 * Not on `styledata`: moving a layer fires it, and Wplace answers it by moving its own layers, so the
 * two would take turns for as long as the tab lasts.
 */
export const installLayerStack = (layers: Record<Role, CustomLayer>): void => {
  stack = layers
  onMapAttached(reconcileLayerStack)
  onTileFrame(() => {
    const map = getMap()
    if (map !== null) reconcileLayerStack(map)
  })
}
