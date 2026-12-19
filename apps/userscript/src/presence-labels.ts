import * as m from '@caelestis/i18n/messages'
import {
  claimDocumentPixels,
  type Point,
  type PresencePeer,
  type PresenceRect,
  type RegionPixelComponents,
  type RegionShapePixels,
  rectContains,
  regionPixelComponents,
  unionRect,
} from '@caelestis/shared'
import { CLAIM_OVERLAY_ID } from './claim-overlay.js'
import {
  type DeviceBox,
  framePixelAt,
  rectOnScreen,
  type ScreenProjection,
  type TileFrame,
} from './coordinates.js'
import { listenerScope, type Stop } from './listeners.js'
import { presenceCss } from './presence-colour.js'
import {
  displayedRect,
  presenceScene,
  type SceneItem,
  type SceneItemId,
  setHoveredSceneItems,
} from './presence-scene.js'
import { measureProfileDetail, recordProfileCounter, recordProfileWorkload } from './profile.js'
import { getState } from './settings.js'
import { isDrawingTiles } from './tile-frame.js'
import { MAP_CANVAS } from './wplace-dom.js'

/**
 * Name tags for what the presence layer draws, shown only for what the pointer is over.
 *
 * Text cannot go through the GL layer, so these are small DOM chips. Each sits centred just above
 * the thing it names: a peer's viewport or drafted pixels, or one self-contained piece of a claim.
 * A claim made of several separate pieces has a tag per piece, so a stroke far from the main
 * shape still says whose it is; when two pieces are so close that their tags would collide, the
 * pieces share one tag above them both, and they get their own again once zoomed in far enough
 * for the tags to fit. Nothing shows until the pointer rests on the shape, so a crowded artwork
 * stays readable.
 */

const HOST_ID = 'caelestis-presence-labels'
/** Space between the tag's bottom edge and the top of what it names, in CSS pixels. */
const GAP = 4
const INSET = 4
const TAG_HEIGHT = 17
/** Roughly the width of the chip for a text, before it exists to be measured. */
const estimateWidth = (text: string): number => Math.round(text.length * 6.6 + 12)

export interface PresenceTag {
  readonly id: SceneItemId
  /** The item that steps aside while this tag shows. */
  readonly aside: SceneItemId
  readonly text: string
  readonly colour: string
  /** Canvas rect the tag sits above. */
  readonly rect: PresenceRect
}

interface Placed extends PresenceTag {
  /** CSS pixel position of the chip's top-left corner. */
  readonly x: number
  readonly y: number
  readonly width: number
}

/**
 * A tag's element and what was last written to it. Reading an inline style back serialises it
 * (and normalises the colour, so it never matches what was set), so a tag compares against this
 * instead and a frame that changes nothing writes nothing.
 */
interface TagNode {
  readonly element: HTMLElement
  text: string
  colour: string
  transform: string
}

let host: HTMLElement | null = null
const nodes = new Map<SceneItemId, TagNode>()
let pointer: { x: number; y: number } | null = null
let unwatchPointer: Stop | null = null
/** The frame the tags were last placed against, so a pointer move can place them again. */
let placedOn: { frame: TileFrame; projection: ScreenProjection | null | undefined } | null = null
const MAX_MEASURED_LABELS = 128
const widths = new Map<string, number>()

interface ClaimPieces {
  readonly pixels: RegionShapePixels
  readonly components: RegionPixelComponents
  cluster: { readonly inputs: readonly number[]; readonly rect: PresenceRect } | null
}

/** Pieces of each display union, per mask identity, so hovering costs a lookup. */
const pieces = new Map<string, ClaimPieces>()

/** What the claim pieces' component labels hold in memory, for the profile. */
export const presenceLabelMemoryBytes = (): number =>
  [...pieces.values()].reduce((bytes, entry) => bytes + entry.components.labels.byteLength, 0)

const piecesFor = (id: string, pixels: RegionShapePixels): ClaimPieces => {
  const held = pieces.get(id)
  if (held?.pixels === pixels) return held
  const entry: ClaimPieces = {
    pixels,
    components: measureProfileDetail('Presence components', () => regionPixelComponents(pixels)),
    cluster: null,
  }
  recordProfileCounter('Presence component builds')
  recordProfileWorkload('Presence claim components', entry.components.boxes.length)
  pieces.set(id, entry)
  return entry
}

