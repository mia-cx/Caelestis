import { TRANSPARENT_INDEX } from '@caelestis/shared'
import { FULL_MINIFY_FOOTPRINT, MEDIUM_MINIFY_FOOTPRINT } from './minify-quality.js'

/**
 * Cells of neighbouring pixels uploaded around each texture. The outline draws one cell past an open
 * side and reads one more beyond that, and a halo cell left to a diagonal texture needs its
 * whole neighbourhood in that texture too.
 */
export const TEXTURE_HALO = 2

/**
 * A sprite's tint: its grey laid over the colour in hard light, so 50% grey is exactly the colour,
 * darker greys darken it and lighter greys lighten it. The same as Canvas 2D's `hard-light`.
 */
export const HARD_LIGHT = `
vec3 hardLight(vec3 grey, vec3 colour) {
  return mix(2.0 * grey * colour, 1.0 - 2.0 * (1.0 - grey) * (1.0 - colour), step(0.5, grey));
}`

/**
 * The overlay's shaders.
 *
 * Two ideas carry the whole thing.
 *
 * **Colour is a lookup, not a bitmap.** A template is uploaded once as one byte per pixel — the
 * palette index wplace itself uses — and the fragment shader reads the colour out of a 64-entry
 * table. Hiding a colour is then a 256-byte table upload rather than rebuilding a million-pixel
 * image.
 *
 * **Shape is a stamp.** The template marker, whatever its shape, is drawn once over one cell at
 * about the screen's resolution (marker-stamps.ts) and every cell samples that one texture.
 */

/**
 * Corners arrive already in clip space, projected on the CPU.
 *
 * The obvious version multiplies a Mercator position by MapLibre's matrix here, and it is wrong at
 * high zoom. A world-Mercator coordinate is around 0.16, whose float32 neighbours are about 1.2e-8
 * apart; the matrix scale at zoom 16 is tens of millions, so that gap becomes half a pixel on
 * screen, and worse the further in you go. MapLibre never does this in its own layers for exactly
 * this reason — its tile shaders work in tile-local coordinates precisely to keep the numbers small.
 *
 * Projecting the four corners in JavaScript sidesteps it: doubles carry the Mercator value, and the
 * *result* is clip space in -1..1, where float32 has room to spare. The GPU then only interpolates.
 */
export const VERTEX_SOURCE = `#version 300 es
in vec4 a_clip;
in vec2 a_uv;
out vec2 v_uv;
void main() {
  v_uv = a_uv;
  gl_Position = a_clip;
}
`

export const FRAGMENT_SOURCE = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;

in vec2 v_uv;

/** Palette index for each template pixel. */
uniform usampler2D u_indices;
/** 64x1 RGBA. Alpha 0 means this colour is filtered out. */
uniform sampler2D u_palette;
/** Current index-texture size, including a neighbour halo when the template was split. */
uniform vec2 u_size;
uniform float u_opacity;
/** The marker over exactly one cell: grey in rgb, coverage in alpha, premultiplied. */
uniform sampler2D u_stamp;
/** Whether the stamp is a sprite, whose grey tints the colour in hard light. */
uniform bool u_sprite;
/** Set when the stamp is a plain full cell, so the stamp can be skipped. */
uniform bool u_plain;
/** Full quality at rest; capped while the map moves, when throughput is the visible quality. */
uniform int u_maxMinifyTaps;
/** Ramps 0 to 1 once the overlay has something to show, so templates arrive instead of appearing. */
uniform float u_fade;

out vec4 fragColor;

/** Maximum samples per side; modest minification uses a smaller grid below. */
const int MAX_MINIFY_TAPS = 4;

${HARD_LIGHT}

/** One cell's colour, with w = 1 when it should be drawn at all and 0 when it is filtered or blank. */
vec4 cellColour(vec2 texel) {
  ivec2 cell = ivec2(floor(texel));
  if (cell.x < 0 || cell.y < 0 || cell.x >= int(u_size.x) || cell.y >= int(u_size.y)) {
    return vec4(0.0);
  }
  uint index = texelFetch(u_indices, cell, 0).r & 63u;
  vec4 entry = texelFetch(u_palette, ivec2(int(index), 0), 0);
  // Alpha covers both transparent — always 0 — and how far through the filter's fade the
  // colour is, which is why it is carried through rather than rounded to a yes or a no.
  return vec4(entry.rgb, entry.a);
}

