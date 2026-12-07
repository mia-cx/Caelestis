import { TILE_SIZE, WORLD_TEMPLATE_SURFACE } from '@caelestis/shared'
import { onSpriteLoad } from '@caelestis/ui/elements'
import type { TileQuad } from '../coordinates.js'
import { count, warn } from '../debug.js'
import { getMap } from '../map-handle.js'
import { redraw, requestMapFrame } from '../map-view.js'
import { overlayPeekFade } from '../overlay-peek.js'
import {
  isProfileEnabled,
  measureProfile,
  profileGpu,
  recordProfileWorkload,
  registerProfileMemorySource,
} from '../profile.js'
import { getState } from '../settings.js'
import {
  displayTemplatesForSurface,
  isTemplateVisible,
  type PlacedTemplate,
} from '../templates/catalog.js'
import type { MarkList } from '../templates/mark-list.js'
import { pixelAccounting } from '../templates/mismatch.js'
import { uncovered } from '../templates/occlusion.js'
import { horizontalSpans } from '../templates/placement.js'
import { currentQuads, isDrawingTiles } from '../tile-frame.js'
import { holdTilePixels, onTileLoadsChange } from '../tile-pixels.js'
import { selectedColour } from '../wplace-paint.js'
import { LAYER_IDS } from './layer-stack.js'
import { markerDensityMemoryBytes, visibleListPoints, visibleSourceRect } from './marker-density.js'
import { budgetMarkers, markerStyles } from './marker-frame.js'
import { type MarkerDrawStyle, MarkerRenderer } from './marker-renderer.js'
import { holdsOverflow, installOverflowDiagnostics, overflowWork } from './overflow-markers.js'
import { worldRenderScene } from './render-scene.js'

let worldMarkerRenderer: MarkerRenderer | null = null

const markerGpuMemoryBytes = (): number => worldMarkerRenderer?.memoryBytes() ?? 0
/**
 * Whether the last frame left a tile unanswered because its pixels had not arrived. An idle Wplace
 * map renders nothing, so the frame that answers it is asked for when a tile read can progress.
 */
let awaitingPixels = false

/** Register the world markers' memory sources, and redraw a deferred frame once pixels can arrive. */
export const installMarkerLayer = (): void => {
  registerProfileMemorySource('Marker density buffers', markerDensityMemoryBytes)
  registerProfileMemorySource('Marker GPU buffers', markerGpuMemoryBytes)
  onTileLoadsChange(() => {
    if (awaitingPixels) requestMapFrame()
  })
  // A sprite decodes after the frame that first asked for it, which drew without it.
  onSpriteLoad(redraw)
  installOverflowDiagnostics()
}

const initMarkers = (gl: WebGL2RenderingContext): void => {
  worldMarkerRenderer = new MarkerRenderer(gl)
}
const releaseMarkers = (gl: WebGL2RenderingContext): void => {
  if (worldMarkerRenderer?.gl !== gl) return
  worldMarkerRenderer.dispose()
  worldMarkerRenderer = null
}

/**
 * Draw one crosshair per marked pixel of one tile.
 *
 * Each list packs tile-local x/y/wanted-index into one uint per mark. Placement comes from the
 * tile's own on-screen rect, the same rect the overlay itself is drawn on, so markers inherit
 * whatever MapLibre did to place that tile rather than being projected separately.
 */
const drawMarkers = (
  gl: WebGL2RenderingContext,
  tile: TileQuad,
  pixels: readonly MarkList[],
  style: MarkerDrawStyle,
  fade: number,
  sampleRate = 1,
): number => {
  if (worldMarkerRenderer?.gl !== gl) return 0
  return worldMarkerRenderer.draw(
    {
      x: tile.x,
      y: tile.y,
      width: tile.width,
      height: tile.height,
      pixelWidth: TILE_SIZE,
      pixelHeight: TILE_SIZE,
    },
    pixels,
    style,
    fade,
    sampleRate,
  )
}

