import { canvasPixelToLatLng, latLngToCanvasPixel, TILE_SIZE, WORLD_TILES } from '@caelestis/shared'
import type { TileQuad } from '../coordinates.js'
import { log, warn } from '../debug.js'
import { featureOn } from '../feature-switches.js'
import { getMap, type MapLike } from '../map-handle.js'
import { getState } from '../settings.js'
import { currentQuads, isDrawingTiles } from '../tile-frame.js'
import { LAYER_IDS } from './layer-stack.js'
import {
  createQuadVertexArray,
  linkTemplateProgram,
  QUAD_FLOATS,
  writeQuad,
} from './renderer-core.js'

/**
 * Tile borders: where each 1,000 × 1,000 Wplace tile ends, drawn over the art.
 *
 * Every tile is drawn at one scale, so one tile's on-screen square places the whole grid: its corner
 * and its size. One quad over the screen then draws every edge in the fragment shader, including
 * the edges of tiles Wplace has nothing to draw for, and stops at the world's top and bottom.
 *
 * That square is one of Wplace's own tile draws while there are any, so the lines sit exactly on
 * its art. Zoomed out past where Wplace stops drawing tiles, it comes from the map's camera
 * instead, so the grid stays until its lines crowd together.
 *
 * Each edge is two tones side by side, a light one before it and a dark one after it, so it reads
 * over any colour. Each tone is whole device pixels wide, and MapLibre puts a settled tile on whole
 * device pixels, so a still map gets crisp lines; while it moves, coverage keeps them smooth.
 */

/** Each tone's width in CSS pixels, rounded to whole device pixels and never thinner than one. */
const TONE_WIDTH = 0.5
/** The opacity of each tone. */
const TONE_ALPHA = 0.4
/**
 * CSS pixels between lines at which the grid is gone. It fades in over the next zoom level out
 * from there, reaching full opacity at twice this spacing.
 */
const CROWDED_SPACING = 32
/** How far a projected tile may lean before the grid, which is axis-aligned, refuses it. */
const ROTATION_TOLERANCE = 1e-6

const FRAGMENT_SOURCE = `#version 300 es
precision highp float;
in vec2 v_uv;
// A tile corner and one tile's width, in device pixels from the buffer's top left, as v_uv is.
uniform vec2 u_origin;
uniform float u_size;
uniform float u_tone;
uniform float u_alpha;
out vec4 fragColor;
// How much of this pixel lies between from and to, with s its centre's distance past an edge.
float cover(float s, float from, float to) {
  return clamp(min(s + 0.5, to) - max(s - 0.5, from), 0.0, 1.0);
}
void main() {
  vec2 local = mod(v_uv - u_origin, u_size);
  vec2 s = local - step(0.5 * u_size, local) * u_size;
  float dark = u_alpha * max(cover(s.x, 0.0, u_tone), cover(s.y, 0.0, u_tone));
  float light = u_alpha * max(cover(s.x, -u_tone, 0.0), cover(s.y, -u_tone, 0.0));
  // Premultiplied: the light tone over the dark one where they cross.
  fragColor = vec4(vec3(light), light + (1.0 - light) * dark);
}
`

/** Where the grid falls on the drawing buffer this frame, in device pixels. */
export interface TileGrid {
  /** One tile's width. */
  readonly size: number
  /** A tile corner at or left of and above the buffer's top left, less than one tile away. */
  readonly originX: number
  readonly originY: number
  /** The rows the world covers, cut to the buffer: no tiles lie above the top or below the bottom. */
  readonly top: number
  readonly bottom: number
}

/**
 * The tile under the map's centre, placed on the drawing buffer by the map's own projection. Null
 * while the map is rotated or pitched, which an axis-aligned grid cannot follow.
 */
export const cameraQuad = (
  map: Pick<MapLike, 'getCenter' | 'project'> & {
    getCanvas(): Pick<HTMLCanvasElement, 'width' | 'clientWidth'>
  },
): TileQuad | null => {
  const canvas = map.getCanvas()
  if (canvas.clientWidth <= 0) return null
  // `project` answers in CSS pixels; the drawing buffer is in device pixels.
  const scale = canvas.width / canvas.clientWidth
  const centre = latLngToCanvasPixel(map.getCenter())
  const tile = {
    x: Math.floor(centre.x / TILE_SIZE),
    y: Math.min(WORLD_TILES - 1, Math.max(0, Math.floor(centre.y / TILE_SIZE))),
  }
  const corner = (x: number, y: number): readonly [number, number] => {
    const { lat, lng } = canvasPixelToLatLng({ x: x * TILE_SIZE, y: y * TILE_SIZE })
    const point = map.project([lng, lat])
    return [point.x * scale, point.y * scale]
  }
  const [x, y] = corner(tile.x, tile.y)
  const [right, rightY] = corner(tile.x + 1, tile.y)
  const [belowX, bottom] = corner(tile.x, tile.y + 1)
  const width = right - x
  const height = bottom - y
  if (!(width > 0) || !(height > 0)) return null
  const lean = Math.max(Math.abs(rightY - y), Math.abs(belowX - x)) / width
  if (lean > ROTATION_TOLERANCE) return null
  return { tile, x, y, width, height }
}

