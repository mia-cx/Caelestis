// Writes src/glyphs.rs, the card's pixel font: the misc-fixed 9x18 bold font from X.Org
// (public domain: "Public domain font. Share and enjoy."), as Debian's xfonts-base installs it.
//
//   node scripts/glyphs.mjs /usr/share/fonts/X11/misc/9x18B.pcf.gz
//
// It keeps the characters place names and the card's own text use: ASCII, Latin-1, Latin
// Extended-A, -B and Additional (Vietnamese), and a few marks of punctuation.
import { readFileSync, writeFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'

const [source] = process.argv.slice(2)
if (!source) throw new Error('usage: node scripts/glyphs.mjs <9x18B.pcf.gz>')
const OUT = new URL('../src/glyphs.rs', import.meta.url)
const RANGES = [
  [0x20, 0x7e],
  [0xa0, 0x24f],
  [0x1e00, 0x1eff],
  [0x2013, 0x2014],
  [0x2018, 0x2019],
  [0x201c, 0x201d],
  [0x2026, 0x2026],
]

const pcf = gunzipSync(readFileSync(source))
const view = new DataView(pcf.buffer, pcf.byteOffset, pcf.byteLength)
if (pcf.toString('latin1', 0, 4) !== '\x01fcp') throw new Error(`${source} isn't a PCF font`)

const tables = new Map()
for (let i = 0, count = view.getInt32(4, true); i < count; i++) {
  const at = 8 + i * 16
  tables.set(view.getInt32(at, true), view.getInt32(at + 12, true))
}
/** A table's format and a reader of its numbers, in the byte order the format names. */
function table(type) {
  const offset = tables.get(type)
  if (offset === undefined) throw new Error(`no table ${type}`)
  const format = view.getInt32(offset, true)
  const little = (format & 4) === 0
  return {
    format,
    start: offset + 4,
    i16: (at) => view.getInt16(at, little),
    u16: (at) => view.getUint16(at, little),
    i32: (at) => view.getInt32(at, little),
  }
}

const ACCELERATORS = 1 << 1
const METRICS = 1 << 2
const BITMAPS = 1 << 3
const ENCODINGS = 1 << 5

const accel = table(ACCELERATORS)
// After 8 bytes of flags, the font's ascent and descent.
const ascent = accel.i32(accel.start + 8)
const descent = accel.i32(accel.start + 12)

const metricsTable = table(METRICS)
const metrics = []
if (metricsTable.format & 0x100) {
  const count = metricsTable.u16(metricsTable.start)
  for (let i = 0; i < count; i++) {
    const at = metricsTable.start + 2 + i * 5
    const [left, right, width, up, down] = [0, 1, 2, 3, 4].map((k) => pcf[at + k] - 0x80)
    metrics.push({ left, right, width, up, down })
  }
} else {
  const count = metricsTable.i32(metricsTable.start)
  for (let i = 0; i < count; i++) {
    const at = metricsTable.start + 4 + i * 12
    const [left, right, width, up, down] = [0, 2, 4, 6, 8].map((k) => metricsTable.i16(at + k))
    metrics.push({ left, right, width, up, down })
  }
}

const bitmaps = table(BITMAPS)
const glyphCount = bitmaps.i32(bitmaps.start)
const offsets = Array.from({ length: glyphCount }, (_, i) => bitmaps.i32(bitmaps.start + 4 + i * 4))
const data = bitmaps.start + 4 + glyphCount * 4 + 16
const pad = 1 << (bitmaps.format & 3)
const msbBit = (bitmaps.format & 8) !== 0

const encodings = table(ENCODINGS)
const [firstCol, lastCol, firstRow, lastRow] = [0, 2, 4, 6].map((k) =>
  encodings.i16(encodings.start + k),
)
const cols = lastCol - firstCol + 1
/** The glyph index for `code`, or undefined. */
function glyphOf(code) {
  const [row, col] = [code >> 8, code & 0xff]
  if (col < firstCol || col > lastCol || row < firstRow || row > lastRow) return undefined
  const at = encodings.start + 10 + ((row - firstRow) * cols + col - firstCol) * 2
  const index = encodings.u16(at)
  return index === 0xffff ? undefined : index
}

const [cellWidth, cellHeight] = [metrics[0].width, ascent + descent]
if (cellWidth > 16) throw new Error(`cells ${cellWidth} wide don't fit a u16 a row`)
/** The font's glyph for `code`, else for the letter it decomposes to with as many of its
 * accents as the font has: Vietnamese `ồ` falls back to `ô`, `ạ` to `a`. */
function glyphOrBase(code) {
  const index = glyphOf(code)
  if (index !== undefined) return index
  const parts = [...String.fromCodePoint(code).normalize('NFD')]
  for (let k = parts.length - 1; k >= 1; k--) {
    const base = [...parts.slice(0, k).join('').normalize('NFC')]
    if (base.length === 1 && glyphOf(base[0].codePointAt(0)) !== undefined)
      return glyphOf(base[0].codePointAt(0))
  }
  return undefined
}

const lines = []
for (const [from, to] of RANGES) {
  for (let code = from; code <= to; code++) {
    const index = glyphOrBase(code)
    if (index === undefined) continue
    const m = metrics[index]
    const rowBytes = Math.ceil(Math.ceil((m.right - m.left) / 8) / pad) * pad
    const rows = new Array(cellHeight).fill(0)
    for (let y = 0; y < m.up + m.down; y++) {
      for (let x = 0; x < m.right - m.left; x++) {
        const byte = pcf[data + offsets[index] + y * rowBytes + (x >> 3)]
        const bit = msbBit ? (byte >> (7 - (x & 7))) & 1 : (byte >> (x & 7)) & 1
        const [cx, cy] = [m.left + x, ascent - m.up + y]
        if (bit && cx >= 0 && cx < cellWidth && cy >= 0 && cy < cellHeight) {
          rows[cy] |= 1 << (cellWidth - 1 - cx)
        }
      }
    }
    lines.push(`    ('\\u{${code.toString(16)}}', [${rows.join(', ')}]),`)
  }
}

writeFileSync(
  OUT,
  `// Written by scripts/glyphs.mjs from X.Org's misc-fixed 9x18 bold (public domain); don't edit.

/// A glyph cell's width and height in font pixels.
pub const CELL: [u32; 2] = [${cellWidth}, ${cellHeight}];

/// Each character's rows, top to bottom, the cell's leftmost pixel in the highest of the low
/// ${cellWidth} bits; sorted by character.
pub static GLYPHS: [(char, [u16; ${cellHeight}]); ${lines.length}] = [
${lines.join('\n')}
];
`,
)
console.log(`${lines.length} glyphs, cells ${cellWidth}×${cellHeight}`)
