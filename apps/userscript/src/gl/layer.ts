import { TILE_SIZE, WORLD_TEMPLATE_SURFACE } from '@caelestis/shared'
import { registerDebugEntry } from '../console-api.js'
import type { TileQuad } from '../coordinates.js'
import { log, warn } from '../debug.js'
import type { PixelRect } from '../geometry.js'
import { getMap } from '../map-handle.js'
import { redraw, requestMapFrame } from '../map-view.js'
import { overlayPeekFade } from '../overlay-peek.js'
import {
  clearGpuProfile,
  isProfileEnabled,
  measureProfile,
  profileGpu,
  recordProfileWorkload,
  registerProfileMemorySource,
} from '../profile.js'
import { getSurfaceAppearance, hidesArtOutsideTemplates, setState } from '../settings.js'
import { MARKER_KINDS, markerField, normaliseAppearance } from '../templates/appearance.js'
import { displayTemplatesForSurface, type PlacedTemplate } from '../templates/catalog.js'
import { uncovered } from '../templates/occlusion.js'
import { type HorizontalSpan, horizontalSpans } from '../templates/placement.js'
import { noteTemplatesInView } from '../templates/residency.js'
import { currentQuads, drawnTexture, isDrawingTiles, underlayQuads } from '../tile-frame.js'
import { PIXEL_ART_LAYER } from '../wplace-raster.js'
import { LAYER_IDS } from './layer-stack.js'
import { markerStamps } from './marker-stamps.js'
import { minifyTapCap, SETTLED_TAP_CAP } from './minify-quality.js'
import { worldRenderScene } from './render-scene.js'
import {
  createQuadVertexArray,
  linkTemplateProgram,
  QUAD_FLOATS,
  writeQuad,
} from './renderer-core.js'
import { ART_FRAGMENT_SOURCE } from './shaders.js'
import {
  TEMPLATE_UPLOAD_PIXELS_PER_FRAME,
  type TemplateGpuEntry,
  TemplateGpuStore,
  type TemplateGpuTile,
} from './template-gpu-store.js'
import { recordPassWorkload, TemplatePass, type TemplatePlacement } from './template-pass.js'

/**
 * The overlay, drawn inside Wplace's own canvas.
 *
 * A MapLibre custom layer inserted before `pixel-hover`, which is the layer their selected-pixel
 * marker lives in. Being *in* their layer stack is what puts our templates under their crosshair and
 * under any pixels waiting to be placed, rather than on a canvas stacked over the lot.
 *
 * It also means one pixel grid. An overlay rasterised into its own screen-space canvas has to make
 * its grid agree with theirs, and every seam, drift and half-pixel fringe comes from that.
 *
 * **Positions come from their tiles, not from a projection of our own.** One quad per Wplace tile a
 * template covers, placed on the on-screen rect that tile was actually drawn at this frame. Nothing
 * here projects anything, which is what keeps our pixel grid on theirs: MapLibre snaps raster tiles
 * to whole device pixels once the map stops moving and does not snap while it moves, so an overlay
 * that projects independently agrees during a pan and disagrees by a fraction of a pixel the moment
 * it settles. That fraction is a one-device-pixel seam wherever their canvas shows through.
 *
 * Tiling is also the culling: Wplace only draws the tiles in view, so intersecting a template
 * against them is the entire visibility test.
 */

const NOTHING_IN_VIEW: ReadonlySet<string> = new Set()

/**
 * A debug nudge, in canvas pixels, applied to every template's extent.
 *
 * Set from the console with `__caelestis.nudge(dx, dy)`. It exists to *measure* a suspected offset
 * between our pixel grid and Wplace's: a sub-pixel disagreement is invisible wherever the overlay
 * draws solidly and only shows at a hole where their canvas is visible underneath. Nudging until the
 * seam disappears reads the offset straight off the screen.
 */
let nudgeX = 0
let nudgeY = 0

const setNudge = (x: number, y: number): { x: number; y: number } => {
  nudgeX = x
  nudgeY = y
  return { x: nudgeX, y: nudgeY }
}

/** Whether any source pixel can reach one of the tile quads Wplace is drawing this frame. */
const intersectsTiles = (
  template: PlacedTemplate,
  spans: readonly HorizontalSpan[],
  tiles: readonly TileQuad[],
): boolean => {
  const top = template.originY + nudgeY
  const bottom = top + template.height
  return tiles.some((tile) => {
    const tileLeft = tile.tile.x * TILE_SIZE
    const tileTop = tile.tile.y * TILE_SIZE
    if (bottom <= tileTop || top >= tileTop + TILE_SIZE) return false
    return spans.some(
      (span) =>
        span.worldEnd + nudgeX > tileLeft && span.worldStart + nudgeX < tileLeft + TILE_SIZE,
    )
  })
}

