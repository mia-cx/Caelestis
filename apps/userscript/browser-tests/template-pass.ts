import { PALETTE_SIZE, TRANSPARENT_INDEX, WORLD_TEMPLATE_SURFACE } from '@caelestis/shared'
import { DEFAULT_APPEARANCE } from '@caelestis/ui/elements'
import { artboardGpuTilePlacement } from '../src/gl/artboard-layer.js'
import { writeQuad } from '../src/gl/renderer-core.js'
import { TemplateGpuStore } from '../src/gl/template-gpu-store.js'
import {
  TemplatePass,
  type TemplatePassKind,
  type TemplatePlacement,
} from '../src/gl/template-pass.js'
import { type Appearance, isPlain } from '../src/templates/appearance.js'
import type { PlacedTemplate } from '../src/templates/catalog.js'
import { cutPixels } from '../src/templates/sparse-pixels.js'

/** Template cells on each side: one painted cell in the middle, transparent around it. */
const EDGE = 3
/** Device pixels per cell. */
const SCALE = 16

const template: PlacedTemplate = {
  origin: 'local',
  id: 'template-pass-contract',
  name: 'Template pass contract',
  surface: WORLD_TEMPLATE_SURFACE,
  source: 'image',
  originX: 0,
  originY: 0,
  width: EDGE,
  height: EDGE,
  artwork: {
    pixels: cutPixels(
      EDGE,
      EDGE,
      new Uint8Array(EDGE * EDGE).fill(TRANSPARENT_INDEX).fill(1, 4, 5),
    ),
  },
  moved: 0,
  opaque: 1,
  tiles: new Set(),
  visible: true,
  everPlaced: true,
  appearance: null,
  revision: 0,
  owns: [],
  folderId: null,
}

/** Draw the template with a fresh pass of `kind`, returning the pixels and the draw's GL error. */
const renderPass = (kind: TemplatePassKind, appearance: Appearance) => {
  const canvas = document.createElement('canvas')
  canvas.width = EDGE * SCALE
  canvas.height = EDGE * SCALE
  const gl = canvas.getContext('webgl2', { premultipliedAlpha: true })
  if (gl === null) throw new Error('template pass contract needs WebGL2')
  const pass = TemplatePass.create(gl, kind)
  if (pass === null) throw new Error(`the ${kind} pass did not link`)
  const store = new TemplateGpuStore(gl)
  const geometry = { originX: 0, originY: 0, width: EDGE, height: EDGE }
  const viewport = {
    bufferWidth: canvas.width,
    bufferHeight: canvas.height,
    frameLeft: 0,
    frameTop: 0,
    frameWidth: canvas.width,
    frameHeight: canvas.height,
  }
  const placement: TemplatePlacement = {
    shows: () => true,
    visibleRects: () => [{ x: 0, y: 0, width: EDGE, height: EDGE }],
    forEachQuad: (placed, entry, margin, vertices, draw) => {
      for (const source of entry.indices) {
        const at = artboardGpuTilePlacement(placed, source, geometry, viewport, margin)
        writeQuad(at.box, at, viewport.bufferWidth, viewport.bufferHeight, vertices)
        draw(source)
      }
    },
  }
  const palette = new Uint8Array(PALETTE_SIZE * 4).fill(255)
  palette[TRANSPARENT_INDEX * 4 + 3] = 0
  gl.viewport(0, 0, canvas.width, canvas.height)
  gl.clearColor(0, 0, 0, 0)
  gl.clear(gl.COLOR_BUFFER_BIT)
  pass.draw([{ template, appearance, fade: 1, outlineFade: 1, palette }], {
    placement,
    store,
    uploadAllowance: Number.MAX_SAFE_INTEGER,
    generation: 0,
    peekOpacity: 1,
    minifyTapCap: 1,
    artPixel: SCALE,
  })
  const error = gl.getError()
  const out = new Uint8Array(canvas.width * canvas.height * 4)
  gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, out)
  pass.dispose()
  store.dispose()
  return { error, alpha: (x: number, y: number) => out[(y * canvas.width + x) * 4 + 3] ?? 0 }
}

/**
 * A fresh overlay pass draws a Full pixel template before any stamped one has drawn, and a
 * template's contrast outline stays whole at zero fill opacity.
 */
export const runTemplatePassContracts = (): void => {
  const centre = Math.floor((EDGE * SCALE) / 2)
  const full: Appearance = {
    ...DEFAULT_APPEARANCE,
    templateMarker: { ...DEFAULT_APPEARANCE.templateMarker, size: 1, outline: false },
  }
  if (!isPlain(full.templateMarker)) throw new Error('template pass contract wants a plain style')
  const plain = renderPass('overlay', full)
  if (plain.error !== 0)
    throw new Error(`a fresh plain overlay draw raised GL error ${plain.error}`)
  if (plain.alpha(centre, centre) === 0) throw new Error('a fresh plain overlay drew nothing')

  const ringed: Appearance = {
    ...DEFAULT_APPEARANCE,
    templateMarker: {
      ...DEFAULT_APPEARANCE.templateMarker,
      size: 1,
      opacity: 0,
      outline: true,
      outlineThickness: 0.25,
    },
  }
  const outline = renderPass('outline', ringed)
  if (outline.error !== 0) throw new Error(`the outline draw raised GL error ${outline.error}`)
  // Just outside the painted cell's left edge, inside the quarter-cell ring.
  if (outline.alpha(SCALE - 2, centre) === 0)
    throw new Error('zero fill opacity removed the contrast outline')
}