const overMap = (target: EventTarget | null): boolean =>
  target instanceof Element &&
  (target.matches(MAP_CANVAS) || target.closest(`#${CLAIM_OVERLAY_ID}`) !== null)

const watchPointer = (window: Window): void => {
  if (unwatchPointer !== null) return
  const page = listenerScope(window)
  const doc = listenerScope(window.document)
  const clearWidths = (): void => widths.clear()
  // The map draws only while something on it changes, so once it settles a pointer move would wait
  // for an unrelated frame. Place the tags again on the next animation frame instead; that redraws
  // the map only when the hovered set changes.
  let pending = 0
  const follow = (): void => {
    if (pending !== 0) return
    pending = window.requestAnimationFrame(() => {
      pending = 0
      if (placedOn !== null) renderPresenceLabels(placedOn.frame, placedOn.projection)
    })
  }
  page.addEventListener(
    'pointermove',
    (event) => {
      pointer = overMap(event.target) ? { x: event.clientX, y: event.clientY } : null
      follow()
    },
    { capture: true, passive: true },
  )
  const clear = (): void => {
    pointer = null
    follow()
  }
  page.addEventListener('pointerleave', clear, { capture: true, passive: true })
  page.addEventListener('blur', clear)
  doc.addEventListener('pointercancel', clear, { capture: true, passive: true })
  page.addEventListener('resize', clearWidths)
  window.document.fonts?.addEventListener('loadingdone', clearWidths)
  unwatchPointer = () => {
    page.stop()
    doc.stop()
    window.document.fonts?.removeEventListener('loadingdone', clearWidths)
    window.cancelAnimationFrame(pending)
    pending = 0
    pointer = null
    placedOn = null
  }
}

/** Take every tag off the page and stop following the pointer, until the next render. */
export const stopPresenceLabels = (): void => {
  removeAll()
  unwatchPointer?.()
  unwatchPointer = null
}

const ensureHost = (document: Document): HTMLElement => {
  if (host?.isConnected) return host
  widths.clear()
  host = document.getElementById(HOST_ID)
  if (host !== null) return host
  host = document.createElement('div')
  host.id = HOST_ID
  Object.assign(host.style, {
    position: 'fixed',
    inset: '0',
    pointerEvents: 'none',
    overflow: 'hidden',
    zIndex: '20',
    font: '600 11px/1.3 ui-sans-serif, system-ui, sans-serif',
  } satisfies Partial<CSSStyleDeclaration>)
  document.body.appendChild(host)
  return host
}

/** The chip's screen box above a canvas rect, in device pixels of the frame. */
const chipAbove = (
  frame: TileFrame,
  rect: PresenceRect,
  width: number,
  ratio: number,
): DeviceBox | null => {
  const screen = rectOnScreen(frame, rect)
  if (screen === null) return null
  const w = width * ratio
  const h = (TAG_HEIGHT + GAP) * ratio
  return { x: screen.x + screen.width / 2 - w / 2, y: screen.y - h, width: w, height: h }
}

const boxesTouch = (a: DeviceBox, b: DeviceBox): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

/** The box around some members of `boxes`, given at least one. */
const union = (boxes: readonly PresenceRect[], members: readonly number[]): PresenceRect =>
  members.map((member) => boxes[member] as PresenceRect).reduce(unionRect)

/**
 * The pieces of a claim that share a tag with the piece at `index`.
 *
 * A tag must not cover any piece of its own claim, and tags must not cover each other, so two
 * clusters merge when either one's tag would land on a piece of the other or on the other's tag.
 * A cluster's tag sits above the union of its members, which is above the topmost member, so it
 * can cover none of them; that is why the topmost piece wins over the largest. The merged tag may
 * reach yet another piece, so this repeats until nothing more merges. The relation is the same
 * whichever piece is hovered, and zoomed in far enough for the tags to fit in the gaps, every
 * piece is a cluster of one again.
 */