/**
 * The template's parts on screen this frame, in template coordinates: Wplace's tiles, cut to the
 * drawing buffer they overhang.
 */
const visibleSourceRects = (
  template: PlacedTemplate,
  spans: readonly HorizontalSpan[],
  tiles: readonly TileQuad[],
  bufferWidth: number,
  bufferHeight: number,
): PixelRect[] => {
  const rects: PixelRect[] = []
  const top = template.originY + nudgeY
  for (const tile of tiles) {
    const scaleX = tile.width / TILE_SIZE
    const scaleY = tile.height / TILE_SIZE
    const tileLeft = tile.tile.x * TILE_SIZE
    const tileTop = tile.tile.y * TILE_SIZE
    const screenLeft = tileLeft + Math.max(0, -tile.x / scaleX)
    const screenRight = tileLeft + Math.min(TILE_SIZE, (bufferWidth - tile.x) / scaleX)
    const fromY = Math.max(top, tileTop + Math.max(0, -tile.y / scaleY))
    const toY = Math.min(
      top + template.height,
      tileTop + Math.min(TILE_SIZE, (bufferHeight - tile.y) / scaleY),
    )
    if (toY <= fromY) continue
    for (const span of spans) {
      const shift = span.sourceStart - span.worldStart - nudgeX
      const fromX = Math.max(span.worldStart + nudgeX, screenLeft)
      const toX = Math.min(span.worldEnd + nudgeX, screenRight)
      if (toX <= fromX) continue
      rects.push({ x: fromX + shift, y: fromY - top, width: toX - fromX, height: toY - fromY })
    }
  }
  return rects
}

/** Each chunk's piece on each of Wplace's tiles, in device pixels taken from their tile draws. */
const forEachTileQuad = (
  template: PlacedTemplate,
  spans: readonly HorizontalSpan[],
  entry: TemplateGpuEntry,
  tiles: readonly TileQuad[],
  bufferWidth: number,
  bufferHeight: number,
  margin: number,
  vertices: Float32Array,
  draw: (source: TemplateGpuTile, tile: TileQuad) => void,
): void => {
  const templateTop = template.originY + nudgeY
  for (const source of entry.indices) {
    const halo = Math.min(margin, source.inset)
    const topMargin = source.openTop ? halo : 0
    const bottomMargin = source.openBottom ? halo : 0
    const top = templateTop + source.y - topMargin
    const bottom = templateTop + source.y + source.height + bottomMargin
    for (const span of spans) {
      // A wrapped span draws the halo only where the cell beyond the side lies in the same span.
      const leftMargin =
        source.openLeft && (span.sourceStart < source.x || span.sourceStart === 0) ? halo : 0
      const rightMargin =
        source.openRight &&
        (span.sourceEnd > source.x + source.width || span.sourceEnd === entry.width)
          ? halo
          : 0
      const sourceStart = Math.max(source.x - leftMargin, span.sourceStart - leftMargin)
      const sourceEnd = Math.min(
        source.x + source.width + rightMargin,
        span.sourceEnd + rightMargin,
      )
      if (sourceEnd <= sourceStart) continue
      const left = span.worldStart + sourceStart - span.sourceStart + nudgeX
      const right = span.worldStart + sourceEnd - span.sourceStart + nudgeX
      for (const tile of tiles) {
        const tileLeft = tile.tile.x * TILE_SIZE
        const tileTop = tile.tile.y * TILE_SIZE
        const cutLeft = Math.max(left, tileLeft)
        const cutTop = Math.max(top, tileTop)
        const cutRight = Math.min(right, tileLeft + TILE_SIZE)
        const cutBottom = Math.min(bottom, tileTop + TILE_SIZE)
        if (cutRight <= cutLeft || cutBottom <= cutTop) continue

        const scaleX = tile.width / TILE_SIZE
        const scaleY = tile.height / TILE_SIZE
        writeQuad(
          {
            left: tile.x + (cutLeft - tileLeft) * scaleX,
            top: tile.y + (cutTop - tileTop) * scaleY,
            right: tile.x + (cutRight - tileLeft) * scaleX,
            bottom: tile.y + (cutBottom - tileTop) * scaleY,
          },
          {
            u0: (source.inset + sourceStart - source.x + cutLeft - left) / source.textureWidth,
            u1: (source.inset + sourceStart - source.x + cutRight - left) / source.textureWidth,
            v0: (source.inset - topMargin + cutTop - top) / source.textureHeight,
            v1: (source.inset - topMargin + cutBottom - top) / source.textureHeight,
          },
          bufferWidth,
          bufferHeight,
          vertices,
        )
        draw(source, tile)
      }
    }
  }
}

