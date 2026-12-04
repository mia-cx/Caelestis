import type { Rgba8Image } from 'ditherette'

/**
 * The studio demo's source image: a banded gas giant drawn in code, full colour with a soft,
 * transparent edge, so the studio has smooth gradients to dither and transparency to handle. Its
 * cloud belts swirl with turbulence, a great red storm sits in the southern belt, and the disc
 * darkens towards its limb and its night side.
 */

/** Source size in pixels. The disc is slightly flattened, as a fast-spinning gas giant is. */
export const PLANET_WIDTH = 256
export const PLANET_HEIGHT = 240

type Rgb = readonly [number, number, number]

/** Belts and zones, north pole to south pole, by sine of latitude. */
const BANDS: readonly (readonly [number, Rgb])[] = [
  [-1, [112, 104, 102]],
  [-0.8, [140, 122, 108]],
  [-0.62, [205, 182, 150]],
  [-0.5, [168, 120, 86]],
  [-0.38, [236, 222, 196]],
  [-0.22, [182, 112, 70]],
  [-0.1, [150, 92, 60]],
  [0, [244, 232, 206]],
  [0.12, [232, 210, 176]],
  [0.24, [170, 104, 66]],
  [0.36, [196, 140, 98]],
  [0.48, [238, 224, 198]],
  [0.6, [176, 136, 104]],
  [0.78, [138, 120, 108]],
  [1, [108, 100, 100]],
]

const STORM: Rgb = [196, 86, 56]
const STORM_EYE: Rgb = [228, 146, 104]
const COLLAR: Rgb = [236, 220, 196]
/** The storm's centre in longitude and sine of latitude, and its radii in each. */
const STORM_AT = { lon: 0.45, lat: 0.3, rx: 0.32, ry: 0.085 }
/** Where the light comes from: up and to the left of the viewer. */
const LIGHT = normalise([-0.45, -0.35, 0.82])

function normalise([x, y, z]: readonly [number, number, number]) {
  const length = Math.hypot(x, y, z)
  return [x / length, y / length, z / length] as const
}

const mix = (a: Rgb, b: Rgb, t: number): Rgb => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
]

const clamp01 = (t: number) => Math.max(0, Math.min(1, t))
const smoothstep = (t: number) => t * t * (3 - 2 * t)

/** A repeatable pseudo-random value in [0, 1) for each lattice point. */
function hash(x: number, y: number) {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

/** Smooth value noise in [0, 1). */
function noise(x: number, y: number) {
  const ix = Math.floor(x)
  const iy = Math.floor(y)
  const fx = smoothstep(x - ix)
  const fy = smoothstep(y - iy)
  const top = hash(ix, iy) + (hash(ix + 1, iy) - hash(ix, iy)) * fx
  const bottom = hash(ix, iy + 1) + (hash(ix + 1, iy + 1) - hash(ix, iy + 1)) * fx
  return top + (bottom - top) * fy
}

/** Four octaves of noise, centred on zero. */
function fbm(x: number, y: number) {
  let sum = 0
  let amplitude = 0.5
  for (let octave = 0; octave < 4; octave++) {
    sum += amplitude * (noise(x, y) - 0.5)
    x *= 2.03
    y *= 2.03
    amplitude /= 2
  }
  return sum
}

function bandColour(lat: number): Rgb {
  const next = Math.max(
    1,
    BANDS.findIndex(([edge]) => edge >= lat),
  )
  const [lowerEdge, lower] = BANDS[next - 1] ?? BANDS[0] ?? [0, COLLAR]
  const [upperEdge, upper] = BANDS[next] ?? [lowerEdge, lower]
  const span = upperEdge - lowerEdge
  return mix(lower, upper, span <= 0 ? 0 : smoothstep(clamp01((lat - lowerEdge) / span)))
}

/** The cloud colour at a longitude and sine of latitude on the sphere. */
function cloud(lon: number, lat: number): Rgb {
  // Belts shear along their length: turbulence drags latitude far more than longitude.
  const swirl = fbm(lon * 3, lat * 14) * 0.09 + fbm(lon * 9 + 4, lat * 40) * 0.025
  const colour = bandColour(Math.max(-1, Math.min(1, lat + swirl)))

  const dx = (lon - STORM_AT.lon) / STORM_AT.rx
  const dy = (lat - STORM_AT.lat) / STORM_AT.ry
  const d = Math.hypot(dx, dy)
  if (d >= 1.6) return colour
  // The storm's edge ripples with the noise, and a pale collar rings it.
  const ripple = fbm(Math.atan2(dy, dx) * 2 + d * 3, d * 4) * 0.5
  const core = clamp01(1.15 - d + ripple)
  const collared = mix(colour, COLLAR, Math.max(0, 1 - Math.abs(d - 1.15) * 3) * 0.5)
  return mix(collared, mix(STORM, STORM_EYE, Math.max(0, 0.6 - d)), smoothstep(core))
}

/** The planet as packed sRGB with straight alpha, `PLANET_WIDTH` × `PLANET_HEIGHT`. */
export function planet(): Rgba8Image {
  const data = new Uint8Array(PLANET_WIDTH * PLANET_HEIGHT * 4)
  const rx = PLANET_WIDTH / 2 - 1
  const ry = PLANET_HEIGHT / 2 - 1
  for (let py = 0; py < PLANET_HEIGHT; py++) {
    for (let px = 0; px < PLANET_WIDTH; px++) {
      const nx = (px + 0.5 - PLANET_WIDTH / 2) / rx
      const ny = (py + 0.5 - PLANET_HEIGHT / 2) / ry
      const r = Math.hypot(nx, ny)
      // One pixel of soft edge, so the alpha threshold and matte have something to decide.
      const alpha = clamp01((1 - r) * rx)
      if (alpha <= 0) continue
      const z = Math.sqrt(Math.max(0, 1 - r * r))
      const colour = cloud(Math.atan2(nx, z), ny)
      const facing = Math.max(0, nx * LIGHT[0] + ny * LIGHT[1] + z * LIGHT[2])
      const light = (0.18 + 0.82 * facing) * (0.45 + 0.55 * Math.sqrt(z))
      const at = (py * PLANET_WIDTH + px) * 4
      data[at] = Math.min(255, colour[0] * light)
      data[at + 1] = Math.min(255, colour[1] * light)
      data[at + 2] = Math.min(255, colour[2] * light)
      data[at + 3] = Math.round(alpha * 255)
    }
  }
  return { width: PLANET_WIDTH, height: PLANET_HEIGHT, data }
}
