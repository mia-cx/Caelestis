import { sameTemplateSurface, TRANSPARENT_INDEX } from '@caelestis/shared'
import { warn } from '../debug.js'
import { getState } from '../settings.js'
import {
  appearanceOf,
  isTemplateVisible,
  type PlacedTemplate,
  stackedTemplates,
  type TemplateArtwork,
  wrapsX,
} from './catalog.js'
import { claimedHiddenFor } from './colour-filter.js'
import { horizontalSpans } from './placement.js'
import { templateChunks } from './residency.js'
import type { PixelChunk, SparsePixels } from './sparse-pixels.js'

/**
 * Where templates overlap, only the top one counts.
 *
 * A pixel a visible template higher in the stack paints is not drawn from, or checked against,
 * any template under it. A colour switched off by hand claims nothing, so it covers nothing; one
 * hidden only to follow the selected colour still covers, as it still counts. Each template keeps
 * its own artwork; what the canvas draws and measures is a derived copy with covered pixels
 * transparent. Coverage follows the saved stack, so a move preview or the editor's draft never
 * recomputes it while it is being dragged or edited.
 */

/** A visible template above another that overlaps it, and the colours it claims nothing with. */
interface Cover {
  readonly template: PlacedTemplate
  readonly unclaimed: readonly number[]
}

interface Uncovered {
  readonly originX: number
  readonly originY: number
  readonly covers: readonly Cover[]
  /** Which covers were evicted when this was made, and so covered nothing yet. */
  readonly evicted: readonly boolean[]
  /** The derived artwork, or null when the covers clear none of the template's pixels. */
  readonly artwork: TemplateArtwork | null
  readonly opaque: number
}

/**
 * The last derived copy per template artwork. Artwork is replaced, never edited, so its identity
 * stands for its pixels, and coverage survives either side leaving memory and coming back.
 */
const derived = new WeakMap<TemplateArtwork, Uncovered>()
/** Every derived artwork, so a copy handed back in is never derived again. */
const derivedArtworks = new WeakSet<TemplateArtwork>()
/** Evicted covers already asked to load, so a failing load is not retried every frame. */
const requested = new WeakSet<TemplateArtwork>()

const sameCover = (cover: Cover, other: Cover | undefined): boolean =>
  other !== undefined &&
  cover.template.artwork === other.template.artwork &&
  cover.template.originX === other.template.originX &&
  cover.template.originY === other.template.originY &&
  wrapsX(cover.template) === wrapsX(other.template) &&
  cover.unclaimed.length === other.unclaimed.length &&
  cover.unclaimed.every((index, at) => other.unclaimed[at] === index)

/** Whether `held` still describes `template` under `covers`. */
const holds = (held: Uncovered, template: PlacedTemplate, covers: readonly Cover[]): boolean =>
  held.originX === template.originX &&
  held.originY === template.originY &&
  held.covers.length === covers.length &&
  covers.every(
    (cover, index) =>
      sameCover(cover, held.covers[index]) &&
      // A cover that was evicted then and has loaded since now covers something.
      !(held.evicted[index] === true && cover.template.artwork.pixels !== null),
  )

const overlaps = (below: PlacedTemplate, above: PlacedTemplate): boolean =>
  below.originY < above.originY + above.height &&
  above.originY < below.originY + below.height &&
  horizontalSpans(below).some((low) =>
    horizontalSpans(above).some(
      (high) => low.worldStart < high.worldEnd && high.worldStart < low.worldEnd,
    ),
  )

/**
 * The template's pixels with every pixel a cover claims made transparent, and how many remain.
 * Walks painted chunk against painted chunk, so empty space in either costs nothing.
 */