/** The grid that `tile`, one tile's square on the drawing buffer, lies on; null when it's off it. */
export const tileGrid = (tile: TileQuad, bufferHeight: number): TileGrid | null => {
  const size = tile.width
  const wrap = (at: number): number => ((at % size) + size) % size
  const top = Math.max(0, tile.y - tile.tile.y * size)
  const bottom = Math.min(bufferHeight, tile.y + (WORLD_TILES - tile.tile.y) * size)
  if (bottom <= top) return null
  return { size, originX: wrap(tile.x), originY: wrap(tile.y), top, bottom }
}

/**
 * The context these handles belong to. A replacement map can add the layer before the old one
 * removes it, so a removal only releases its own context's handles.
 */
let owner: WebGL2RenderingContext | null = null
let program: WebGLProgram | null = null
let quad: { readonly buffer: WebGLBuffer; readonly vao: WebGLVertexArrayObject } | null = null
const uniforms = new Map<string, WebGLUniformLocation | null>()
const corners = new Float32Array(QUAD_FLOATS)

const uniform = (gl: WebGL2RenderingContext, name: string): WebGLUniformLocation | null => {
  if (program === null) return null
  if (!uniforms.has(name)) uniforms.set(name, gl.getUniformLocation(program, name))
  return uniforms.get(name) ?? null
}

const draw = (gl: WebGL2RenderingContext): void => {
  if (program === null || quad === null) return
  const width = gl.drawingBufferWidth
  const drawn = isDrawingTiles() ? currentQuads()[0] : undefined
  const map = getMap()
  const tile = drawn ?? (map === null ? null : cameraQuad(map))
  const grid = tile === null ? null : tileGrid(tile, gl.drawingBufferHeight)
  if (grid === null) return
  // Drawing-buffer pixels per CSS pixel, as MapLibre sized this canvas: below 1 when it renders at
  // a reduced pixel ratio, so the fade stays at CROWDED_SPACING CSS pixels either way.
  const canvas = gl.canvas
  const deviceScale =
    canvas instanceof HTMLCanvasElement && canvas.clientWidth > 0
      ? width / canvas.clientWidth
      : window.devicePixelRatio || 1
  const fade = Math.min(1, Math.log2(grid.size / deviceScale / CROWDED_SPACING))
  if (!(fade > 0)) return
  gl.useProgram(program)
  gl.bindVertexArray(quad.vao)
  gl.bindBuffer(gl.ARRAY_BUFFER, quad.buffer)
  gl.enable(gl.BLEND)
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
  gl.disable(gl.DEPTH_TEST)
  gl.uniform2f(uniform(gl, 'u_origin'), grid.originX, grid.originY)
  gl.uniform1f(uniform(gl, 'u_size'), grid.size)
  gl.uniform1f(uniform(gl, 'u_tone'), Math.max(1, Math.round(TONE_WIDTH * deviceScale)))
  gl.uniform1f(uniform(gl, 'u_alpha'), TONE_ALPHA * fade)
  // The texture coordinates are the device pixels themselves, so the shader works in those.
  writeQuad(
    { left: 0, top: grid.top, right: width, bottom: grid.bottom },
    { u0: 0, v0: grid.top, u1: width, v1: grid.bottom },
    width,
    gl.drawingBufferHeight,
    corners,
  )
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, corners)
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  gl.bindVertexArray(null)
}

export const tileBordersLayer = {
  id: LAYER_IDS.tileBorders,
  type: 'custom' as const,
  renderingMode: '2d' as const,

  onAdd(_map: unknown, gl: WebGL2RenderingContext): void {
    owner = gl
    uniforms.clear()
    program = linkTemplateProgram(gl, FRAGMENT_SOURCE)
    quad = program === null ? null : createQuadVertexArray(gl, program)
    if (quad !== null) log('tile borders layer added over the artwork')
  },

  onRemove(_map: unknown, gl: WebGL2RenderingContext): void {
    if (owner !== gl) return
    owner = null
    if (quad !== null) {
      gl.deleteBuffer(quad.buffer)
      gl.deleteVertexArray(quad.vao)
    }
    if (program !== null) gl.deleteProgram(program)
    program = null
    quad = null
    uniforms.clear()
  },

  render(gl: WebGL2RenderingContext): void {
    if (!getState().showTileBorders || !featureOn('tile-borders')) return
    // A throw from a custom layer freezes MapLibre's whole render loop, so it never escapes.
    try {
      draw(gl)
    } catch (error) {
      warn('tile borders render failed; skipping this frame', String(error))
    }
  },
}
