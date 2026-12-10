import { sameTemplateSurface, TRANSPARENT_INDEX } from '@caelestis/shared'
import { warn } from '../debug.js'
import { getState } from '../settings.js'
import {
  appearanceOf,
  isTemplateVisible,
  notifyLocalChange,
  type PlacedTemplate,
  stackedTemplates,
  type TemplateArtwork,
  templateDraft,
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
  /** Its pixels, or null while evicted. */
  readonly pixels: SparsePixels | null
}

/** A cover as the cache remembers it: without its pixels, so evicting it lets them go. */
type CoverKey = Omit<Cover, 'pixels'>

interface Uncovered {
  readonly originX: number
  readonly originY: number
  readonly covers: readonly CoverKey[]
  /** Which covers were evicted when this was made, and so covered nothing yet. */
  readonly evicted: readonly boolean[]
  /** The derived artwork, or null when the covers clear none of the template's pixels. */
  readonly artwork: TemplateArtwork | null
  readonly opaque: number
  /**
   * The copy handed out per template object, so lists rebuilt around it keep its identity. It
   * lives with this entry, so dropping the entry lets the copy's pixels go too.
   */
  readonly shown: WeakMap<PlacedTemplate, PlacedTemplate>
}

/**
 * The last derived copy per template artwork. Artwork is replaced, never edited, so its identity
 * stands for its pixels, and coverage survives either side leaving memory and coming back.
 */
const derived = new WeakMap<TemplateArtwork, Uncovered>()
/** Every derived artwork, so a copy handed back in is never derived again. */
const derivedArtworks = new WeakSet<TemplateArtwork>()
/** Reads of evicted covers in flight, so each cover is read once at a time. */
const coverReads = new WeakMap<TemplateArtwork, Promise<SparsePixels>>()
/** Copies whose missing covers are being read, so each is finished once. */
const completing = new WeakSet<Uncovered>()
/** How long a cover that failed to load waits before it is asked for again. */
const COVER_RETRY_MS = 30_000
/** When each cover last failed to load, so a broken one is not retried every frame. */
const failedAt = new WeakMap<TemplateArtwork, number>()

const sameCover = (cover: CoverKey, other: CoverKey | undefined): boolean =>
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
      !(held.evicted[index] === true && cover.pixels !== null),
  )