/**
 * Templates placed on the tiles Wplace draws this frame. Their tiles already bound what shows, so
 * a halo never widens it.
 */
const tilePlacement = (
  tiles: readonly TileQuad[],
  bufferWidth: number,
  bufferHeight: number,
): TemplatePlacement => {
  const spans = new Map<PlacedTemplate, readonly HorizontalSpan[]>()
  const spansOf = (template: PlacedTemplate): readonly HorizontalSpan[] => {
    let held = spans.get(template)
    if (held === undefined) {
      held = horizontalSpans(template)
      spans.set(template, held)
    }
    return held
  }
  return {
    shows: (template) => intersectsTiles(template, spansOf(template), tiles),
    visibleRects: (template) =>
      visibleSourceRects(template, spansOf(template), tiles, bufferWidth, bufferHeight),
    forEachQuad: (template, entry, margin, vertices, draw) =>
      forEachTileQuad(
        template,
        spansOf(template),
        entry,
        tiles,
        bufferWidth,
        bufferHeight,
        margin,
        vertices,
        draw,
      ),
  }
}

/**
 * The context these handles belong to.
 *
 * `onAdd` can belong to a replacement map without the old one ever delivering `onRemove`. The
 * reverse happens too: Wplace can build the new map before tearing the old one down, and an
 * unguarded `onRemove` would delete the *new* context's handles, so nothing draws again until the
 * page is reloaded.
 */
let owner: WebGL2RenderingContext | null = null
let overlay: TemplatePass | null = null
/** The overlay's uploads, which the outline reads too: it runs earlier in the frame and uploads none. */
let gpu: TemplateGpuStore | null = null
let renderGeneration = 0
let outlineOwner: WebGL2RenderingContext | null = null
let outline: TemplatePass | null = null
let lastOutlineQuadKey = ''

export const overlayGpuMemoryBytes = (): number =>
  (overlay?.memoryBytes() ?? 0) + (gpu?.memoryBytes() ?? 0)

/** Register the overlay's profile memory source and its `nudge` debug entry. */
export const installOverlayDiagnostics = (): void => {
  registerProfileMemorySource('Overlay GPU buffers', overlayGpuMemoryBytes)
  /** Shift every template by fractional canvas pixels for alignment diagnostics. */
  registerDebugEntry('nudge', (x = 0, y = 0) => {
    const applied = setNudge(x, y)
    redraw()
    return `[caelestis] overlay nudged by ${applied.x}, ${applied.y} canvas px — __caelestis.nudge() to clear`
  })
  /**
   * Read the world's default appearance, or change it: `patch` replaces top-level settings and
   * merges into each marker style, so `{ mismatchMarker: { shape: 'star' } }` changes one control.
   */
  registerDebugEntry('appearance', (patch?: Record<string, unknown>) => {
    const current = getSurfaceAppearance(WORLD_TEMPLATE_SURFACE)
    if (patch === undefined) return current
    const merged: Record<string, unknown> = { ...current, ...patch }
    for (const kind of MARKER_KINDS) {
      const field = markerField(kind)
      if (typeof patch[field] === 'object')
        merged[field] = { ...current[field], ...(patch[field] as object) }
    }
    const next = normaliseAppearance(merged)
    if (next !== null) setState({ appearance: next })
    return next
  })
  /** Texture memory the marker stamps hold on the map. */
  registerProfileMemorySource('Marker stamps', () =>
    owner === null ? 0 : markerStamps(owner).memoryBytes(),
  )
}

/** Device pixels per art pixel on the map this frame: every tile is drawn at one scale. */
const artPixelOf = (tiles: readonly TileQuad[]): number =>
  (tiles[0]?.width ?? TILE_SIZE) / TILE_SIZE

/**
 * Run one of our layers' draws without letting a throw escape into MapLibre's render loop. A throw
 * from a custom layer takes the whole frame with it, and MapLibre stops rendering afterwards: the
 * canvas freezes on its last framebuffer while the page still looks alive.
 */