const clusterWith = (
  frame: TileFrame,
  boxes: readonly PresenceRect[],
  index: number,
  width: number,
  ratio: number,
): PresenceRect => {
  const shapes = boxes.map((box) => rectOnScreen(frame, box))
  let clusters = boxes.map((_, member) => [member])
  for (let pass = 0; pass < boxes.length; pass++) {
    const rects = clusters.map((members) => union(boxes, members))
    const chips = rects.map((rect) => chipAbove(frame, rect, width, ratio))
    const lands = (chip: ReturnType<typeof chipAbove>, members: readonly number[]): boolean =>
      chip !== null &&
      members.some((member) => {
        const shape = shapes[member]
        return shape !== null && shape !== undefined && boxesTouch(chip, shape)
      })
    let merged = false
    const next: number[][] = []
    const taken = new Set<number>()
    for (let a = 0; a < clusters.length; a++) {
      if (taken.has(a)) continue
      const group = [...(clusters[a] as number[])]
      taken.add(a)
      for (let b = a + 1; b < clusters.length; b++) {
        if (taken.has(b)) continue
        const chipA = chips[a] ?? null
        const chipB = chips[b] ?? null
        const touch =
          lands(chipA, clusters[b] as number[]) ||
          lands(chipB, clusters[a] as number[]) ||
          (chipA !== null && chipB !== null && boxesTouch(chipA, chipB))
        if (!touch) continue
        group.push(...(clusters[b] as number[]))
        taken.add(b)
        merged = true
      }
      next.push(group)
    }
    clusters = next
    if (!merged) break
  }
  return union(boxes, clusters.find((members) => members.includes(index)) ?? [index])
}

const regionText = (displayName: string, label: string): string =>
  label === '' ? `${displayName} · claimed` : `${displayName} · ${label}`

/** Keep the last hovered cluster per claim; clipping makes camera position part of its inputs. */
const clusterFor = (
  frame: TileFrame,
  held: ClaimPieces,
  index: number,
  width: number,
  ratio: number,
): PresenceRect => {
  const reference = frame.quads[0]
  const inputs = [
    index,
    width,
    ratio,
    frame.canvas.width,
    frame.canvas.height,
    reference?.x ?? 0,
    reference?.y ?? 0,
    reference?.width ?? 0,
    reference?.height ?? 0,
    reference?.tile.x ?? 0,
    reference?.tile.y ?? 0,
  ]
  const cached = held.cluster
  if (cached !== null && inputs.every((value, i) => value === cached.inputs[i])) {
    recordProfileCounter('Presence cluster cache hits')
    return cached.rect
  }
  const rect = measureProfileDetail('Presence label clustering', () =>
    clusterWith(frame, held.components.boxes, index, width, ratio),
  )
  held.cluster = { inputs, rect }
  return rect
}

/** A peer's tag, and the items it may hang from in hit order. */
interface PeerTag {
  readonly text: string
  readonly colour: string
  readonly items: readonly SceneItem[]
}

/** A peer's drafted pixels are tagged when the pointer is on them, else its viewport. */
const HIT_ORDER = ['draft', 'viewport', 'painting'] as const

/** Tags by the scene they were built from, held only as long as that scene and its masks are. */
const peerTagsFor = new WeakMap<readonly SceneItem[], readonly PeerTag[]>()

/** Every peer's tag, built once per scene rather than on every frame the pointer rests. */
const peerTags = (scene: readonly SceneItem[]): readonly PeerTag[] => {
  const held = peerTagsFor.get(scene)
  if (held !== undefined) return held
  const peers = new Map<string, { peer: PresencePeer; items: SceneItem[] }>()
  for (const item of scene) {
    if (item.source.kind !== 'peer') continue
    const { peer } = item.source
    const held = peers.get(peer.sessionId) ?? { peer, items: [] }
    held.items.push(item)
    peers.set(peer.sessionId, held)
  }
  const tags = [...peers.values()].map(({ peer, items }) => ({
    text:
      peer.draft === null
        ? peer.painter.displayName
        : `${peer.painter.displayName} · painting ${peer.draft.pixels} px`,
    colour: presenceCss(peer.painter.wplaceUserId, 0.85),
    items: HIT_ORDER.flatMap((kind) => items.filter((item) => item.kind === kind)),
  }))
  peerTagsFor.set(scene, tags)
  return tags
}

