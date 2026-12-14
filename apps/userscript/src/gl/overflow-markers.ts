import { TILE_SIZE, tileKey, WORLD_TEMPLATE_SURFACE } from '@caelestis/shared'
import { registerDebugEntry } from '../console-api.js'
import type { TileQuad } from '../coordinates.js'
import { draftedPixelOffsets, draftedTiles, nativeDraftPixelAt } from '../draft-pixels.js'
import { featureOn } from '../feature-switches.js'
import { canvasPixelAt } from '../map-view.js'
import { getSurfaceAppearance } from '../settings.js'
import { toRgbUnit } from '../templates/appearance.js'
import {
  appearanceOf,
  displayTemplatesForSurface,
  isTemplateVisible,
  type PlacedTemplate,
} from '../templates/catalog.js'
import { MarkList, markSeed } from '../templates/mark-list.js'
import { packMismatchMark } from '../templates/mismatch-marks.js'
import { uncovered } from '../templates/occlusion.js'
import { asksAt, isOverflowDraft, overflowDrafts } from '../templates/overflow.js'
import { ensureTilePixels, tilePixels } from '../tile-pixels.js'
import { isPaintOpen } from '../wplace-paint.js'
import type { MarkerDrawStyle } from './marker-renderer.js'

const visibleTemplates = (): PlacedTemplate[] =>
  uncovered(displayTemplatesForSurface(WORLD_TEMPLATE_SURFACE)).filter(isTemplateVisible)

/**
 * `__caelestis.overflow()`: the overflow drafts on the map, as world pixels. With a screen point
 * in CSS pixels, what decides that pixel: the colours its templates ask for, the canvas colour,
 * the draft there, and whether a draft there is overflow.
 */
export const installOverflowDiagnostics = (): void => {
  registerDebugEntry('overflow', (clientX?: number, clientY?: number) => {
    const templates = visibleTemplates()
    if (clientX !== undefined && clientY !== undefined) {
      const point = canvasPixelAt(clientX, clientY)
      if (point === null) return null
      const pixel = { x: Math.floor(point.x), y: Math.floor(point.y) }
      const tile = { x: Math.floor(pixel.x / TILE_SIZE), y: Math.floor(pixel.y / TILE_SIZE) }
      const offset = (pixel.y % TILE_SIZE) * TILE_SIZE + (pixel.x % TILE_SIZE)
      const asks = asksAt(templates, pixel.x, pixel.y)
      const served = tilePixels(tile)?.[offset] ?? null
      return {
        ...pixel,
        // Which visible templates cover it, and whether their pixels are in memory to ask.
        templates: templates
          .filter((template) => asksAt([template], pixel.x, pixel.y)?.length !== 0)
          .map((template) => ({ name: template.name, loaded: template.artwork.pixels !== null })),
        asks,
        served,
        draft: nativeDraftPixelAt(tile, offset),
        overflow: isOverflowDraft(asks, served),
      }
    }
    return draftedTiles().flatMap((tile) =>
      overflowDrafts({ tile, offsets: draftedPixelOffsets(tile) }, templates, tilePixels(tile)).map(
        ({ offset, owner }) => ({
          x: tile.x * TILE_SIZE + (offset % TILE_SIZE),
          y: tile.y * TILE_SIZE + Math.floor(offset / TILE_SIZE),
          template: owner?.name ?? null,
        }),
      ),
    )
  })
}

/** One tile's overflow markers in one appearance, ready for the marker renderer. */
export interface OverflowWork {
  readonly tile: TileQuad
  readonly marks: MarkList
  readonly style: MarkerDrawStyle
  readonly fade: number
}

/**
 * Each tile's lists by tile and owner, kept while their marks stay the same, so the renderer keeps
 * their GPU copies instead of uploading a new list every frame.
 */
const held = new Map<string, { readonly packed: string; readonly list: MarkList }>()

/**
 * The overflow markers on `tiles` while Wplace's paint mode is open: every draft no visible
 * template needs. A draft over a template is drawn in that template's overflow style, and one
 * outside every template in the world's default style, each only while its switch is on.
 */
export const overflowWork = (
  tiles: readonly TileQuad[],
  fade: number,
): { readonly work: OverflowWork[]; readonly deferred: boolean } => {
  if (!isPaintOpen() || !featureOn('overflow-markers')) {
    held.clear()
    return { work: [], deferred: false }
  }
  const templates = visibleTemplates()
  const world = getSurfaceAppearance(WORLD_TEMPLATE_SURFACE)
  const work: OverflowWork[] = []
  const used = new Set<string>()
  let deferred = false
  for (const tile of tiles) {
    const offsets = [...draftedPixelOffsets(tile.tile)]
    if (offsets.length === 0) continue
    const served = tilePixels(tile.tile)
    // A tile decoded before paint mode opened was never captured; read it, and redraw once it is.
    if (served === null && ensureTilePixels(tile.tile)) deferred = true
    const byOwner = new Map<PlacedTemplate | null, number[]>()
    for (const { offset, owner } of overflowDrafts(
      { tile: tile.tile, offsets },
      templates,
      served,
    )) {
      const marks = byOwner.get(owner) ?? []
      marks.push(packMismatchMark(offset % TILE_SIZE, Math.floor(offset / TILE_SIZE), 0))
      byOwner.set(owner, marks)
    }
    for (const [owner, marks] of byOwner) {
      const appearance = owner === null ? world : appearanceOf(owner)
      if (!appearance.markOverflow) continue
      const key = `${tileKey(tile.tile)}:${owner?.id ?? ''}`
      used.add(key)
      const packed = marks.join(',')
      let kept = held.get(key)
      if (kept?.packed !== packed) {
        kept = { packed, list: MarkList.of(marks, markSeed(tile.tile.x, tile.tile.y)) }
        held.set(key, kept)
      }
      const marker = appearance.overflowMarker
      work.push({
        tile,
        marks: kept.list,
        style: {
          marker,
          colour: toRgbUnit(marker.colour),
          otherColour: null,
          otherOpacity: 1,
          selected: -1,
        },
        fade,
      })
    }
  }
  for (const key of held.keys()) if (!used.has(key)) held.delete(key)
  return { work, deferred }
}

/** Whether overflow reads this tile's canvas pixels: paint mode is open and it holds a draft. */
export const holdsOverflow = (tile: TileQuad): boolean =>
  isPaintOpen() && !draftedPixelOffsets(tile.tile).next().done
