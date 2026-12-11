import {
  canvasPixelToLatLng,
  decodeWplaceIndexedPng,
  type ImportTemplateRecipe,
  isRecord,
  latLngToCanvasPixel,
  MAX_MERCATOR_LATITUDE,
  MAX_TEMPLATE_PIXELS,
  MAX_TEMPLATE_SOURCE_BYTES,
  PALETTE_RGB,
  pngSize,
  sha256Hex,
  TEMPLATE_PROCESSORS,
  TEMPLATE_RECIPE_FORMAT,
  type TemplateRecipe,
  TILE_SIZE,
  TRANSPARENT_INDEX,
  uuidV7,
  WORLD_PIXELS,
  WORLD_TILES,
  WPLACE_PALETTE,
} from '@caelestis/shared'
import { yieldToBrowser } from '../concurrency.js'
import { log, warn } from '../debug.js'
import { errorText } from '../error-text.js'
import { loadAccount, ownedColours } from '../wplace-account.js'
import type { TemplateAuthoring } from './authoring.js'
import {
  BACKUP_MANIFEST,
  type BackupManifest,
  MAX_MANIFEST_BYTES,
  parseBackupManifest,
  type TemplateSettings,
} from './backup.js'
import { type CaelestisBlock, parseCaelestisBlock } from './caelestis-file.js'
import type { NativeTemplate } from './native-store.js'
import {
  type ImportedTemplate,
  MAX_IMAGE_BYTES,
  MAX_TEMPLATE_NAME_LENGTH,
} from './template-record.js'
import { resizeWplaceImage } from './wplace-resize.js'
import { type ZipEntry, zipEntries } from './zip.js'

/**
 * Bringing a template in from a file.
 *
 * Three sources, one result. They disagree on both of the things that matter, so this is one
 * importer with three front ends rather than one parser:
 *
 * - **`.wplace`** — a single image as a data URL, placed by lat/lng `bounds`. Needs projecting.
 * - **Blue Marble / Skirk** — already sliced into per-tile PNGs, placed by `"tileX, tileY, pxX, pxY"`.
 *   Counterintuitively the easier import, because its coordinates never left our system.
 * - **A plain PNG** — no placement at all, so the caller supplies one.
 *
 * A ZIP archive, such as a Ditherette batch, holds `.wplace` files and PNGs; `importArchive` runs
 * each through the matching front end and keeps the directory it sat in.
 *
 * Wplace files use native decoding and color processing after our exact nearest-neighbor resize.
 * Plain PNG and Marble images use the browser's PNG decoder via `createImageBitmap`.
 */

export interface TemplateOrigin {
  readonly originX: number
  readonly originY: number
}

/** Every palette index, for recipes that do not restrict colours. */
const ALL_COLOURS: readonly number[] = PALETTE_RGB.map((_, index) => index)

const MAX_IMPORT_PIXELS = MAX_TEMPLATE_PIXELS
const MAX_MARBLE_TILES = 64
const MAX_MARBLE_TEMPLATES = 64
const MARBLE_DRAW_MULT = 3
// Blue Marble stores each logical pixel in a 3x3 encoded cell. Charge the real decoder work across
// the entire file, including templates that are later rejected, while still admitting one maximum-
// size valid logical import.
const MAX_MARBLE_DECODE_PIXELS = MAX_IMPORT_PIXELS * MARBLE_DRAW_MULT * MARBLE_DRAW_MULT
const QUANTISE_WORK_PER_YIELD = 1_000_000
const DENSE_CACHE_THRESHOLD = 65_536
const RGB_SPACE = 1 << 24
let importRunning = false

/** A fresh id for a Local template, wherever it came from. */
export const newTemplateId = (): string => `local-${uuidV7()}`

const checkedName = (value: unknown, fallback: string): string => {
  const name = typeof value === 'string' ? value : fallback
  if (name.length > MAX_TEMPLATE_NAME_LENGTH) throw new Error('template name is too long')
  return name
}

