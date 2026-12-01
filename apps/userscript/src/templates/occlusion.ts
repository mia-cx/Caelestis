import { sameTemplateSurface, TRANSPARENT_INDEX } from '@caelestis/shared'
import { getState } from '../settings.js'
import {
  isTemplateVisible,
  type PlacedTemplate,
  stackedTemplates,
  type TemplateArtwork,
} from './catalog.js'
import { horizontalSpans } from './placement.js'
import { type PixelChunk, pixelRect, type SparsePixels } from './sparse-pixels.js'

/**
 * Where templates overlap, only the top one counts.
 *
 * A pixel a visible template higher in the stack paints is not drawn from, or checked against,
 * any template under it. Each template keeps its own artwork; what the canvas draws and measures
 * is a derived copy with those pixels transparent. Coverage follows the saved stack, so a move
 * preview or the editor's draft never recomputes it while it is being dragged or edited.
 */

/** What covers a template: each visible template above it that overlaps it. */
interface Cover {
  readonly pixels: SparsePixels | null
  readonly originX: number
  readonly originY: number
  readonly width: number
  readonly height: number
  readonly wrapX: boolean
}

interface Uncovered {
  readonly covers: readonly Cover[]
  readonly artwork: TemplateArtwork
  readonly opaque: number
}

/** The last derived copy per template's pixels, let go with them. */
const derived = new WeakMap<SparsePixels, Uncovered>()

const coverOf = (template: PlacedTemplate): Cover => ({
  pixels: template.artwork.pixels,
  originX: template.originX,
  originY: template.originY,
  width: template.width,
  height: template.height,
  wrapX: template.origin === 'server' && template.wrapX,
})

const sameCovers = (left: readonly Cover[], right: readonly Cover[]): boolean =>
  left.length === right.length &&
  left.every((cover, index) => {
    const other = right[index]
    return (
      other !== undefined &&
      cover.pixels === other.pixels &&
      cover.originX === other.originX &&
      cover.originY === other.originY &&
      cover.wrapX === other.wrapX
    )
  })

const overlaps = (below: PlacedTemplate, above: PlacedTemplate): boolean =>
  below.originY < above.originY + above.height &&
  above.originY < below.originY + below.height &&
  horizontalSpans(below).some((low) =>
    horizontalSpans(above).some(
      (high) => low.worldStart < high.worldEnd && high.worldStart < low.worldEnd,
    ),
  )

/** The template's pixels with every pixel a cover paints made transparent, and how many remain. */
const uncover = (
  template: PlacedTemplate,
  pixels: SparsePixels,
  covers: readonly Cover[],
): { readonly pixels: SparsePixels; readonly opaque: number } => {
  const chunks = new Map(pixels.chunks)
  /** Chunks already copied, so the template's own artwork is never written. */
  const copied = new Set<number>()
  let cleared = 0
  for (const cover of covers) {
    if (cover.pixels === null) continue
    const top = Math.max(template.originY, cover.originY)
    const bottom = Math.min(template.originY + template.height, cover.originY + cover.height)
    for (const low of horizontalSpans(template)) {
      for (const high of horizontalSpans(cover)) {
        const left = Math.max(low.worldStart, high.worldStart)
        const right = Math.min(low.worldEnd, high.worldEnd)
        if (right <= left || bottom <= top) continue
        const width = right - left
        const above = pixelRect(
          cover.pixels,
          high.sourceStart + left - high.worldStart,
          top - cover.originY,
          width,
          bottom - top,
        )
        // The same rectangle in the template's own coordinates.
        const fromX = low.sourceStart + left - low.worldStart
        const fromY = top - template.originY
        for (const [key, chunk] of chunks) {
          const x0 = Math.max(fromX, chunk.x)
          const x1 = Math.min(fromX + width, chunk.x + chunk.width)
          const y0 = Math.max(fromY, chunk.y)
          const y1 = Math.min(fromY + bottom - top, chunk.y + chunk.height)
          if (x1 <= x0 || y1 <= y0) continue
          let target: PixelChunk = chunk
          for (let y = y0; y < y1; y++) {
            for (let x = x0; x < x1; x++) {
              if (above[(y - fromY) * width + x - fromX] === TRANSPARENT_INDEX) continue
              const at = (y - chunk.y) * chunk.width + x - chunk.x
              if (target.indices[at] === TRANSPARENT_INDEX) continue
              if (!copied.has(key)) {
                target = { ...chunk, indices: chunk.indices.slice() }
                chunks.set(key, target)
                copied.add(key)
              }
              target.indices[at] = TRANSPARENT_INDEX
              cleared++
            }
          }
        }
      }
    }
  }
  return { pixels: { ...pixels, chunks }, opaque: template.opaque - cleared }
}

/**
 * The template as the canvas counts it: its pixels under any visible template stacked above it
 * made transparent. The template itself while nothing covers it, and the same copy until its
 * pixels or what covers it change, so caches keyed on artwork identity hold.
 */
export const uncoveredTemplate = <Template extends PlacedTemplate>(
  template: Template,
): Template => {
  const pixels = template.artwork.pixels
  if (pixels === null) return template
  const stack = stackedTemplates()
  const index = stack.findIndex(({ id }) => id === template.id)
  // The editor's draft is in no stack, and nothing covers it.
  const saved = stack[index]
  if (saved === undefined) return template
  const covers: Cover[] = []
  for (const above of stack.slice(index + 1)) {
    if (
      sameTemplateSurface(above.surface, saved.surface) &&
      isTemplateVisible(above) &&
      overlaps(saved, above)
    )
      covers.push(coverOf(above))
  }
  if (covers.length === 0) return template
  let held = derived.get(pixels)
  if (held === undefined || !sameCovers(held.covers, covers)) {
    const result = uncover(saved, pixels, covers)
    held = { covers, artwork: { pixels: result.pixels }, opaque: result.opaque }
    derived.set(pixels, held)
  }
  return { ...template, artwork: held.artwork, opaque: held.opaque }
}

/** Each list's last result, by the list it was made from. */
const lists = new WeakMap<
  readonly PlacedTemplate[],
  {
    readonly stack: readonly PlacedTemplate[]
    readonly state: unknown
    readonly result: readonly PlacedTemplate[]
  }
>()

/**
 * `uncoveredTemplate` over a whole list, for renderers and scans. The same array while the list,
 * the stack and the switches are unchanged, so an idle frame allocates nothing.
 */
export const uncovered = (templates: readonly PlacedTemplate[]): readonly PlacedTemplate[] => {
  const stack = stackedTemplates()
  const state = getState()
  const held = lists.get(templates)
  if (held?.stack === stack && held.state === state) return held.result
  const mapped = templates.map(uncoveredTemplate)
  const result = mapped.every((template, index) => template === templates[index])
    ? templates
    : mapped
  lists.set(templates, { stack, state, result })
  return result
}