void main() {
  vec2 texel = v_uv * u_size;
  // How much of the template one device pixel covers, per axis.
  vec2 footprint = vec2(fwidth(texel.x), fwidth(texel.y));

  // Below 1:1, one fragment covers several template pixels and a single sample cannot represent
  // them. Point-sampling there is what produced the moire: which of the cells under a fragment got
  // picked depended on where the sample landed, so the pattern beat against the pixel grid and
  // crawled as the map moved.
  //
  // wplace has the same problem and answers it with LINEAR below 1:1 and NEAREST above — measured
  // off their calls, and they never generate a mipmap. LINEAR only averages the nearest four
  // texels, so it is an answer to aliasing rather than a cure. Averaging the fragment's whole
  // footprint is strictly better, and it is only reachable at all because the colour comes from a
  // lookup: indices cannot be averaged, resolved colours can.
  //
  // The stamp is deliberately skipped here. Below 1:1 it is smaller than a pixel, so it has nothing
  // to say about what the fragment should look like.
  if (max(footprint.x, footprint.y) > 1.0) {
    float maximumFootprint = max(footprint.x, footprint.y);
    int qualityTaps = maximumFootprint <= ${MEDIUM_MINIFY_FOOTPRINT.toFixed(1)}
      ? 2
      : (maximumFootprint <= ${FULL_MINIFY_FOOTPRINT.toFixed(1)} ? 3 : MAX_MINIFY_TAPS);
    int tapsPerAxis = min(qualityTaps, u_maxMinifyTaps);
    vec3 sum = vec3(0.0);
    float drawn = 0.0;
    for (int j = 0; j < MAX_MINIFY_TAPS; j++) {
      if (j >= tapsPerAxis) continue;
      for (int i = 0; i < MAX_MINIFY_TAPS; i++) {
        if (i >= tapsPerAxis) continue;
        vec2 at = (vec2(float(i), float(j)) + 0.5) / float(tapsPerAxis) - 0.5;
        vec4 sampled = cellColour(texel + at * footprint);
        sum += sampled.rgb * sampled.w;
        drawn += sampled.w;
      }
    }
    if (drawn <= 0.0) discard;
    float taps = float(tapsPerAxis * tapsPerAxis);
    // Coverage is the share of the footprint that draws at all, so a template's edge and its holes
    // fade out across the boundary instead of stepping.
    float minifiedAlpha = (drawn / taps) * u_opacity * u_fade;
    fragColor = vec4((sum / drawn) * minifiedAlpha, minifiedAlpha);
    return;
  }

  ivec2 cell = ivec2(floor(texel));
  if (cell.x < 0 || cell.y < 0 || cell.x >= int(u_size.x) || cell.y >= int(u_size.y)) discard;

  uint stored = texelFetch(u_indices, cell, 0).r;
  uint index = stored & 63u;
  vec4 entry = texelFetch(u_palette, ivec2(int(index), 0), 0);
  // Nothing at all to draw: transparent, or a colour whose fade has finished leaving.
  if (entry.a <= 0.0) discard;

  float coverage = 1.0;
  vec3 colour = entry.rgb;
  if (!u_plain) {
    // The stamp spans exactly this cell, drawn past its edges, so a shape that fills the cell has
    // a solid edge here rather than one anti-aliased against its neighbour.
    vec4 stamp = textureLod(u_stamp, fract(texel), 0.0);
    coverage = stamp.a;
    if (coverage <= 0.0) discard;
    if (u_sprite) colour = hardLight(stamp.rgb / stamp.a, colour);
  }

  float alpha = coverage * u_opacity * u_fade * entry.a;
  // Premultiplied, to match the blend mode MapLibre leaves set.
  fragColor = vec4(colour * alpha, alpha);
}
`

/**
 * One template's coverage of the screen: its fade on every cell it does not leave transparent.
 * Drawn with `MAX` blending, so where templates overlap, a pixel keeps the strongest coverage.
 */
export const COVERAGE_FRAGMENT_SOURCE = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;

in vec2 v_uv;

uniform usampler2D u_indices;
uniform vec2 u_size;
uniform float u_fade;

out vec4 fragColor;

void main() {
  ivec2 cell = ivec2(floor(v_uv * u_size));
  if (cell.x < 0 || cell.y < 0 || cell.x >= int(u_size.x) || cell.y >= int(u_size.y)) discard;
  if ((texelFetch(u_indices, cell, 0).r & 63u) == ${TRANSPARENT_INDEX}u) discard;
  fragColor = vec4(u_fade);
}
`