const pngDimensions = async (blob: Blob): Promise<{ width: number; height: number }> => {
  if (blob.size > MAX_IMAGE_BYTES) throw new Error('image is too large to import safely')
  const bytes = new Uint8Array(await blob.slice(0, 24).arrayBuffer())
  const signature = [137, 80, 78, 71, 13, 10, 26, 10]
  if (
    bytes.length !== 24 ||
    signature.some((value, index) => bytes[index] !== value) ||
    String.fromCharCode(...bytes.subarray(12, 16)) !== 'IHDR'
  ) {
    throw new Error('only PNG images can be imported')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const width = view.getUint32(16)
  const height = view.getUint32(20)
  if (
    width <= 0 ||
    height <= 0 ||
    width > WORLD_PIXELS ||
    height > WORLD_PIXELS ||
    width * height > MAX_IMPORT_PIXELS
  ) {
    throw new Error('decoded image is too large to import safely')
  }
  return { width, height }
}

/**
 * RGBA for a PNG, after checking its header against the import budget. Every recipe processor
 * decodes its source here, so the editor's preview and a later rebuild see the same pixels.
 */
export const decodeToRgba = async (
  blob: Blob,
  expectedDimensions?: { width: number; height: number },
): Promise<{ width: number; height: number; pixels: Uint8Array }> => {
  // PNG dimensions live in the fixed IHDR header. Check them before asking the browser to decode,
  // otherwise a tiny compressed file can force a huge native allocation before bitmap.width exists.
  const expected = expectedDimensions ?? (await pngDimensions(blob))
  const bitmap = await createImageBitmap(blob, {
    colorSpaceConversion: 'none',
    premultiplyAlpha: 'none',
  })
  try {
    // Read the dimensions *before* closing: an ImageBitmap reports 0x0 once closed, so reading them
    // afterwards would silently produce zero-sized templates.
    const width = bitmap.width
    const height = bitmap.height
    if (
      !Number.isSafeInteger(width) ||
      !Number.isSafeInteger(height) ||
      width <= 0 ||
      height <= 0 ||
      width * height > MAX_IMPORT_PIXELS ||
      width !== expected.width ||
      height !== expected.height
    ) {
      throw new Error('decoded image is too large to import safely')
    }
    const canvas = new OffscreenCanvas(width, height)
    const context = canvas.getContext('2d', { willReadFrequently: true, colorSpace: 'srgb' })
    if (context === null) throw new Error('could not get a 2d context to decode the image')
    context.drawImage(bitmap, 0, 0)
    const data = context.getImageData(0, 0, width, height)
    return { width, height, pixels: new Uint8Array(data.data.buffer) }
  } finally {
    bitmap.close()
  }
}

const HEX_PAIR = /^[0-9a-f]{2}$/i
const DATA_SCHEME = /^data:/i
const BASE64_SUFFIX = /;[\x20]*base64$/i
/** Bytes per String.fromCharCode call, under every engine's argument limit. */
const CHAR_CODE_CHUNK = 0x8000

/** The URL standard's percent-decode: `%XX` becomes its byte, anything else stays as UTF-8. */
const percentDecode = (text: string): Uint8Array<ArrayBuffer> => {
  const input = new TextEncoder().encode(text)
  const output = new Uint8Array(input.length)
  let length = 0
  for (let i = 0; i < input.length; i++) {
    const hex = String.fromCharCode(input[i + 1] ?? 0, input[i + 2] ?? 0)
    if (input[i] === 0x25 && HEX_PAIR.test(hex)) {
      output[length++] = Number.parseInt(hex, 16)
      i += 2
    } else output[length++] = input[i] ?? 0
  }
  return output.subarray(0, length)
}

/**
 * Decode a data URL in place, as the Fetch standard's data URL processor does. Not through `fetch`:
 * another script's fetch wrapper may never answer it, as Blue Marble does for every image that is
 * not a tile, which would leave imports stuck.
 */
const blobFromDataUrl = async (dataUrl: string): Promise<Blob> => {
  const comma = dataUrl.indexOf(',')
  if (!DATA_SCHEME.test(dataUrl) || comma === -1) throw new Error('not a data URL')
  const header = dataUrl.slice('data:'.length, comma).trim()
  const body = percentDecode(dataUrl.slice(comma + 1))
  if (!BASE64_SUFFIX.test(header)) return new Blob([body], { type: header })
  let encoded = ''
  for (let at = 0; at < body.length; at += CHAR_CODE_CHUNK)
    encoded += String.fromCharCode(...body.subarray(at, at + CHAR_CODE_CHUNK))
  // atob is the forgiving base64 decoder the standard names: it skips ASCII whitespace.
  const binary = atob(encoded)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return new Blob([bytes], { type: header.replace(BASE64_SUFFIX, '') })
}

const quantise = async (
  pixels: Uint8Array,
  trackMovedPixels = false,
  palette: readonly number[] = ALL_COLOURS,
): Promise<{
  indices: Uint8Array
  moved: number
  opaque: number
  movedPixels?: Uint8Array
}> => {
  const indices = new Uint8Array(pixels.length / 4).fill(TRANSPARENT_INDEX)
  const movedPixels = trackMovedPixels ? new Uint8Array(indices.length) : undefined
  // Start cheap for normal pixel art. If an image has photographic colour cardinality, migrate to
  // one packed 32 MiB RGB lookup instead of allowing millions of object-heavy Map entries.
  const sparse = new Map<number, number>()
  let dense: Uint16Array | null = null
  let moved = 0
  let opaque = 0
  let work = 0

  for (let pixel = 0; pixel < indices.length; pixel++) {
    const at = pixel * 4
    work++
    if ((pixels[at + 3] ?? 0) < 128) {
      if (work >= QUANTISE_WORK_PER_YIELD) {
        work = 0
        await yieldToBrowser()
      }
      continue
    }
    const red = pixels[at] ?? 0
    const green = pixels[at + 1] ?? 0
    const blue = pixels[at + 2] ?? 0
    const key = (red << 16) | (green << 8) | blue
    let packed = dense === null ? (sparse.get(key) ?? 0) : (dense[key] ?? 0)
    if (packed === 0) {
      let best = 0
      let bestDistance = Number.POSITIVE_INFINITY
      for (const index of palette) {
        const entry = PALETTE_RGB[index]
        if (entry === undefined) continue
        const dr = red - entry[0]
        const dg = green - entry[1]
        const db = blue - entry[2]
        const distance = dr * dr + dg * dg + db * db
        if (distance < bestDistance) {
          best = index
          bestDistance = distance
        }
      }
      const chosen = PALETTE_RGB[best]
      if (chosen === undefined) throw new Error('wplace palette is empty')
      const distance = Math.max(
        Math.abs(red - chosen[0]),
        Math.abs(green - chosen[1]),
        Math.abs(blue - chosen[2]),
      )
      packed = (distance << 8) | (best + 1)
      if (dense === null) {
        sparse.set(key, packed)
        if (sparse.size >= DENSE_CACHE_THRESHOLD) {
          dense = new Uint16Array(RGB_SPACE)
          for (const [colour, choice] of sparse) dense[colour] = choice
          sparse.clear()
        }
      } else {
        dense[key] = packed
      }
      work += palette.length
    }
    const paletteIndex = (packed & 0xff) - 1
    const distance = packed >>> 8
    indices[pixel] = paletteIndex
    opaque++
    if (distance > 0) {
      moved++
      if (movedPixels !== undefined) movedPixels[pixel] = 1
    }
    if (work >= QUANTISE_WORK_PER_YIELD) {
      work = 0
      await yieldToBrowser()
    }
  }
  return { indices, moved, opaque, ...(movedPixels === undefined ? {} : { movedPixels }) }
}

const FREE_COLOURS: readonly number[] = WPLACE_PALETTE.filter(({ kind }) => kind === 'free').map(
  ({ index }) => index,
)

/**
 * The palette a Wplace preset meant when this template was processed. Account presets resolve
 * now, so the recipe still names the same colours after the account unlocks more.
 */
const wplacePalette = async (
  mode: NonNullable<NativeTemplate['colorPaletteMode']>,
  templateColorIdxs: readonly number[],
): Promise<readonly number[]> => {
  if (mode === 'all') return ALL_COLOURS
  if (mode === 'template') return [...templateColorIdxs].map((id) => id - 1).sort((a, b) => a - b)
  if (mode === 'free') return FREE_COLOURS
  await loadAccount()
  return [...new Set([...FREE_COLOURS, ...(ownedColours() ?? [])])].sort((a, b) => a - b)
}

/** The native record that makes Wplace's worker run exactly this recipe at this placement. */
const nativeRecipe = (recipe: ImportTemplateRecipe, origin: TemplateOrigin): NativeTemplate => {
  if (recipe.colorMetric === 'rgb') throw new Error('Wplace processing has no rgb colour metric')
  const northWest = canvasPixelToLatLng({ x: origin.originX, y: origin.originY })
  const southEast = canvasPixelToLatLng({
    x: origin.originX + recipe.width,
    y: origin.originY + recipe.height,
  })
  const everyColour = recipe.palette.length === ALL_COLOURS.length
  return {
    id: newTemplateId(),
    name: '',
    bounds: {
      north: northWest.lat,
      south: southEast.lat,
      west: northWest.lng,
      east: southEast.lng,
    },
    originalWidth: recipe.source.width,
    originalHeight: recipe.source.height,
    colorMetric: recipe.colorMetric,
    dithering: recipe.dithering,
    useLegacyColors: recipe.legacyDecode,
    // An explicit full palette is Wplace's `all` preset; passing it as a list could differ.
    colorPaletteMode: everyColour ? 'all' : 'template',
    templateColorIdxs: everyColour ? [] : recipe.palette.map((index) => index + 1),
    opacity: 1,
    visible: true,
    locked: false,
    hasPlaced: true,
    order: 0,
    updatedAt: Date.now(),
  }
}

/**
 * Turn a source into palette indices. Imports and cache rebuilds both run this, so rebuilt
 * artwork is the artwork the import produced.
 */
export const processRecipe = async (
  source: Blob,
  recipe: TemplateRecipe,
  origin: TemplateOrigin,
): Promise<{ indices: Uint8Array; moved: number; opaque: number }> => {
  if (recipe.processorVersion !== TEMPLATE_PROCESSORS[recipe.processor])
    throw new Error(`this build cannot run ${recipe.processor} version ${recipe.processorVersion}`)
  if ((await sha256Hex(new Uint8Array(await source.arrayBuffer()))) !== recipe.source.sha256)
    throw new Error('source image does not match its recipe')
  if (recipe.processor === 'caelestis-nearest') {
    const decoded = await decodeToRgba(source)
    if (decoded.width !== recipe.width || decoded.height !== recipe.height)
      throw new Error('caelestis-nearest does not resize')
    return await quantise(decoded.pixels, false, recipe.palette)
  }
  if (recipe.processor === 'ditherette') {
    const decoded = await decodeToRgba(source)
    const { runDitherette } = await import('./ditherette.js')
    return {
      ...(await runDitherette({
        recipe,
        source: {
          key: recipe.source.sha256,
          image: { width: decoded.width, height: decoded.height, data: decoded.pixels },
        },
      })),
      moved: 0,
    }
  }
  const { connectNativeTemplates } = await import('./native-store.js')
  const native = await connectNativeTemplates({ resize: resizeWplaceImage })
  const processed = await native.pixels({ template: nativeRecipe(recipe, origin), image: source })
  if (processed.width !== recipe.width || processed.height !== recipe.height)
    throw new Error('Wplace returned unexpected template dimensions')
  return processed
}

/** Keep the source beside the artwork it produced, unless it is too large to retain. */
const authoringFor = async (
  source: Blob,
  recipe: TemplateRecipe,
  indices: Uint8Array,
): Promise<{ authoring?: TemplateAuthoring }> =>
  source.size > MAX_TEMPLATE_SOURCE_BYTES
    ? {}
    : { authoring: { source, recipe, artwork: await sha256Hex(indices) } }

/** The exported artwork, if it is intact. */
const cachedArtwork = async (
  dataUrl: string,
  block: CaelestisBlock,
): Promise<Uint8Array | null> => {
  try {
    const bytes = new Uint8Array(await (await blobFromDataUrl(dataUrl)).arrayBuffer())
    // The header must match the block before decoding allocates whatever size it declares.
    const size = pngSize(bytes)
    if (size.width !== block.width || size.height !== block.height) return null
    const image = await decodeWplaceIndexedPng(bytes)
    if (image === null || image.width !== block.width || image.height !== block.height) return null
    return (await sha256Hex(image.indices)) === block.artwork ? image.indices : null
  } catch {
    return null
  }
}

/** The file's source and recipe, if they are whole and describe this artwork. */
const blockAuthoring = async (block: CaelestisBlock): Promise<TemplateAuthoring | null> => {
  if (block.authoring === undefined) return null
  const { recipe } = block.authoring
  const source = await blobFromDataUrl(block.authoring.source)
  if (
    source.size <= MAX_TEMPLATE_SOURCE_BYTES &&
    recipe.width === block.width &&
    recipe.height === block.height &&
    (await sha256Hex(new Uint8Array(await source.arrayBuffer()))) === recipe.source.sha256
  )
    return { source, recipe, artwork: block.artwork }
  warn('the source image in this file is damaged or too large to keep')
  return null
}

/**
 * Caelestis exports carry their processed artwork, so an intact one imports with no processing.
 * Damaged artwork is rebuilt from the source, and must hash to the artwork its recipe first
 * produced; otherwise the import fails rather than showing different pixels.
 */
const importCaelestis = async (
  file: Record<string, unknown>,
  block: CaelestisBlock,
  name: string,
  artworkUrl: string,
): Promise<ImportedTemplate[]> => {
  const origin = { originX: block.originX, originY: block.originY }
  const authoring = await blockAuthoring(block)
  let indices = await cachedArtwork(artworkUrl, block)
  if (indices === null) {
    if (authoring === null) throw new Error('the artwork in this file is damaged')
    ;({ indices } = await processRecipe(authoring.source, authoring.recipe, origin))
    if ((await sha256Hex(indices)) !== block.artwork)
      throw new Error('the artwork in this file is damaged, and its source does not reproduce it')
  }
  return [
    {
      id: newTemplateId(),
      name,
      source: 'wplace',
      sortOrder:
        typeof file.order === 'number' && Number.isSafeInteger(file.order) ? file.order : 0,
      ...origin,
      width: block.width,
      height: block.height,
      indices,
      moved: 0,
      opaque: indices.reduce((count, index) => count + Number(index !== TRANSPARENT_INDEX), 0),
      ...(authoring === null ? {} : { authoring }),
    },
  ]
}

const importWplace = async (file: Record<string, unknown>): Promise<ImportedTemplate[]> => {
  const image = isRecord(file.image) ? file.image : null
  const bounds = isRecord(file.bounds) ? file.bounds : null
  const dataUrl = image?.dataUrl
  if (typeof dataUrl !== 'string' || bounds === null) {
    warn('skipping .wplace template: missing embedded image or bounds')
    return []
  }
  const name = checkedName(file.name, 'Imported template')
  if (!/^data:image\/png;base64,/i.test(dataUrl)) {
    throw new Error('.wplace image must be an embedded PNG data URL')
  }
  if (file.caelestis !== undefined)
    return await importCaelestis(file, parseCaelestisBlock(file.caelestis), name, dataUrl)
  const { north, west } = bounds
  if (
    typeof north !== 'number' ||
    typeof west !== 'number' ||
    !Number.isFinite(north) ||
    !Number.isFinite(west) ||
    west < -180 ||
    west >= 180 ||
    north < -MAX_MERCATOR_LATITUDE ||
    north > MAX_MERCATOR_LATITUDE
  ) {
    warn('skipping .wplace template: invalid geographic bounds')
    return []
  }

  const blob = await blobFromDataUrl(dataUrl)
  const dimensions = await pngDimensions(blob)
  const origin = latLngToCanvasPixel({ lat: north, lng: west })
  const originX = Math.round(origin.x)
  const originY = Math.round(origin.y)
  // Older files carried only an anchor. Complete bounds describe the resized footprint, not PNG size.
  const fallback = canvasPixelToLatLng({
    x: originX + dimensions.width,
    y: originY + dimensions.height,
  })
  const anchorOnly = bounds.south === undefined && bounds.east === undefined
  const south = anchorOnly ? fallback.lat : bounds.south
  const east = anchorOnly ? fallback.lng : bounds.east
  if (typeof south !== 'number' || typeof east !== 'number') {
    warn('skipping .wplace template: incomplete geographic bounds')
    return []
  }
  const { nativePlacement } = await import('./native-store.js')
  const geographicBounds = { north, south, west, east }
  let placement: ReturnType<typeof nativePlacement>
  try {
    placement = nativePlacement({ bounds: geographicBounds })
  } catch (error) {
    warn('skipping .wplace template: invalid geographic bounds', String(error))
    return []
  }
  if (
    originX < 0 ||
    originY < 0 ||
    originX + placement.width > WORLD_PIXELS ||
    originY + placement.height > WORLD_PIXELS ||
    (anchorOnly && originY + dimensions.height > WORLD_PIXELS)
  ) {
    warn('skipping .wplace template: projected image leaves the canvas')
    return []
  }
  const templateColorIdxs = Array.isArray(file.templateColorIdxs)
    ? [
        ...new Set(
          file.templateColorIdxs.filter(
            (index): index is number =>
              typeof index === 'number' &&
              Number.isInteger(index) &&
              index > 0 &&
              index <= PALETTE_RGB.length,
          ),
        ),
      ]
    : []
  const colorPaletteMode =
    file.colorPaletteMode === 'free' || file.colorPaletteMode === 'unlocked'
      ? file.colorPaletteMode
      : file.colorPaletteMode === 'template' && templateColorIdxs.length > 0
        ? 'template'
        : 'all'
  const recipe: TemplateRecipe = {
    format: TEMPLATE_RECIPE_FORMAT,
    processor: 'wplace-native',
    processorVersion: TEMPLATE_PROCESSORS['wplace-native'],
    source: {
      sha256: await sha256Hex(new Uint8Array(await blob.arrayBuffer())),
      width: dimensions.width,
      height: dimensions.height,
    },
    width: placement.width,
    height: placement.height,
    colorMetric:
      file.colorMetric === 'compuphase' || file.colorMetric === 'ciede2000'
        ? file.colorMetric
        : 'lab',
    dithering: file.dithering === true,
    legacyDecode: file.useLegacyColors === true,
    palette: await wplacePalette(colorPaletteMode, templateColorIdxs),
  }
  const { indices, opaque } = await processRecipe(blob, recipe, placement)
  return [
    {
      id: newTemplateId(),
      name,
      source: 'wplace',
      sortOrder:
        typeof file.order === 'number' && Number.isSafeInteger(file.order) ? file.order : 0,
      ...placement,
      indices,
      moved: 0,
      opaque,
      ...(await authoringFor(blob, recipe, indices)),
    },
  ]
}

interface MarbleFile {
  readonly templates?: unknown
}

/** Blue Marble stores native pixels as the centre dot of a 3x3 display cell. Decode that storage
 * representation; this restores the original fixed dimensions and is not image resizing. */
const decodeMarbleTile = async (
  blob: Blob,
  encodedDimensions: { width: number; height: number },
): Promise<{ width: number; height: number; pixels: Uint8Array }> => {
  if (
    encodedDimensions.width % MARBLE_DRAW_MULT !== 0 ||
    encodedDimensions.height % MARBLE_DRAW_MULT !== 0
  ) {
    throw new Error('Marble tile does not use the expected 3x stamped encoding')
  }
  const encoded = await decodeToRgba(blob, encodedDimensions)
  const width = encoded.width / MARBLE_DRAW_MULT
  const height = encoded.height / MARBLE_DRAW_MULT
  const pixels = new Uint8Array(width * height * 4)
  const centre = Math.floor(MARBLE_DRAW_MULT / 2)
  let copied = 0
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const source =
        ((y * MARBLE_DRAW_MULT + centre) * encoded.width + x * MARBLE_DRAW_MULT + centre) * 4
      const target = (y * width + x) * 4
      pixels[target] = encoded.pixels[source] ?? 0
      pixels[target + 1] = encoded.pixels[source + 1] ?? 0
      pixels[target + 2] = encoded.pixels[source + 2] ?? 0
      pixels[target + 3] = encoded.pixels[source + 3] ?? 0
      copied++
      if (copied >= 250_000) {
        copied = 0
        await yieldToBrowser()
      }
    }
  }
  return { width, height, pixels }
}

