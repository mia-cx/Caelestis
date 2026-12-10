import { TILE_SIZE, type TileCoord, TRANSPARENT_INDEX } from '@caelestis/shared'
import type { PlacedTemplate } from './catalog.js'
import { sourceXAt } from './placement.js'
import { pixelAt } from './sparse-pixels.js'

/**
 * Overflow: a draft no visible template needs (docs/marker-styles.md, Overflow marker). It lands
 * outside every template, or on a pixel whose canvas colour already matches what every template
 * there asks for, so submitting it spends a charge for nothing.
 */

/**
 * Whether a draft is overflow, given the colours the visible templates covering its pixel ask for
 * and the colour the canvas already holds there.
 *
 * `asks` is null while a covering template's pixels are not in memory, and `served` is null while
 * the canvas pixel is unknown. Neither unknown marks anything: a draft is only called wasted once
 * that is certain. A pixel no template asks for needs no canvas colour to be overflow.
 */
export const isOverflowDraft = (asks: readonly number[] | null, served: number | null): boolean =>
  asks !== null &&
  (asks.length === 0 || (served !== null && asks.every((wanted) => wanted === served)))

/**
 * The colours `templates` ask for at a world pixel: one per template covering it, skipping
 * transparent pixels, which aren't part of their template. Null while a covering template's pixels are not in memory.
 */
export const asksAt = (
  templates: readonly PlacedTemplate[],
  worldX: number,
  worldY: number,
): number[] | null => {
  const asks: number[] = []
  for (const template of templates) {
    const y = worldY - template.originY
    if (y < 0 || y >= template.height) continue
    const x = sourceXAt(template, worldX)
    if (x === null) continue
    const pixels = template.artwork.pixels
    if (pixels === null) return null
    const wanted = pixelAt(pixels, x, y)
    if (wanted !== TRANSPARENT_INDEX) asks.push(wanted)
  }
  return asks
}

/** One drafted pixel of a tile: its tile-local offset, `y * TILE_SIZE + x`. */
export interface TileDrafts {
  readonly tile: TileCoord
  readonly offsets: Iterable<number>
}

/**
 * The overflow drafts of one tile, as tile-local offsets, each with the first visible template
 * asking for a colour there (null outside every template), whose appearance draws its marker. A
 * template's transparent pixel isn't part of it, so a draft there belongs to no template.
 */
export const overflowDrafts = (
  { tile, offsets }: TileDrafts,
  templates: readonly PlacedTemplate[],
  served: Uint8Array | null,
): { readonly offset: number; readonly owner: PlacedTemplate | null }[] => {
  const found: { offset: number; owner: PlacedTemplate | null }[] = []
  for (const offset of offsets) {
    const worldX = tile.x * TILE_SIZE + (offset % TILE_SIZE)
    const worldY = tile.y * TILE_SIZE + Math.floor(offset / TILE_SIZE)
    const covering = templates.filter(
      (template) =>
        worldY >= template.originY &&
        worldY < template.originY + template.height &&
        sourceXAt(template, worldX) !== null,
    )
    if (!isOverflowDraft(asksAt(covering, worldX, worldY), served?.[offset] ?? null)) continue
    const owner = covering.find((template) => asksAt([template], worldX, worldY)?.length === 1)
    found.push({ offset, owner: owner ?? null })
  }
  return found
}
