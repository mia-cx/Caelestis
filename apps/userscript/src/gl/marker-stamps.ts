import {
  fillMarker,
  type MarkerStyle,
  markerReach,
  outlineMarker,
  placeMarker,
  spriteImage,
} from '@caelestis/ui/elements'

/**
 * Marker shapes as textures, so the GPU draws any shape for the price of a texture read.
 *
 * Every kind draws the same marker style (docs/marker-styles.md). Rather than evaluate polygons,
 * stars, crosses, rounded corners and sprites per fragment, each style is drawn once with Canvas 2D
 * by the same calls the editor's previews use, and kept as textures until its look or its scale
 * changes. Thousands of template pixels and markers then share one small texture.
 *
 * A stamp's fill texture holds the sprite's grey in its colour (plain shapes are white) and the
 * fill's coverage in its alpha, premultiplied; the shaders tint it. Its outline texture holds the
 * silhouette grown by the outline thickness, in alpha; the shaders take the fill out of it, so the
 * outline is a ring outside the shape that opacity never fades.
 */

export interface MarkerStamp {
  readonly fill: WebGLTexture
  /** Null for a point marker without an outline. */
  readonly outline: WebGLTexture | null
  /** Device pixels across a point marker's stamp, which is its point size. */
  readonly size: number
  readonly sprite: boolean
  /** Texture memory held. */
  readonly bytes: number
}

/** Texels across one pixel's cell at most. Finer adds nothing at Wplace's closest zoom. */
const MAX_CELL_TEXELS = 128
const MIN_CELL_TEXELS = 2
/** Stamps kept, least recently used dropped first. A zoom makes a new one per frame per look. */
const MAX_STAMPS = 32

const keys = new WeakMap<MarkerStyle, string>()

/** What a stamp's shape depends on: everything but colour and opacity, which the shaders apply. */
const styleKey = (style: MarkerStyle): string => {
  let key = keys.get(style)
  if (key === undefined) {
    key = JSON.stringify({ ...style, colour: null, opacity: null, outline: null })
    keys.set(style, key)
  }
  return key
}

/**
 * Whether two styles draw the same point marker apart from its colour, so their work can share one
 * draw setup. Templates normalise their appearances separately, so equal styles are often
 * different objects.
 */
export const sameMarkerLook = (left: MarkerStyle, right: MarkerStyle): boolean =>
  left === right ||
  (left.opacity === right.opacity &&
    left.outline === right.outline &&
    styleKey(left) === styleKey(right))

/** A scale in a key, to the precision a stamp can show. */
const scaleKey = (scale: number): string => scale.toFixed(3)

type Context2D = CanvasRenderingContext2D

/** The stamps of one WebGL context. Get them with `markerStamps`. */
export class MarkerStamps {
  private readonly stamps = new Map<string, MarkerStamp>()
  private readonly scratch = document.createElement('canvas')
  private readonly maxPoint: number