/** Enumerate at most `limit` own entries without allocating pairs for the whole parsed object. */
export const boundedEntries = (
  record: Record<string, unknown>,
  limit: number,
): Array<[string, unknown]> | null => {
  const entries: Array<[string, unknown]> = []
  for (const key in record) {
    if (!Object.hasOwn(record, key)) continue
    if (entries.length >= limit) return null
    entries.push([key, record[key]])
  }
  return entries
}

const importMarble = async (file: MarbleFile): Promise<ImportedTemplate[]> => {
  const out: ImportedTemplate[] = []
  if (!isRecord(file.templates)) return out
  const entries = boundedEntries(file.templates, MAX_MARBLE_TEMPLATES)
  if (entries === null) {
    throw new Error('Marble file contains too many templates')
  }
  let retainedPixels = 0
  let decodedWorkPixels = 0
  for (const [key, entryValue] of entries) {
    if (!isRecord(entryValue)) {
      warn(`skipping Marble template "${key}": unreadable record`)
      continue
    }
    const entry = entryValue
    let name: string
    try {
      name = checkedName(entry.name, key)
    } catch (error) {
      warn('skipping Marble template with oversized metadata', String(error))
      continue
    }
    // Schema 1 declares `coords`; schema 2 (Blue Marble 0.88+) drops them for the tile keys alone.
    const declared =
      entry.coords === undefined
        ? undefined
        : parseMarbleCoords(typeof entry.coords === 'string' ? entry.coords : '', ',')
    if (declared === null) {
      warn(`skipping Marble template "${key}": unreadable coords`, entry.coords)
      continue
    }

    // Read and validate every fixed PNG header before allocating a decoder bitmap. This makes
    // placement and aggregate-budget failures cheap even when a later piece invalidates the record.
    const prepared: Array<{
      x: number
      y: number
      width: number
      height: number
      blob: Blob
      encodedDimensions: { width: number; height: number }
    }> = []
    if (entry.tiles !== undefined && !isRecord(entry.tiles)) {
      warn(`skipping Marble template "${key}": unreadable tiles`)
      continue
    }
    const pieces = boundedEntries(isRecord(entry.tiles) ? entry.tiles : {}, MAX_MARBLE_TILES)
    if (pieces === null) {
      warn(`skipping Marble template "${key}": too many tiles`)
      continue
    }
    let malformed = false
    let decodedPixels = 0
    const seenCoordinates = new Set<string>()
    for (const [tileKey, base64Value] of pieces) {
      const coords = parseMarbleCoords(tileKey, /[,\s]+/)
      if (coords === null) {
        warn(`skipping Marble template "${key}": unreadable tile coords`, tileKey)
        malformed = true
        break
      }
      const coordinateKey = coords.join(',')
      if (seenCoordinates.has(coordinateKey)) {
        warn(`skipping Marble template "${key}": duplicate tile coords`, tileKey)
        malformed = true
        break
      }
      seenCoordinates.add(coordinateKey)
      if (typeof base64Value !== 'string') {
        warn(`skipping Marble template "${key}": unreadable tile`, tileKey)
        malformed = true
        break
      }
      const source = base64Value.startsWith('data:')
        ? base64Value
        : `data:image/png;base64,${base64Value}`
      if (!/^data:image\/png;base64,/i.test(source)) {
        warn(`skipping Marble template "${key}": tile is not an embedded PNG`, tileKey)
        malformed = true
        break
      }
      try {
        const blob = await blobFromDataUrl(source)
        const dimensions = await pngDimensions(blob)
        decodedWorkPixels += dimensions.width * dimensions.height
        if (decodedWorkPixels > MAX_MARBLE_DECODE_PIXELS) {
          throw new Error('Marble file exceeds the cumulative image decode budget')
        }
        if (
          dimensions.width % MARBLE_DRAW_MULT !== 0 ||
          dimensions.height % MARBLE_DRAW_MULT !== 0
        ) {
          throw new Error('Marble tile does not use the expected 3x stamped encoding')
        }
        const width = dimensions.width / MARBLE_DRAW_MULT
        const height = dimensions.height / MARBLE_DRAW_MULT
        decodedPixels += width * height
        if (decodedPixels > MAX_IMPORT_PIXELS) {
          throw new Error('decoded tiles are too large')
        }
        prepared.push({
          x: (coords[0] ?? 0) * TILE_SIZE + (coords[2] ?? 0),
          y: (coords[1] ?? 0) * TILE_SIZE + (coords[3] ?? 0),
          width,
          height,
          blob,
          encodedDimensions: dimensions,
        })
      } catch (error) {
        warn(`skipping Marble template "${key}": unreadable tile ${tileKey}`, error)
        malformed = true
        break
      }
    }
    if (malformed || prepared.length === 0) continue

    // Declared coords win over the tiles' extent, keeping any transparent margin before the first
    // tile. Without them, the template starts at its top-left tile, as Blue Marble itself reads it.
    const originX =
      declared === undefined
        ? Math.min(...prepared.map((piece) => piece.x))
        : declared[0] * TILE_SIZE + declared[2]
    const originY =
      declared === undefined
        ? Math.min(...prepared.map((piece) => piece.y))
        : declared[1] * TILE_SIZE + declared[3]
    let maxX = originX
    let maxY = originY
    for (const piece of prepared) {
      if (piece.x < originX || piece.y < originY) {
        malformed = true
        break
      }
      maxX = Math.max(maxX, piece.x + piece.width)
      maxY = Math.max(maxY, piece.y + piece.height)
    }
    const width = maxX - originX
    const height = maxY - originY
    if (
      malformed ||
      width <= 0 ||
      height <= 0 ||
      retainedPixels + width * height > MAX_IMPORT_PIXELS ||
      maxX > WORLD_PIXELS ||
      maxY > WORLD_PIXELS
    ) {
      warn(`skipping Marble template "${key}": assembled image is too large or invalid`)
      continue
    }

    const decoded: Array<{
      x: number
      y: number
      width: number
      height: number
      indices: Uint8Array
      movedPixels?: Uint8Array
    }> = []
    let hasPaintedPixels = false
    for (const piece of prepared) {
      try {
        const image = await decodeMarbleTile(piece.blob, piece.encodedDimensions)
        const quantised = await quantise(image.pixels, true)
        if (quantised.opaque > 0) hasPaintedPixels = true
        decoded.push({
          x: piece.x,
          y: piece.y,
          width: image.width,
          height: image.height,
          indices: quantised.indices,
          ...(quantised.movedPixels === undefined ? {} : { movedPixels: quantised.movedPixels }),
        })
      } catch (error) {
        warn(`skipping Marble template "${key}": unreadable tile`, error)
        malformed = true
        break
      }
    }
    if (malformed) continue
    if (!hasPaintedPixels) {
      warn(`skipping ${name}: image has no painted pixels`)
      continue
    }
    const indices = new Uint8Array(width * height).fill(TRANSPARENT_INDEX)
    const movedPixels = new Uint8Array(width * height)
    let moved = 0
    let opaque = 0
    let assembled = 0
    for (const piece of decoded) {
      for (let row = 0; row < piece.height; row++) {
        const target = (piece.y - originY + row) * width + (piece.x - originX)
        for (let column = 0; column < piece.width; column++) {
          const sourceIndex = row * piece.width + column
          assembled++
          if (assembled >= 250_000) {
            assembled = 0
            await yieldToBrowser()
          }
          const index = piece.indices[sourceIndex] ?? TRANSPARENT_INDEX
          if (index === TRANSPARENT_INDEX) continue
          const destination = target + column
          if (indices[destination] === TRANSPARENT_INDEX) opaque++
          const wasMoved = movedPixels[destination] ?? 0
          const isMoved = piece.movedPixels?.[sourceIndex] ?? 0
          moved += isMoved - wasMoved
          movedPixels[destination] = isMoved
          indices[destination] = index
        }
      }
    }

    out.push({
      id: newTemplateId(),
      name,
      source: 'marble',
      sortOrder: marbleSortOrder(key, out.length),
      originX,
      originY,
      width,
      height,
      indices,
      moved,
      opaque,
    })
    retainedPixels += width * height
  }
  return out
}