const guardedRender = (gl: WebGL2RenderingContext, name: string, draw: () => void): void => {
  try {
    profileGpu(gl, `${name} GPU`, () => measureProfile(`${name} render`, draw))
  } catch (error) {
    warn(`${name.toLowerCase()} layer render failed; skipping this frame`, String(error))
  }
}

const drawOverlay = (gl: WebGL2RenderingContext, pass: TemplatePass, store: TemplateGpuStore) => {
  const now = performance.now()
  const peek = overlayPeekFade(now)
  if (peek.opacity <= 0 && peek.done) return
  // Stop where Wplace stops: past the zoom where their tiles disappear, there is nothing to annotate.
  const tiles = isDrawingTiles() ? currentQuads() : []
  if (tiles.length === 0) {
    noteTemplatesInView(WORLD_TEMPLATE_SURFACE, NOTHING_IN_VIEW)
    return
  }
  const all = uncovered(displayTemplatesForSurface(WORLD_TEMPLATE_SURFACE))
  renderGeneration++
  // Switched off is a destination, not an exclusion: a template on its way out is still drawn,
  // at falling opacity, and only leaves once its ramp has run out.
  const scene = worldRenderScene.advanceTemplates(all, WORLD_TEMPLATE_SURFACE, now, tiles)
  const placement = tilePlacement(tiles, gl.drawingBufferWidth, gl.drawingBufferHeight)
  const visible = pass.visible(scene.templates, placement)
  // Offscreen textures can be large. Keep only the templates this frame could actually draw;
  // panning back uploads them lazily again.
  const visibleIds = new Set(visible.map(({ template }) => template.id))
  store.collect(new Set(all.map(({ id }) => id)), visibleIds)
  noteTemplatesInView(WORLD_TEMPLATE_SURFACE, visibleIds)
  const profiling = isProfileEnabled()
  // MapLibre renders on demand, so a frame nobody asked for never happens: a fade would advance
  // only as far as the next pan. A newly visible template has no drawable entry on its first frame,
  // but its fade still needs the next one.
  if (visible.length === 0) {
    if (profiling) {
      recordProfileWorkload('Overlay host tiles', tiles.length)
      recordProfileWorkload('Overlay visible source pixels', 0)
      recordProfileWorkload('Overlay visible templates', 0)
      recordProfileWorkload('Overlay draw intersections', 0)
      recordProfileWorkload('Overlay uploaded index pixels', 0)
      recordProfileWorkload('Overlay minify tap cap', 0)
    }
    if (scene.animating || !peek.done) requestMapFrame()
    return
  }
  const moving = getMap()?.isMoving() === true
  const tapCap = minifyTapCap(moving, visible.length)
  let result = { drawIntersections: 0, uploadedPixels: 0, uploaded: false }
  try {
    result = pass.draw(visible, {
      placement,
      store,
      uploadAllowance: TEMPLATE_UPLOAD_PIXELS_PER_FRAME,
      generation: renderGeneration,
      peekOpacity: peek.opacity,
      minifyTapCap: tapCap,
      artPixel: artPixelOf(tiles),
    })
  } finally {
    if (profiling) {
      recordProfileWorkload('Overlay host tiles', tiles.length)
      recordPassWorkload('Overlay', { ...result, templates: visible, tapCap, moving })
      if (moving) {
        recordProfileWorkload('Overlay moving draw intersections', result.drawIntersections)
        recordProfileWorkload('Overlay moving minify tap cap', tapCap)
      }
    }
    // An upload also needs the next frame for the outline, which ran earlier in this one, to catch
    // up on the new chunks.
    if (scene.animating || !peek.done || result.uploaded) requestMapFrame()
  }
}

export const overlayLayer = {
  id: LAYER_IDS.overlay,
  type: 'custom' as const,
  renderingMode: '2d' as const,

  onAdd(_map: unknown, gl: WebGL2RenderingContext): void {
    owner = gl
    gpu = new TemplateGpuStore(gl)
    renderGeneration = 0
    overlay = TemplatePass.create(gl, 'overlay')
    if (overlay !== null) log('overlay layer added to Wplace’s own canvas')
  },

  onRemove(_map: unknown, gl: WebGL2RenderingContext): void {
    if (owner !== gl) return
    noteTemplatesInView(WORLD_TEMPLATE_SURFACE, NOTHING_IN_VIEW)
    clearGpuProfile(gl)
    owner = null
    gpu?.dispose()
    gpu = null
    overlay?.dispose()
    overlay = null
  },

  render(gl: WebGL2RenderingContext): void {
    const pass = overlay
    const store = gpu
    if (pass === null || store === null) return
    guardedRender(gl, 'Overlay', () => drawOverlay(gl, pass, store))
  },
}

