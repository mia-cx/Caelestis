import { log, warn } from '../debug.js'
import { getMap } from '../map-handle.js'
import { lineOnMap, measuredLine } from '../measure.js'
import { LAYER_IDS } from './layer-stack.js'
import {
  createQuadVertexArray,
  linkTemplateProgram,
  QUAD_FLOATS,
  writeQuad,
} from './renderer-core.js'

/**
 * The measure tool's line: a white stroke with a dot on each end pixel's centre, edged in a dark
 * rim so it reads over any colour, and the same width at every zoom. One quad around the line
 * draws it, its fragment shader finding each pixel's distance from the line.
 */

/** Half the stroke's width, the dots' radius, and the rim's width, in CSS pixels. */
const HALF_WIDTH = 1
const DOT_RADIUS = 3.5
const RIM_WIDTH = 1
/** The rim's opacity. */
const RIM_ALPHA = 0.6

const FRAGMENT_SOURCE = `#version 300 es
precision highp float;
in vec2 v_uv;
// The ends, in device pixels from the buffer's top left, as v_uv is.
uniform vec2 u_from;
uniform vec2 u_to;
uniform float u_half;
uniform float u_dot;
uniform float u_rim;
uniform float u_rimAlpha;
out vec4 fragColor;
float toSegment(vec2 p, vec2 a, vec2 b) {
  vec2 ab = b - a;
  float t = clamp(dot(p - a, ab) / max(dot(ab, ab), 1e-6), 0.0, 1.0);
  return length(p - a - ab * t);
}
void main() {
  float stroke = toSegment(v_uv, u_from, u_to) - u_half;
  float dots = min(length(v_uv - u_from), length(v_uv - u_to)) - u_dot;
  float d = min(stroke, dots);
  float core = clamp(0.5 - d, 0.0, 1.0);
  float rim = u_rimAlpha * clamp(0.5 - (d - u_rim), 0.0, 1.0);
  // Premultiplied: the white core over its dark rim.
  fragColor = vec4(vec3(core), core + (1.0 - core) * rim);
}
`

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
  const line = measuredLine()
  const map = getMap()
  if (program === null || quad === null || line === null || map === null) return
  const width = gl.drawingBufferWidth
  const height = gl.drawingBufferHeight
  const canvas = map.getCanvas()
  if (canvas.clientWidth <= 0) return
  // `project` answers in CSS pixels; the drawing buffer is in device pixels.
  const scale = width / canvas.clientWidth
  const [start, end] = lineOnMap(map, line)
  const from = { x: start.x * scale, y: start.y * scale }
  const to = { x: end.x * scale, y: end.y * scale }
  const reach = (DOT_RADIUS + RIM_WIDTH + 1) * scale
  const box = {
    left: Math.max(0, Math.min(from.x, to.x) - reach),
    top: Math.max(0, Math.min(from.y, to.y) - reach),
    right: Math.min(width, Math.max(from.x, to.x) + reach),
    bottom: Math.min(height, Math.max(from.y, to.y) + reach),
  }
  if (box.right <= box.left || box.bottom <= box.top) return
  gl.useProgram(program)
  gl.bindVertexArray(quad.vao)
  gl.bindBuffer(gl.ARRAY_BUFFER, quad.buffer)
  gl.enable(gl.BLEND)
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
  gl.disable(gl.DEPTH_TEST)
  gl.uniform2f(uniform(gl, 'u_from'), from.x, from.y)
  gl.uniform2f(uniform(gl, 'u_to'), to.x, to.y)
  gl.uniform1f(uniform(gl, 'u_half'), HALF_WIDTH * scale)
  gl.uniform1f(uniform(gl, 'u_dot'), DOT_RADIUS * scale)
  gl.uniform1f(uniform(gl, 'u_rim'), RIM_WIDTH * scale)
  gl.uniform1f(uniform(gl, 'u_rimAlpha'), RIM_ALPHA)
  // The texture coordinates are the device pixels themselves, so the shader works in those.
  writeQuad(
    box,
    { u0: box.left, v0: box.top, u1: box.right, v1: box.bottom },
    width,
    height,
    corners,
  )
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, corners)
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  gl.bindVertexArray(null)
}

export const measureLayer = {
  id: LAYER_IDS.measure,
  type: 'custom' as const,
  renderingMode: '2d' as const,

  onAdd(_map: unknown, gl: WebGL2RenderingContext): void {
    owner = gl
    uniforms.clear()
    program = linkTemplateProgram(gl, FRAGMENT_SOURCE)
    quad = program === null ? null : createQuadVertexArray(gl, program)
    if (quad !== null) log('measure layer added over the map')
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
    if (measuredLine() === null) return
    // A throw from a custom layer freezes MapLibre's whole render loop, so it never escapes.
    try {
      draw(gl)
    } catch (error) {
      warn('measure render failed; skipping this frame', String(error))
    }
  },
}