/** Every marked pixel of every template that asks for it, over every tile on screen. */
const drawVisible = (
  gl: WebGL2RenderingContext,
  peek: { readonly opacity: number; readonly done: boolean },
): void => {
  const tiles = isDrawingTiles() ? currentQuads() : []
  if (tiles.length === 0) {
    holdTilePixels([])
    awaitingPixels = false
    return
  }
  const now = performance.now()
  const selected = selectedColour() ?? -1
  const sceneTemplates = worldRenderScene.advanceTemplates(
    uncovered(displayTemplatesForSurface(WORLD_TEMPLATE_SURFACE)),
    WORLD_TEMPLATE_SURFACE,
    now,
    tiles,
  )
  const sceneMarkers = worldRenderScene.advanceMarkers(
    sceneTemplates.templates,
    selected >= 0 ? selected : null,
    now,
  )
  const animating = sceneTemplates.animating || sceneMarkers.animating || !peek.done
  // Everything whose markers are still worth drawing, which is not everything that asked for them.
  // Switching markers off is a destination: the marks keep drawing at falling opacity until the ramp
  // runs out. On dense artwork, thousands of marks vanishing between two frames would look like the
  // overlay breaking, with nothing saying whether they were fixed, filtered, or lost.
  const wanted: {
    template: PlacedTemplate
    appearance: (typeof sceneTemplates.templates)[number]['appearance']
    mismatchFade: number
    selectedFades: readonly { index: number; fade: number }[]
  }[] = []
  const progressOnly: PlacedTemplate[] = []
  for (const { rendered, mismatchFade, selectedFades } of sceneMarkers.templates) {
    const { template, appearance } = rendered
    const hasSelectedFade = selectedFades.some(({ fade }) => fade > 0)
    if (
      template.origin !== 'server' &&
      isTemplateVisible(template) &&
      mismatchFade === 0 &&
      !hasSelectedFade
    )
      progressOnly.push(template)
    if (mismatchFade > 0 || hasSelectedFade) {
      wanted.push({ template, appearance, mismatchFade, selectedFades })
    }
  }
  if (animating) requestMapFrame()
  if (wanted.length > 0) count('marker:layer rendered')
  // Only the tiles a template covers. Asking about a tile is not free — one whose pixels have not
  // been captured triggers a fetch and a 1000x1000 `getImageData`.
  const covers = (template: PlacedTemplate, tile: TileQuad): boolean => {
    const left = tile.tile.x * TILE_SIZE
    const top = tile.tile.y * TILE_SIZE
    if (
      !horizontalSpans(template).some(
        (span) => span.worldStart < left + TILE_SIZE && span.worldEnd > left,
      )
    )
      return false
    if (template.originY >= top + TILE_SIZE || template.originY + template.height <= top)
      return false
    return true
  }
  // Before asking for any, so capturing one this frame cannot evict another it needs. Overflow
  // compares every drafted tile with the canvas, template or not.
  holdTilePixels(
    tiles.flatMap((tile) =>
      progressOnly.some((template) => covers(template, tile)) ||
      wanted.some(({ template }) => covers(template, tile)) ||
      holdsOverflow(tile)
        ? [tile.tile]
        : [],
    ),
  )

  type Work = {
    tile: TileQuad
    marks: MarkList
    style: MarkerDrawStyle
    fade: number
  }
  const selectedWork: Work[] = []
  const mismatchWork: Work[] = []
  let deferred = false
  for (const template of progressOnly) {
    const accounting = pixelAccounting.read(template)
    for (const tile of tiles) {
      if (covers(template, tile) && !accounting.ensure(tile.tile)) deferred = true
    }
  }
  const renderBudget = getState().markerBudget
  const moving = getMap()?.isMoving() === true
  const profiling = isProfileEnabled()
  for (const { template, appearance, mismatchFade, selectedFades } of wanted) {
    const accounting = pixelAccounting.read(template)
    const styles = markerStyles(appearance, WORLD_TEMPLATE_SURFACE, selected >= 0 ? selected : null)
    for (const tile of tiles) {
      if (!covers(template, tile)) continue
      for (const selectedFade of selectedFades) {
        if (selectedFade.fade <= 0) continue
        const marks = accounting.unpainted(tile.tile, selectedFade.index)
        if (marks === null) deferred = true
        else if (marks.live > 0) {
          selectedWork.push({
            tile,
            marks,
            style: styles.selected,
            fade: selectedFade.fade * peek.opacity,
          })
        }
      }
      if (mismatchFade > 0) {
        const tileAccounting = accounting.tile(tile.tile)
        if (tileAccounting === null) deferred = true
        else if (tileAccounting.markers.live > 0) {
          mismatchWork.push({
            tile,
            marks: tileAccounting.markers,
            style: styles.mismatch,
            fade: mismatchFade * peek.opacity,
          })
        }
      }
    }
  }
  const points = (work: readonly { readonly marks: { readonly length: number } }[]): number =>
    work.reduce((total, one) => total + one.marks.length, 0)
  const { selectedSampleRate, mismatchSampleRate, batches } = budgetMarkers(
    selectedWork,
    mismatchWork,
    ({ marks, tile }) =>
      visibleListPoints(
        marks,
        visibleSourceRect(tile, gl.drawingBufferWidth, gl.drawingBufferHeight),
      ),
    renderBudget,
  )
  const selectedSourcePoints = points(selectedWork)
  const mismatchSourcePoints = points(mismatchWork)
  const expectedSelectedPoints = Math.round(selectedSourcePoints * selectedSampleRate)
  const expectedMismatchPoints = Math.round(mismatchSourcePoints * mismatchSampleRate)
  const reportWorkload = (
    drawBatches: number,
    drawnPoints: number,
    submittedPoints: number,
  ): void => {
    if (!profiling) return
    const sourcePoints = selectedSourcePoints + mismatchSourcePoints
    const expectedPoints = expectedSelectedPoints + expectedMismatchPoints
    recordProfileWorkload('Marker eligible templates', wanted.length)
    recordProfileWorkload('Marker host tiles', tiles.length)
    recordProfileWorkload('Marker effective budget', renderBudget)
    recordProfileWorkload('Marker moving', moving ? 1 : 0)
    recordProfileWorkload('Marker source batches', selectedWork.length + mismatchWork.length)
    recordProfileWorkload('Marker source points', sourcePoints)
    recordProfileWorkload('Marker retained batches', selectedWork.length + mismatchWork.length)
    recordProfileWorkload('Marker retained points', expectedPoints)
    recordProfileWorkload('Marker submitted points', submittedPoints)
    recordProfileWorkload('Marker draw batches', drawBatches)
    recordProfileWorkload('Marker drawn points', drawnPoints)
    if (moving) {
      recordProfileWorkload('Marker moving effective budget', renderBudget)
      recordProfileWorkload('Marker moving retained points', expectedPoints)
      recordProfileWorkload('Marker moving draw batches', drawBatches)
      recordProfileWorkload('Marker moving drawn points', drawnPoints)
    }
  }
  count('marker:selected-colour tiles with marks', selectedWork.length)
  count('marker:mismatch tiles with marks', mismatchWork.length)

  // Drafts are few and drawn whole: a budget would only hide which ones are wasted.
  const { work: overflow, deferred: overflowDeferred } = overflowWork(tiles, peek.opacity)
  if (overflowDeferred) deferred = true
  count('marker:overflow tiles with marks', overflow.length)

  if (selectedWork.length === 0 && mismatchWork.length === 0 && overflow.length === 0) {
    reportWorkload(0, 0, 0)
    awaitingPixels = deferred
    return
  }

  // MapLibre resets custom-layer defaults before calling us and invalidates its state cache after.
  // Synchronous state reads here would merely move the overlay's drag-time GPU stall to this layer.
  gl.enable(gl.BLEND)
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
  gl.disable(gl.DEPTH_TEST)

  const drawnPoints = profiling ? expectedSelectedPoints + expectedMismatchPoints : 0
  count('marker:draw batches before batching', selectedWork.length + mismatchWork.length)
  count('marker:draw batches after batching', batches.length)
  let submittedPoints = 0
  for (const one of batches)
    submittedPoints += drawMarkers(gl, one.tile, one.marks, one.style, one.fade, one.sampleRate)
  // Over everything else: a wasted draft is about to cost a charge.
  for (const one of overflow)
    submittedPoints += drawMarkers(gl, one.tile, [one.marks], one.style, one.fade)
  reportWorkload(batches.length + overflow.length, drawnPoints, submittedPoints)

  awaitingPixels = deferred
}