/** The covers `held` was made without that are still out of memory. */
const stillEvicted = (held: Uncovered): PlacedTemplate[] =>
  held.covers
    .filter(
      (cover, index) => held.evicted[index] === true && cover.template.artwork.pixels === null,
    )
    .map(({ template }) => template)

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
  for (const { template: cover, unclaimed, pixels: above } of covers) {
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

/** Read an evicted cover back from disk, or null while a failed read waits out its backoff. */
const readCover = (cover: PlacedTemplate): Promise<SparsePixels> | null => {
  const artwork = cover.artwork
  const running = coverReads.get(artwork)
  if (running !== undefined) return running
  if (performance.now() - (failedAt.get(artwork) ?? Number.NEGATIVE_INFINITY) < COVER_RETRY_MS)
    return null
  const read = templateChunks(cover)
  coverReads.set(artwork, read)
  read.then(
    () => coverReads.delete(artwork),
    (error: unknown) => {
      coverReads.delete(artwork)
      failedAt.set(artwork, performance.now())
      warn(`could not load ${cover.name} to find what it covers`, String(error))
    },
  )
  return read
}

const isResident = (template: PlacedTemplate): boolean => template.artwork.pixels !== null

/** Work out and remember a template's copy under `covers`. */
const derive = (
  artwork: TemplateArtwork,
  saved: PlacedTemplate,
  pixels: SparsePixels,
  covers: readonly Cover[],
): Uncovered => {
  const result = uncover(saved, pixels, covers)
  const held: Uncovered = {
    originX: saved.originX,
    originY: saved.originY,
    covers: covers.map(({ template, unclaimed }) => ({ template, unclaimed })),
    evicted: covers.map((cover) => cover.pixels === null),
    artwork: result.opaque < saved.opaque ? { pixels: result.pixels } : null,
    opaque: result.opaque,
    shown: new WeakMap(),
  }
  if (held.artwork !== null) derivedArtworks.add(held.artwork)
  derived.set(artwork, held)
  return held
}

/**
 * Finish a copy made while covers were evicted, from their pixels read back from disk. The read
 * pixels are used once and let go, so this works even when memory has no room to keep them.
 */
const complete = (template: PlacedTemplate, held: Uncovered): void => {
  const missing = stillEvicted(held)
  if (missing.length === 0 || completing.has(held)) return
  const reads: Promise<SparsePixels>[] = []
  for (const cover of missing) {
    const read = readCover(cover)
    // A cover whose last read failed is asked for again on a later call, after its backoff.
    if (read === null) return
    reads.push(read)
  }
  completing.add(held)
  Promise.all(reads).then(
    (loaded) => {
      // Covers memory kept are already announced, and the next read recomputes with them.
      if (derived.get(template.artwork) !== held || missing.every(isResident)) return
      const pixels = template.artwork.pixels
      const place = placeInStack(template)
      if (pixels === null || place === null) return
      const read = new Map(missing.map((cover, index) => [cover.artwork, loaded[index] ?? null]))
      const covers = place.covers.map((cover) => ({
        ...cover,
        pixels: cover.pixels ?? read.get(cover.template.artwork) ?? null,
      }))
      derive(template.artwork, place.saved, pixels, covers)
      notifyLocalChange()
    },
    // The failed read was reported; a later call retries after its backoff.
    () => completing.delete(held),
  )
}

/** A saved template and the visible templates above it that overlap it, bottom to top. */
interface StackPlace {
  readonly saved: PlacedTemplate
  readonly above: readonly PlacedTemplate[]
}

/**
 * Each template's place in one saved stack under one state, worked out the first time it is asked
 * for. Renderers ask for every template every frame, and walking the stack each time checked every
 * template above it for visibility: quadratic in the library, on every frame.
 *
 * Keyed on everything visibility reads: the stack changes with the order, folders, servers, server
 * nodes and templates, the state with every visibility switch, and the editor's draft shows a
 * template with its id whatever its folders say.
 */
let places:
  | {
      readonly stack: readonly PlacedTemplate[]
      readonly state: unknown
      readonly draftId: string | undefined
      readonly index: ReadonlyMap<string, number>
      readonly visible: (boolean | undefined)[]
      readonly byId: Map<string, StackPlace | null>
    }
  | undefined

const stackPlaces = () => {
  const stack = stackedTemplates()
  const state = getState()
  const draftId = templateDraft()?.id
  if (places?.stack === stack && places.state === state && places.draftId === draftId) return places
  const index = new Map<string, number>()
  stack.forEach(({ id }, at) => {
    if (!index.has(id)) index.set(id, at)
  })
  places = { stack, state, draftId, index, visible: [], byId: new Map() }
  return places
}

/** Where a template sits in the saved stack, and the visible templates above it that overlap it. */
const placeInStack = (
  template: PlacedTemplate,
): { readonly saved: PlacedTemplate; readonly covers: readonly Cover[] } | null => {
  const held = stackPlaces()
  let place = held.byId.get(template.id)
  if (place === undefined) {
    const index = held.index.get(template.id)
    // The editor's draft is in no stack, and nothing covers it.
    const saved = index === undefined ? undefined : held.stack[index]
    if (index === undefined || saved === undefined) place = null
    else {
      const above: PlacedTemplate[] = []
      for (let at = index + 1; at < held.stack.length; at++) {
        const candidate = held.stack[at] as PlacedTemplate
        if (!sameTemplateSurface(candidate.surface, saved.surface)) continue
        held.visible[at] ??= isTemplateVisible(candidate)
        if (held.visible[at] && overlaps(saved, candidate)) above.push(candidate)
      }
      place = { saved, above }
    }
    held.byId.set(template.id, place)
  }
  if (place === null) return null
  return {
    saved: place.saved,
    // Pixels come and go with eviction, so each call reads them afresh.
    covers: place.above.map((above) => ({
      template: above,
      unclaimed: claimedHiddenFor(appearanceOf(above)),
      pixels: above.artwork.pixels,
    })),
  }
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
  const place = placeInStack(template)
  if (place === null || place.covers.length === 0) {
    derived.delete(artwork)
    return template
  }
  const { saved, covers } = place
  let held = derived.get(artwork)
  if (held === undefined || !holds(held, saved, covers))
    held = derive(artwork, saved, pixels, covers)
  complete(template, held)
  if (held.artwork === null) return template
  const known = held.shown.get(template)
  if (known !== undefined) return known as Template
  const shown = { ...template, artwork: held.artwork, opaque: held.opaque }
  held.shown.set(template, shown)
  return shown
}

/**
 * A template's uncovered chunks for a one-off read, such as a colour search. It and every template
 * covering it are read back from disk first when evicted, even if memory cannot keep them.
 */
export const uncoveredChunks = async (template: PlacedTemplate): Promise<SparsePixels> => {
  const place = placeInStack(template)
  const pixels = await templateChunks(place?.saved ?? template)
  if (place === null || place.covers.length === 0) return pixels
  const covers = await Promise.all(
    place.covers.map(async (cover) => ({
      ...cover,
      pixels: cover.pixels ?? (await templateChunks(cover.template)),
    })),
  )
  return uncover(place.saved, pixels, covers).pixels
}

/** Each list's last result, by the list it was made from. */
const lists = new WeakMap<
  readonly PlacedTemplate[],
  {
    readonly stack: readonly PlacedTemplate[]
    readonly state: unknown
    readonly result: readonly PlacedTemplate[]
    /** Whether a copy in it still waits on an evicted cover, so each call asks again. */
    readonly waiting: boolean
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
  if (held?.stack === stack && held.state === state && !held.waiting) return held.result
  const mapped = templates.map(uncoveredTemplate)
  const result = mapped.every((template, index) => template === templates[index])
    ? templates
    : mapped
  const waiting = templates.some((template) => {
    const copy = derived.get(template.artwork)
    return copy !== undefined && stillEvicted(copy).length > 0
  })
  lists.set(templates, { stack, state, result, waiting })
  return result
}