const drawOutline = (gl: WebGL2RenderingContext, pass: TemplatePass, store: TemplateGpuStore) => {
  const now = performance.now()
  const peek = overlayPeekFade(now)
  if ((peek.opacity <= 0 && peek.done) || !isDrawingTiles()) return
  const scene = worldRenderScene.advanceTemplates(
    displayTemplatesForSurface(WORLD_TEMPLATE_SURFACE),
    WORLD_TEMPLATE_SURFACE,
    now,
    currentQuads(),
  )
  const settling = scene.animating || !peek.done
  if (
    !scene.templates.some(
      ({ fade, outlineFade, palette }) => fade > 0 && outlineFade > 0 && palette !== null,
    )
  ) {
    if (isProfileEnabled()) {
      recordProfileWorkload('Outline host tiles', 0)
      recordProfileWorkload('Outline visible templates', 0)
      recordProfileWorkload('Outline draw intersections', 0)
    }
    if (settling) requestMapFrame()
    return
  }
  // MapLibre exposes the same tile matrices its raster layer uploads later in this frame; the
  // previous frame's intercepted quads are only the fallback when that private state is missing.
  const tiles = underlayQuads()
  if (tiles.length === 0) return
  const quadKey = tiles
    .map(({ tile, x, y, width, height }) => `${tile.x}:${tile.y}:${x}:${y}:${width}:${height}`)
    .join('|')
  if (quadKey !== lastOutlineQuadKey) {
    lastOutlineQuadKey = quadKey
    // Wplace records the settled quads later in this frame. One follow-up repaint lets the next
    // outline pass use those exact positions without a continuous render loop.
    requestMapFrame()
  }
  const placement = tilePlacement(tiles, gl.drawingBufferWidth, gl.drawingBufferHeight)
  const visible = pass.visible(scene.templates, placement)
  const { drawIntersections } = pass.draw(visible, {
    placement,
    store,
    uploadAllowance: null,
    generation: renderGeneration,
    peekOpacity: peek.opacity,
    minifyTapCap: SETTLED_TAP_CAP,
    artPixel: artPixelOf(tiles),
  })
  if (isProfileEnabled()) {
    recordProfileWorkload('Outline host tiles', tiles.length)
    recordProfileWorkload(
      'Outline visible templates',
      visible.filter(({ template }) => store.entry(template.id) !== null).length,
    )
    recordProfileWorkload('Outline draw intersections', drawIntersections)
  }
  if (settling) requestMapFrame()
}

/**
 * A cheap silhouette below Wplace's art.
 *
 * Painted art covers this layer naturally; the coloured overlay later covers the middle of the
 * silhouette. This is the whole painted/unpainted test, expressed by layer order instead of a CPU
 * scan and sparse index-texture rewrites.
 */
export const outlineLayer = {
  id: LAYER_IDS.outline,
  type: 'custom' as const,
  renderingMode: '2d' as const,

  onAdd(_map: unknown, gl: WebGL2RenderingContext): void {
    outlineOwner = gl
    lastOutlineQuadKey = ''
    outline = TemplatePass.create(gl, 'outline')
    if (outline !== null) log('outline layer added below Wplace art')
  },

  onRemove(_map: unknown, gl: WebGL2RenderingContext): void {
    if (outlineOwner !== gl) return
    outlineOwner = null
    outline?.dispose()
    outline = null
    lastOutlineQuadKey = ''
  },

  render(gl: WebGL2RenderingContext): void {
    const pass = outline
    const store = gpu
    if (pass === null || store === null) return
    guardedRender(gl, 'Outline', () => drawOutline(gl, pass, store))
  },
}

/** The art layer's program, its one quad, and its uniforms. */
interface ArtPass {
  readonly program: WebGLProgram
  readonly buffer: WebGLBuffer
  readonly vao: WebGLVertexArrayObject
  readonly vertices: Float32Array
  readonly uniforms: Readonly<
    Record<'indices' | 'art' | 'size' | 'tile' | 'fade', WebGLUniformLocation | null>
  >
}