/**
 * Wplace's painted art, only where templates cover it: what shows of the art while the art outside
 * templates is hidden.
 *
 * Drawn once per tile Wplace drew, from the very texture it drew, over the same quad, so these
 * pixels look exactly as Wplace draws them, however many templates overlap them.
 */
export const ART_FRAGMENT_SOURCE = `#version 300 es
precision highp float;

in vec2 v_uv;

/** The texture Wplace drew this tile from. */
uniform sampler2D u_art;
/** Every screen pixel's strongest template coverage, in window coordinates. */
uniform sampler2D u_coverage;
/** Wplace's art opacity, as its raster layer applies it. */
uniform float u_opacity;

out vec4 fragColor;

void main() {
  float coverage = texelFetch(u_coverage, ivec2(gl_FragCoord.xy), 0).r;
  // Premultiplied, as Wplace's raster layer writes it.
  fragColor = texture(u_art, v_uv) * (coverage * u_opacity);
}
`

/**
 * A silhouette rendered below Wplace's art and the coloured overlay.
 *
 * Wplace's painted cells cover it naturally. The overlay covers its centre, leaving only the
 * expanded edge visible. No mismatch mask or painted-state texture is involved.
 */
export const OUTLINE_FRAGMENT_SOURCE = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;

in vec2 v_uv;

uniform usampler2D u_indices;
uniform sampler2D u_palette;
uniform vec2 u_size;
uniform bool u_darkTheme;
/** The marker over exactly one cell; coverage in alpha. */
uniform sampler2D u_stamp;
/** Its silhouette grown by the outline, over that cell and its neighbours; coverage in alpha. */
uniform sampler2D u_stampOutline;
uniform float u_fade;
/** Diagonal textures at the up-left, up-right, down-left and down-right corners. */
uniform bvec4 u_diagonals;

out vec4 fragColor;

void main() {
  vec2 texel = v_uv * u_size;

  ivec2 cell = ivec2(floor(texel));
  // A halo column's end cells beside a diagonal texture belong to that texture's top or bottom
  // halo strip too. Leaving them to it keeps the outline from blending there twice.
  bool left = cell.x < ${TEXTURE_HALO};
  bool right = cell.x >= int(u_size.x) - ${TEXTURE_HALO};
  bool top = cell.y <= ${TEXTURE_HALO};
  bool bottom = cell.y >= int(u_size.y) - ${TEXTURE_HALO + 1};
  if (
    (left && ((top && u_diagonals.x) || (bottom && u_diagonals.z))) ||
    (right && ((top && u_diagonals.y) || (bottom && u_diagonals.w)))
  ) discard;
  vec2 local = fract(texel) - 0.5;
  float coverage = 0.0;
  // Search this cell and its neighbours: each one's outline is its stamp, clipped to its cell and
  // grown, less its own fill, so the ring sits outside the stamp the overlay draws over it.
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      ivec2 neighbour = cell + ivec2(x, y);
      if (neighbour.x < 0 || neighbour.y < 0 || neighbour.x >= int(u_size.x) || neighbour.y >= int(u_size.y)) continue;
      uint index = texelFetch(u_indices, neighbour, 0).r & 63u;
      float paletteAlpha = texelFetch(u_palette, ivec2(int(index), 0), 0).a;
      if (paletteAlpha <= 0.0) continue;

      vec2 relative = local - vec2(float(x), float(y));
      // Explicit level: the loop's early exits leave no derivatives to pick one from.
      float outer = textureLod(u_stampOutline, (relative + 1.5) / 3.0, 0.0).a;
      float inner = x == 0 && y == 0 ? textureLod(u_stamp, relative + 0.5, 0.0).a : 0.0;
      coverage = max(coverage, max(0.0, outer - inner) * paletteAlpha);
    }
  }
  if (coverage <= 0.0) discard;

  vec3 colour = u_darkTheme ? vec3(1.0) : vec3(0.0);
  float alpha = coverage * u_fade * 0.82;
  fragColor = vec4(colour * alpha, alpha);
}
`