/** A plain image has no placement of its own, so the caller says where it goes. */
const importImage = async (
  blob: Blob,
  name: string,
  centre: { x: number; y: number },
): Promise<ImportedTemplate[]> => {
  const { width, height } = await pngDimensions(blob)
  const recipe: TemplateRecipe = {
    format: TEMPLATE_RECIPE_FORMAT,
    processor: 'caelestis-nearest',
    processorVersion: TEMPLATE_PROCESSORS['caelestis-nearest'],
    source: { sha256: await sha256Hex(new Uint8Array(await blob.arrayBuffer())), width, height },
    width,
    height,
    colorMetric: 'rgb',
    dithering: false,
    legacyDecode: false,
    palette: ALL_COLOURS,
  }
  const { indices, moved, opaque } = await processRecipe(blob, recipe, { originX: 0, originY: 0 })
  if (!Number.isFinite(centre.x) || !Number.isFinite(centre.y)) return []
  const originX = Math.min(Math.max(0, Math.round(centre.x - width / 2)), WORLD_PIXELS - width)
  const originY = Math.min(Math.max(0, Math.round(centre.y - height / 2)), WORLD_PIXELS - height)
  return [
    {
      id: newTemplateId(),
      name,
      source: 'image',
      sortOrder: 0,
      originX,
      originY,
      width,
      height,
      indices,
      moved,
      opaque,
      ...(await authoringFor(blob, recipe, indices)),
    },
  ]
}