const createArtPass = (gl: WebGL2RenderingContext): ArtPass | null => {
  const program = linkTemplateProgram(gl, ART_FRAGMENT_SOURCE)
  if (program === null) return null
  const quad = createQuadVertexArray(gl, program)
  if (quad === null) {
    gl.deleteProgram(program)
    return null
  }
  const at = (name: string) => gl.getUniformLocation(program, name)
  return {
    program,
    ...quad,
    vertices: new Float32Array(QUAD_FLOATS),
    uniforms: {
      indices: at('u_indices'),
      art: at('u_art'),
      size: at('u_size'),
      tile: at('u_tile'),
      fade: at('u_fade'),
    },
  }
}

let artOwner: WebGL2RenderingContext | null = null
let art: ArtPass | null = null

const drawArt = (gl: WebGL2RenderingContext, pass: ArtPass, store: TemplateGpuStore) => {
  if (!hidesArtOutsideTemplates() || !isDrawingTiles()) return
  const tiles = currentQuads()
  if (tiles.length === 0) return
  // The overlay's own list and frame, so it reuses this scene and its uploads are what this reads.
  const scene = worldRenderScene.advanceTemplates(
    uncovered(displayTemplatesForSurface(WORLD_TEMPLATE_SURFACE)),
    WORLD_TEMPLATE_SURFACE,
    performance.now(),
    tiles,
  )
  const width = gl.drawingBufferWidth
  const height = gl.drawingBufferHeight
  const placement = tilePlacement(tiles, width, height)
  const { uniforms, vertices } = pass
  gl.useProgram(pass.program)
  gl.bindVertexArray(pass.vao)
  gl.bindBuffer(gl.ARRAY_BUFFER, pass.buffer)
  gl.enable(gl.BLEND)
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
  gl.disable(gl.DEPTH_TEST)
  gl.uniform1i(uniforms.indices, 0)
  gl.uniform1i(uniforms.art, 1)
  // Wplace draws its art at the painter's art opacity; the redraw keeps it.
  const opacity = getMap()?.getPaintProperty?.(PIXEL_ART_LAYER, 'raster-opacity')
  const artOpacity = typeof opacity === 'number' && opacity >= 0 && opacity <= 1 ? opacity : 1
  let drawIntersections = 0
  for (const { template, fade } of scene.templates) {
    // A hidden template covers nothing; one fading out takes its art with it.
    if (fade <= 0 || !placement.shows(template, 0)) continue
    const entry = store.entry(template.id)
    if (entry === null) continue
    gl.uniform1f(uniforms.fade, fade * artOpacity)
    const spans = horizontalSpans(template)
    forEachTileQuad(template, spans, entry, tiles, width, height, 0, vertices, (source, tile) => {
      const texture = drawnTexture(tile)
      if (texture === undefined) return
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, source.texture)
      gl.activeTexture(gl.TEXTURE1)
      gl.bindTexture(gl.TEXTURE_2D, texture)
      gl.uniform2f(uniforms.size, source.textureWidth, source.textureHeight)
      gl.uniform4f(uniforms.tile, tile.x, height - tile.y, tile.width, tile.height)
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, vertices)
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
      drawIntersections++
    })
  }
  gl.bindVertexArray(null)
  if (isProfileEnabled()) recordProfileWorkload('Art draw intersections', drawIntersections)
}

/**
 * Wplace's painted art inside visible templates, while the art outside them is hidden.
 *
 * The GL hook then skips Wplace's own tile draws, and this layer, straight above where they would
 * have drawn, draws them again through each template's pixels. It samples the very textures Wplace
 * drew from, so it uploads nothing, and the pixels it shows are Wplace's own.
 */
export const artLayer = {
  id: LAYER_IDS.art,
  type: 'custom' as const,
  renderingMode: '2d' as const,

  onAdd(_map: unknown, gl: WebGL2RenderingContext): void {
    artOwner = gl
    art = createArtPass(gl)
  },

  onRemove(_map: unknown, gl: WebGL2RenderingContext): void {
    if (artOwner !== gl) return
    if (art !== null) {
      gl.deleteBuffer(art.buffer)
      gl.deleteVertexArray(art.vao)
      gl.deleteProgram(art.program)
    }
    artOwner = null
    art = null
  },

  render(gl: WebGL2RenderingContext): void {
    const pass = art
    const store = gpu
    if (pass === null || store === null) return
    guardedRender(gl, 'Art', () => drawArt(gl, pass, store))
  },
}