const drawAll = (
  gl: WebGL2RenderingContext,
  peek: { readonly opacity: number; readonly done: boolean },
): void => {
  worldMarkerRenderer?.beginFrame()
  try {
    pixelAccounting.frame(() => drawVisible(gl, peek))
  } finally {
    worldMarkerRenderer?.endFrame()
  }
}

/**
 * The markers, in a layer of their own.
 *
 * The overlay belongs *under* a pixel waiting to be placed — that is what makes placing one look
 * like it covers the template. A marker is the opposite: an annotation about a pixel, which cannot
 * sit beneath the pixel it describes. One layer could not be both.
 */
export const markerLayer = {
  id: LAYER_IDS.markers,
  type: 'custom' as const,
  renderingMode: '2d' as const,

  onAdd(_map: unknown, gl: WebGL2RenderingContext): void {
    initMarkers(gl)
    count('marker:layer added')
  },

  onRemove(_map: unknown, gl: WebGL2RenderingContext): void {
    releaseMarkers(gl)
    worldRenderScene.resetMarkers()
    holdTilePixels([])
  },

  render(gl: WebGL2RenderingContext): void {
    const peek = overlayPeekFade(performance.now())
    // Peek is display suppression, not cache invalidation. Once the fade reaches zero, stop before
    // `drawAll` so its normal unused-buffer sweep keeps every retained marker buffer warm.
    if (peek.opacity <= 0 && peek.done) return
    // Never let this escape into MapLibre's render loop; a throw here takes the whole frame with it.
    try {
      profileGpu(gl, 'Marker GPU', () => measureProfile('Marker render', () => drawAll(gl, peek)))
    } catch (error) {
      warn('marker layer render failed; skipping this frame', String(error))
    }
  },
}