/** Run one import at a time: each holds whole images in memory until it is admitted. */
const exclusive = async <T>(run: () => Promise<T>): Promise<T> => {
  if (importRunning) throw new Error('another template import is already in progress')
  importRunning = true
  try {
    return await run()
  } finally {
    importRunning = false
  }
}

export const importFile = (
  file: File,
  centre: { x: number; y: number },
): Promise<ImportedTemplate[]> =>
  exclusive(async () => {
    const started = performance.now()
    if (file.size > MAX_IMAGE_BYTES) throw new Error('file is too large to import safely')
    const isJson =
      file.name.toLowerCase().endsWith('.wplace') ||
      file.name.toLowerCase().endsWith('.json') ||
      file.type === 'application/json'

    let result: ImportedTemplate[]
    if (isJson) {
      const parsed: unknown = JSON.parse(await file.text())
      if (!isRecord(parsed)) return []
      // Tell them apart by shape rather than by extension: both ship as .json, and only Blue
      // Marble's export holds `templates`.
      result =
        parsed.templates !== undefined ? await importMarble(parsed) : await importWplace(parsed)
    } else {
      result = await importImage(
        file,
        checkedName(file.name.replace(/\.[^.]+$/, ''), 'Image'),
        centre,
      )
    }

    result = result.filter((template) => {
      if (template.opaque > 0) return true
      warn(`skipping ${template.name}: image has no painted pixels`)
      return false
    })

    for (const template of result) {
      log(`imported ${template.name}`, {
        source: template.source,
        size: `${template.width}x${template.height}`,
        origin: `${template.originX},${template.originY}`,
        opaque: template.opaque,
        moved: template.moved,
        ms: Math.round(performance.now() - started),
      })
    }
    return result
  })