const uncover = (
  template: PlacedTemplate,
  pixels: SparsePixels,
  covers: readonly Cover[],
): { readonly pixels: SparsePixels; readonly opaque: number } => {
  const chunks = new Map(pixels.chunks)
  /** Chunks already copied, so the template's own artwork is never written. */
  const copied = new Set<number>()
  let cleared = 0
  for (const { template: cover, unclaimed } of covers) {
    const above = cover.artwork.pixels
    if (above === null) continue
    const ignored = new Set(unclaimed)
    for (const low of horizontalSpans(template)) {
      for (const high of horizontalSpans(cover)) {
        const left = Math.max(low.worldStart, high.worldStart)
        const right = Math.min(low.worldEnd, high.worldEnd)
        if (right <= left) continue
        for (const top of above.chunks.values()) {
          // Both chunks' world positions within these spans.
          const topX = high.worldStart - high.sourceStart + top.x
          const topY = cover.originY + top.y
          for (const [key, own] of chunks) {
            const ownX = low.worldStart - low.sourceStart + own.x
            const ownY = template.originY + own.y
            const x0 = Math.max(left, topX, ownX)
            const x1 = Math.min(right, topX + top.width, ownX + own.width)
            const y0 = Math.max(topY, ownY)
            const y1 = Math.min(topY + top.height, ownY + own.height)
            if (x1 <= x0 || y1 <= y0) continue
            let target: PixelChunk = own
            for (let y = y0; y < y1; y++) {
              for (let x = x0; x < x1; x++) {
                const index = top.indices[(y - topY) * top.width + x - topX] ?? TRANSPARENT_INDEX
                if (index === TRANSPARENT_INDEX || ignored.has(index)) continue
                const at = (y - ownY) * own.width + x - ownX
                if (target.indices[at] === TRANSPARENT_INDEX) continue
                if (!copied.has(key)) {
                  target = { ...own, indices: own.indices.slice() }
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
  }
  return { pixels: { ...pixels, chunks }, opaque: template.opaque - cleared }
}

/** Ask an evicted cover's pixels back once, so coverage can be worked out when they arrive. */
const requestCover = (cover: PlacedTemplate): void => {
  if (requested.has(cover.artwork)) return
  requested.add(cover.artwork)
  templateChunks(cover).catch((error: unknown) =>
    warn(`could not load ${cover.name} to find what it covers`, String(error)),
  )
}

/**
 * The template as the canvas counts it: its pixels under any visible template stacked above it
 * made transparent. The template itself while nothing covers it, and the same copy until its
 * artwork, its place or what covers it change, so caches keyed on artwork identity hold. A copy
 * passed back in comes back as it is.
 */
export const uncoveredTemplate = <Template extends PlacedTemplate>(
  template: Template,
): Template => {
  const artwork = template.artwork
  if (derivedArtworks.has(artwork)) return template
  const pixels = artwork.pixels
  if (pixels === null) {
    // Let an evicted template's copy go with its pixels.
    derived.delete(artwork)
    return template
  }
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
      covers.push({ template: above, unclaimed: claimedHiddenFor(appearanceOf(above)) })
  }
  if (covers.length === 0) return template
  let held = derived.get(artwork)
  if (held === undefined || !holds(held, saved, covers)) {
    const evicted = covers.map((cover) => cover.template.artwork.pixels === null)
    covers.forEach((cover, at) => {
      if (evicted[at] === true) requestCover(cover.template)
    })
    const result = uncover(saved, pixels, covers)
    const cleared = result.opaque < saved.opaque
    held = {
      originX: saved.originX,
      originY: saved.originY,
      covers,
      evicted,
      artwork: cleared ? { pixels: result.pixels } : null,
      opaque: result.opaque,
    }
    if (held.artwork !== null) derivedArtworks.add(held.artwork)
    derived.set(artwork, held)
  }
  return held.artwork === null
    ? template
    : { ...template, artwork: held.artwork, opaque: held.opaque }
}

/** A template's uncovered chunks, read back from disk first when it was evicted. */
export const uncoveredChunks = async (template: PlacedTemplate): Promise<SparsePixels> => {
  const pixels = await templateChunks(template)
  return uncoveredTemplate(template).artwork.pixels ?? pixels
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