/**
 * The tags to show for a pointer at a canvas pixel: one per hovered peer, and one for the hovered
 * piece of each hovered claim (or the cluster of pieces it shares a tag with at this zoom).
 * `measure` gives a tag's width in CSS pixels; `ratio` is device pixels per CSS pixel.
 */
const presenceTagsAt = (
  frame: TileFrame,
  at: Point,
  measure: (text: string) => number = estimateWidth,
  ratio = 1,
): PresenceTag[] => {
  const scene = presenceScene()
  const tags: PresenceTag[] = []
  for (const { text, colour, items } of peerTags(scene)) {
    const hit = items.find((item) => rectContains(displayedRect(item), at))
    if (hit !== undefined)
      tags.push({ id: hit.id, aside: hit.aside, text, colour, rect: displayedRect(hit) })
  }
  for (const item of scene) {
    if (item.kind !== 'quick' || item.follows || !rectContains(item.rect, at)) continue
    tags.push({
      id: item.id,
      aside: item.aside,
      text: item.mine
        ? m.presence_quick_claim_tag()
        : m.presence_painting_here({ name: item.painter?.displayName ?? m.presence_painter() }),
      colour:
        item.painter === null
          ? 'rgba(255, 255, 255, 0.85)'
          : presenceCss(item.painter.wplaceUserId, 0.85),
      rect: item.rect,
    })
  }
  const seen = new Set<string>()
  for (const item of scene) {
    if (item.source.kind !== 'claim') continue
    const { claim } = item.source
    seen.add(claim.id)
    const pixels = claim.pixels
    if (pieces.get(claim.id)?.pixels !== pixels) pieces.delete(claim.id)
    if (!rectContains(pixels.rect, at)) continue
    const index = (at.y - pixels.rect.y) * pixels.rect.w + (at.x - pixels.rect.x)
    // A gap or subtractive hole needs no flood fill. Build pieces on the first real hit only.
    if (!pixels.mask[index]) continue
    const held = piecesFor(claim.id, pixels)
    const label = held.components.labels[index] ?? 0
    if (label === 0) continue
    // Keep a saved custom label when hovering its original claim within the display union.
    const region = claim.regions.find((region) => {
      const pixels = claimDocumentPixels(region.document)
      return (
        pixels !== null &&
        rectContains(pixels.rect, at) &&
        pixels.mask[(at.y - pixels.rect.y) * pixels.rect.w + at.x - pixels.rect.x] === 1
      )
    })
    if (region === undefined) continue
    const text = regionText(region.claimant.displayName, region.label)
    tags.push({
      id: item.id,
      aside: item.aside,
      text,
      colour: presenceCss(region.claimant.wplaceUserId, 0.85),
      rect: clusterFor(frame, held, label - 1, measure(text), ratio),
    })
  }
  for (const id of [...pieces.keys()]) if (!seen.has(id)) pieces.delete(id)
  return tags
}

const removeAll = (): void => {
  for (const node of nodes.values()) node.element.remove()
  nodes.clear()
  setHoveredSceneItems(new Set())
}

const measureWith =
  (document: Document, container: HTMLElement) =>
  (text: string): number => {
    const cached = widths.get(text)
    if (cached !== undefined) return cached
    const probe = document.createElement('span')
    Object.assign(probe.style, {
      position: 'absolute',
      visibility: 'hidden',
      padding: '1px 6px',
      whiteSpace: 'nowrap',
    } satisfies Partial<CSSStyleDeclaration>)
    probe.textContent = text
    container.appendChild(probe)
    const width = probe.offsetWidth
    recordProfileCounter('Presence label measurements')
    probe.remove()
    const measured = width > 0 ? width : estimateWidth(text)
    if (widths.size >= MAX_MEASURED_LABELS) {
      const oldest = widths.keys().next().value
      if (oldest !== undefined) widths.delete(oldest)
    }
    widths.set(text, measured)
    return measured
  }