/** A template from an archive, with the directories it sat in, outermost first. */
export interface ArchivedTemplate {
  readonly template: ImportedTemplate
  readonly folder: readonly string[]
  /** What a backup kept beside it; absent from any other archive. */
  readonly settings?: TemplateSettings
}

/** A folder a backup lists, by its directories, outermost first, with its own name. */
export interface ArchivedFolder {
  readonly path: readonly string[]
  readonly name: string
  readonly visible: boolean
}

/**
 * What an archive import made, and each entry it left out with the reason. `folders` lists every
 * folder a backup holds, empty ones too; any other archive's folders are named after directories.
 */
export interface ArchiveImport {
  readonly templates: readonly ArchivedTemplate[]
  readonly folders: readonly ArchivedFolder[]
  readonly skipped: readonly { readonly path: string; readonly reason: string }[]
}

/** How large an archive an import reads, so a backup larger than this is refused when made. */
export const MAX_ARCHIVE_BYTES = 256 * 1024 * 1024
export const MAX_ARCHIVE_ENTRIES = 2_000
/** The most pixels, by placement area, one archive import holds in memory before admitting them. */
export const MAX_ARCHIVE_PIXELS = MAX_IMPORT_PIXELS

/** The backup's contents list, if the archive is a backup. */
const readBackup = async (entries: readonly ZipEntry[]): Promise<BackupManifest | null> => {
  const entry = entries.find(({ path }) => path === BACKUP_MANIFEST)
  if (entry === undefined) return null
  if (entry.size > MAX_MANIFEST_BYTES) throw new Error('the backup is too large to restore')
  return parseBackupManifest(await (await entry.read()).text())
}