  constructor(private readonly gl: WebGL2RenderingContext) {
    const range = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE) as Float32Array | null
    this.maxPoint = Math.max(1, Math.floor(range?.[1] ?? 64))
  }

  /**
   * A point marker's stamp: the whole marker, turned and offset, centred on its pixel, at
   * `artPixel` device pixels per art pixel and `screenPixel` per screen pixel. Null while its
   * sprite is still loading.
   */
  point(style: MarkerStyle, artPixel: number, screenPixel: number): MarkerStamp | null {
    const art = style.unit === 'art' || (style.outline && style.outlineUnit === 'art')
    const key = `p:${art ? scaleKey(artPixel) : ''}:${scaleKey(screenPixel)}:${style.outline}:${styleKey(style)}`
    return this.cached(key, () => this.rasterisePoint(style, artPixel, screenPixel))
  }

  /**
   * A template marker's stamp: its fill over exactly its pixel's cell, and its outline over that
   * cell and its eight neighbours, clipped to the cell grown by the outline. Null while its sprite
   * is still loading.
   */
  cell(style: MarkerStyle, artPixel: number, screenPixel: number): MarkerStamp | null {
    const screen = style.unit === 'screen' || style.outlineUnit === 'screen'
    const wanted = Math.max(MIN_CELL_TEXELS, artPixel)
    // Measured only in art pixels, a stamp looks the same at any zoom, so it is redrawn only when
    // its resolution crosses an octave. Anything in screen pixels changes with every zoom.
    const texels = Math.min(
      MAX_CELL_TEXELS,
      screen ? Math.ceil(wanted) : 2 ** Math.ceil(Math.log2(wanted)),
    )
    const key = `c:${texels}:${screen ? `${scaleKey(artPixel)}:${scaleKey(screenPixel)}` : ''}:${styleKey(style)}`
    return this.cached(key, () => this.rasteriseCell(style, texels, artPixel, screenPixel))
  }

  private cached(key: string, make: () => MarkerStamp | null): MarkerStamp | null {
    const hit = this.stamps.get(key)
    if (hit !== undefined) {
      this.stamps.delete(key)
      this.stamps.set(key, hit)
      return hit
    }
    const made = make()
    if (made === null) return null
    this.stamps.set(key, made)
    for (const [old, stamp] of this.stamps) {
      if (this.stamps.size <= MAX_STAMPS) break
      this.release(stamp)
      this.stamps.delete(old)
    }
    return made
  }

  /** The scratch canvas, cleared at `size` × `size` with its transform reset. */
  private canvas(size: number): Context2D | null {
    this.scratch.width = size
    this.scratch.height = size
    return this.scratch.getContext('2d')
  }

  private rasterisePoint(
    style: MarkerStyle,
    artPixel: number,
    screenPixel: number,
  ): MarkerStamp | null {
    const sprite = style.shape === 'sprite' ? spriteImage(style.sprite) : null
    if (style.shape === 'sprite' && sprite === null) return null
    const px = style.unit === 'art' ? artPixel : screenPixel
    const grow = style.outline
      ? style.outlineThickness * (style.outlineUnit === 'art' ? artPixel : screenPixel)
      : 0
    const reach = (markerReach(style) + Math.hypot(style.offsetX, style.offsetY)) * px + grow + 1
    const wanted = Math.ceil(reach * 2)
    const size = Math.max(1, Math.min(this.maxPoint, wanted))
    // Below 1 only past the largest point the GPU draws, where the marker shrinks to fit it.
    const shrink = size / wanted
    const draw = (paint: (ctx: Context2D) => void): WebGLTexture | null => {
      const ctx = this.canvas(size)
      if (ctx === null) return null
      ctx.translate(size / 2, size / 2)
      ctx.scale(shrink, shrink)
      placeMarker(ctx, style, px)
      paint(ctx)
      return this.upload()
    }
    const fill = draw((ctx) => fillMarker(ctx, style, px, sprite, '#ffffff'))
    if (fill === null) return null
    const outline = style.outline
      ? draw((ctx) => outlineMarker(ctx, style, px, grow, sprite, '#000000'))
      : null
    const bytes = size * size * 4 * (outline === null ? 1 : 2)
    return { fill, outline, size, sprite: style.shape === 'sprite', bytes }
  }

  private rasteriseCell(
    style: MarkerStyle,
    texels: number,
    artPixel: number,
    screenPixel: number,
  ): MarkerStamp | null {
    const sprite = style.shape === 'sprite' ? spriteImage(style.sprite) : null
    if (style.shape === 'sprite' && sprite === null) return null
    // Texels per unit: the cell is `texels` across and one art pixel wide.
    const perScreen = (screenPixel * texels) / artPixel
    const px = style.unit === 'art' ? texels : perScreen
    // The outline pass reads one neighbour each way, so an outline reaches one cell at most.
    const grow = Math.min(
      texels,
      style.outlineThickness * (style.outlineUnit === 'art' ? texels : perScreen),
    )
    // Unclipped: the fragment belongs to its cell anyway, and a shape that fills the cell keeps a
    // solid edge rather than one anti-aliased against its neighbour.
    let ctx = this.canvas(texels)
    if (ctx === null) return null
    ctx.translate(texels / 2, texels / 2)
    placeMarker(ctx, style, px)
    fillMarker(ctx, style, px, sprite, '#ffffff')
    const fill = this.upload()
    // Every cell stamp has its outline, so one fading out still has something to draw.
    ctx = this.canvas(texels * 3)
    if (ctx === null) return null
    ctx.translate(texels * 1.5, texels * 1.5)
    ctx.beginPath()
    ctx.roundRect(
      -texels / 2 - grow,
      -texels / 2 - grow,
      texels + grow * 2,
      texels + grow * 2,
      grow,
    )
    ctx.clip()
    placeMarker(ctx, style, px)
    outlineMarker(ctx, style, px, grow, sprite, '#000000')
    const outline = this.upload()
    // The outline covers three cells each way.
    const bytes = texels * texels * 4 * 10
    return { fill, outline, size: texels, sprite: style.shape === 'sprite', bytes }
  }

  /** The scratch canvas as a new texture, premultiplied, on texture unit 2. */
  private upload(): WebGLTexture {
    const gl = this.gl
    const texture = gl.createTexture()
    gl.activeTexture(gl.TEXTURE2)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.scratch)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
    return texture
  }

  private release(stamp: MarkerStamp): void {
    this.gl.deleteTexture(stamp.fill)
    if (stamp.outline !== null) this.gl.deleteTexture(stamp.outline)
  }

  /** Texture bytes held, for the profile. */
  memoryBytes(): number {
    let bytes = 0
    for (const stamp of this.stamps.values()) bytes += stamp.bytes
    return bytes
  }

  dispose(): void {
    for (const stamp of this.stamps.values()) this.release(stamp)
    this.stamps.clear()
  }
}

const byContext = new WeakMap<WebGL2RenderingContext, MarkerStamps>()

/** The stamps of `gl`, shared by every pass drawing into it. */
export const markerStamps = (gl: WebGL2RenderingContext): MarkerStamps => {
  let stamps = byContext.get(gl)
  if (stamps === undefined) {
    stamps = new MarkerStamps(gl)
    byContext.set(gl, stamps)
  }
  return stamps
}