/** Place the tags for this frame. Cheap when the pointer is off the map. */
export const renderPresenceLabels = (
  frame: TileFrame,
  projection?: ScreenProjection | null,
): void => {
  const document = frame.canvas.ownerDocument
  const window = document.defaultView
  if (window !== null) watchPointer(window)
  placedOn = { frame, projection }
  if (
    pointer === null ||
    !getState().showPresence ||
    !isDrawingTiles() ||
    frame.quads.length === 0
  ) {
    removeAll()
    return
  }
  const box =
    projection === undefined ? frame.canvas.getBoundingClientRect() : projection?.canvasBox
  if (box === undefined || box.width <= 0 || box.height <= 0) {
    removeAll()
    return
  }
  const ratioX = frame.canvas.width / box.width
  const ratioY = frame.canvas.height / box.height
  const at = framePixelAt(frame, (pointer.x - box.left) * ratioX, (pointer.y - box.top) * ratioY)
  if (at === null) {
    removeAll()
    return
  }
  const container = ensureHost(document)
  const measure = measureWith(document, container)
  const wanted = presenceTagsAt(frame, at, measure, ratioX)
  recordProfileWorkload('Presence hover labels', wanted.length)
  setHoveredSceneItems(new Set(wanted.map((tag) => tag.aside)))
  if (wanted.length === 0 && nodes.size === 0) return
  const placed: Placed[] = []
  for (const tag of wanted) {
    const screen = rectOnScreen(frame, tag.rect)
    if (screen === null) continue
    let node = nodes.get(tag.id)
    if (node === undefined) {
      const element = document.createElement('span')
      Object.assign(element.style, {
        position: 'absolute',
        left: '0',
        top: '0',
        padding: '1px 6px',
        borderRadius: '4px',
        color: '#fff',
        whiteSpace: 'nowrap',
        textShadow: '0 1px 1px rgb(0 0 0 / 0.4)',
        willChange: 'transform',
      } satisfies Partial<CSSStyleDeclaration>)
      container.appendChild(element)
      node = { element, text: '', colour: '', transform: '' }
      nodes.set(tag.id, node)
    }
    if (node.text !== tag.text) node.element.textContent = node.text = tag.text
    if (node.colour !== tag.colour) node.element.style.background = node.colour = tag.colour
    const width = measure(tag.text)
    const centre = box.left + (screen.x + screen.width / 2) / ratioX
    const top = box.top + screen.y / ratioY
    let x = Math.round(centre - width / 2)
    x = Math.min(Math.max(x, box.left + INSET), box.left + box.width - width - INSET)
    let y = Math.round(top - GAP - TAG_HEIGHT)
    // Other painters' claims are not obstacles: the chip is DOM above the GL layer, so it stays
    // anchored to its own claim and simply reads over whatever it covers.
    // Only y moves below, so the tags sharing this chip's columns are found once.
    const column = placed.filter((held) => x < held.x + held.width && held.x < x + width)
    const overlaps = (held: Placed): boolean => y < held.y + TAG_HEIGHT && held.y < y + TAG_HEIGHT
    // The edge clamp and the stack onto another tag can undo each other, so each pass
    // rechecks both until the chip stops moving.
    for (let round = 0; round < 8; round++) {
      const before = y
      // Above the map's top edge there is nowhere to go but inside, just under the edge.
      if (y < box.top + INSET)
        y = Math.round(Math.min(top + INSET, box.top + box.height - TAG_HEIGHT - INSET))
      // Tags for different things must not cover each other: stack upward on a collision.
      for (let guard = 0; guard < placed.length; guard++) {
        const other = column.find(overlaps)
        if (other === undefined) break
        y = other.y - TAG_HEIGHT - 2
      }
      if (y === before) break
    }
    placed.push({ ...tag, x, y, width })
    const transform = `translate(${x}px, ${y}px)`
    if (node.transform !== transform) node.element.style.transform = node.transform = transform
  }
  const kept = new Set(placed.map((tag) => tag.id))
  for (const [key, node] of nodes) {
    if (kept.has(key)) continue
    node.element.remove()
    nodes.delete(key)
  }
}