/** Archivers' bookkeeping that nobody put there on purpose: macOS resource forks, `.DS_Store`. */
const isArchiveClutter = (segments: readonly string[]): boolean =>
  segments.some((segment) => segment === '__MACOSX' || segment.startsWith('.'))

/** Natural path order, so room 2 comes before room 10. */
const byPath = (left: string, right: string): number =>
  left.localeCompare(right, undefined, { numeric: true, sensitivity: 'base' })

/**
 * Every template in a ZIP archive, such as a Ditherette batch: each `.wplace` at its saved place,
 * and each PNG without a `.wplace` beside it as an image at `centre`. A PNG with a `.wplace` beside
 * it is the same artwork, so only the `.wplace` imports. Templates are named after their file and
 * carry the directories they sat in. One unreadable entry is skipped; the rest still import.
 */
export const importArchive = (
  file: File,
  centre: { x: number; y: number },
): Promise<ArchiveImport> =>
  exclusive(async () => {
    if (file.size > MAX_ARCHIVE_BYTES) throw new Error('the archive is too large to import')
    const entries = (await zipEntries(file, MAX_ARCHIVE_ENTRIES))
      .filter((entry) => !entry.path.endsWith('/'))
      .sort((left, right) => byPath(left.path, right.path))
    const backup = await readBackup(entries)
    const settings = new Map(backup?.templates.map(({ path, ...kept }) => [path, kept]))
    const paths = new Set(entries.map((entry) => entry.path.toLowerCase()))
    const templates: ArchivedTemplate[] = []
    const skipped: Array<{ path: string; reason: string }> = []
    let retainedPixels = 0

    for (const entry of entries) {
      const segments = entry.path.split('/')
      if (isArchiveClutter(segments) || entry.path === BACKUP_MANIFEST) continue
      const skip = (reason: string) => {
        warn(`skipping ${entry.path}: ${reason}`)
        skipped.push({ path: entry.path, reason })
      }
      const fileName = segments.at(-1) ?? ''
      const extension = /\.(wplace|png)$/i.exec(fileName)?.[1]?.toLowerCase()
      if (extension === undefined) {
        skip('not a template')
        continue
      }
      const base = entry.path.slice(0, -extension.length - 1)
      if (extension === 'png' && paths.has(`${base}.wplace`.toLowerCase())) continue
      const folder = segments.slice(0, -1)
      if (folder.some((segment) => segment === '' || segment === '..')) {
        skip('its path leaves the archive')
        continue
      }
      const kept = settings.get(entry.path)
      try {
        if (entry.size > MAX_IMAGE_BYTES) throw new Error('the file is too large to import safely')
        const name = checkedName(fileName.slice(0, -extension.length - 1), 'Template')
        const blob = await entry.read()
        let imported: ImportedTemplate[]
        if (extension === 'png') {
          imported = await importImage(blob, name, centre)
        } else {
          const parsed: unknown = JSON.parse(await blob.text())
          if (!isRecord(parsed)) throw new Error('the file is not a .wplace template')
          // A backup's file names are made safe for disk; the template's own name is in the file.
          imported = await importWplace({
            ...parsed,
            name: kept === undefined ? name : checkedName(parsed.name, name),
          })
        }
        const [template] = imported
        if (template === undefined) skip('it has no place on the canvas')
        else if (template.opaque === 0) skip('it has no painted pixels')
        else if (retainedPixels + template.width * template.height > MAX_IMPORT_PIXELS)
          skip('the archive holds more pixels than one import can take')
        else {
          retainedPixels += template.width * template.height
          templates.push({ template, folder, ...(kept === undefined ? {} : { settings: kept }) })
        }
      } catch (error) {
        skip(errorText(error))
      }
    }
    const folders = (backup?.folders ?? []).map(({ path, name, visible }) => ({
      path: path.slice(0, -1).split('/'),
      name,
      visible,
    }))
    log(`imported ${templates.length} templates from ${file.name}`, { skipped: skipped.length })
    return { templates, folders, skipped }
  })

const validMarbleCoords = (parts: readonly number[]): boolean => {
  const [tileX, tileY, pixelX, pixelY] = parts
  return (
    parts.length === 4 &&
    [tileX, tileY, pixelX, pixelY].every((value) => Number.isSafeInteger(value)) &&
    tileX !== undefined &&
    tileY !== undefined &&
    pixelX !== undefined &&
    pixelY !== undefined &&
    tileX >= 0 &&
    tileX < WORLD_TILES &&
    tileY >= 0 &&
    tileY < WORLD_TILES &&
    pixelX >= 0 &&
    pixelX < TILE_SIZE &&
    pixelY >= 0 &&
    pixelY < TILE_SIZE
  )
}

const parseMarbleCoords = (
  value: string,
  separator: string | RegExp,
): [number, number, number, number] | null => {
  const raw = value.trim().split(separator)
  if (raw.length !== 4 || raw.some((part) => !/^-?\d+$/.test(part.trim()))) return null
  const parts = raw.map((part) => Number(part.trim()))
  return validMarbleCoords(parts) ? (parts as [number, number, number, number]) : null
}

/**
 * Where a PNG from Blue Marble's "Download all templates" belongs, from its file name:
 * `tileX-tileY-pixelX-pixelY_Name.png`. Null for any other file name.
 */
export const marbleDownload = (
  fileName: string,
): { readonly x: number; readonly y: number; readonly name: string } | null => {
  const match = /^(\d+-\d+-\d+-\d+)_(.*)\.png$/i.exec(fileName)
  const coords = match?.[1] === undefined ? null : parseMarbleCoords(match[1], '-')
  if (coords === null) return null
  const [tileX, tileY, pixelX, pixelY] = coords
  return { x: tileX * TILE_SIZE + pixelX, y: tileY * TILE_SIZE + pixelY, name: match?.[2] ?? '' }
}

const marbleSortOrder = (key: string, fallback: number): number => {
  const value = Number(key.trim().split(/\s+/)[0])
  return Number.isSafeInteger(value) ? value : fallback
}
