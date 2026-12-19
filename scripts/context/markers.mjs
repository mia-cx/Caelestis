/**
 * Invisible markers that tag each rendered message with its key, for translation-context capture.
 *
 * A capture build wraps every message's output as `open(index) + text + close(index)`, where
 * `index` is the key's position in the catalog. The page walks its text and attributes, finds the
 * markers, strips them, and measures where each message landed. Production builds never load this.
 *
 * Each marker is one sigil and six base-4 digits, all zero-width formatting characters that no
 * catalog message contains. They avoid U+E000 and U+E001, which `Sentence` uses for its slots.
 */

const OPEN = '\u2063'
const CLOSE = '\u2064'
const DIGITS = ['\u200B', '\u200C', '\u200D', '\u2060']
const WIDTH = 6
/** Matches a string that may hold a marker, so callers can skip the rest cheaply. */
export const MAY_HOLD_MARKERS = new RegExp(`[${OPEN}${CLOSE}]`)
const MARKER = new RegExp(`([${OPEN}${CLOSE}])([${DIGITS.join('')}]{${WIDTH}})`, 'g')

/** The most keys six base-4 digits can number. */
export const MAX_KEYS = DIGITS.length ** WIDTH

const digits = (index) => {
  let out = ''
  for (let place = WIDTH - 1; place >= 0; place--)
    out += DIGITS[Math.floor(index / DIGITS.length ** place) % DIGITS.length]
  return out
}

/** The marker that opens the message numbered `index`. */
export const openMarker = (index) => OPEN + digits(index)
/** The marker that closes the message numbered `index`. */
export const closeMarker = (index) => CLOSE + digits(index)

/** `text` tagged as the output of the message numbered `index`. */
export const markMessage = (index, text) => openMarker(index) + text + closeMarker(index)

/**
 * `text` without markers, and each marker it held: open or close, its key's index, and its offset
 * in the stripped text. Zero-width characters outside a whole marker, such as the joiners in an
 * emoji sequence, stay.
 */
export const decodeMarkers = (text) => {
  const marks = []
  let clean = ''
  let last = 0
  for (const match of text.matchAll(MARKER)) {
    clean += text.slice(last, match.index)
    let index = 0
    for (const digit of match[2]) index = index * DIGITS.length + DIGITS.indexOf(digit)
    marks.push({ type: match[1] === OPEN ? 'open' : 'close', index, offset: clean.length })
    last = match.index + match[0].length
  }
  clean += text.slice(last)
  return { clean, marks }
}

/**
 * Pairs the marks found across a run of text segments, in document order, into message spans.
 * Each mark carries its segment; a close pairs with the latest open of the same key, so nested
 * messages (one message's output passed into another) each get their own span. Opens that never
 * close, and closes that never opened, are dropped: code that split a message's output lost them.
 */
export const pairMarkers = (marks) => {
  const open = []
  const spans = []
  for (const mark of marks) {
    if (mark.type === 'open') {
      open.push(mark)
      continue
    }
    const at = open.findLastIndex((candidate) => candidate.index === mark.index)
    if (at === -1) continue
    const [start] = open.splice(at, 1)
    spans.push({ index: mark.index, start, end: mark })
  }
  return spans
}

/** Under this many CSS pixels a box shows no readable text, such as screen-reader-only labels. */
const MIN_VISIBLE = 2

/**
 * A box in CSS pixels, measured in the viewport, as a box in the screenshot of `clip`: offset to
 * the clip's corner, cut to its edges, and scaled to image pixels. `null` when too little of the
 * box shows in the clip to read.
 */
export const toImageBox = (box, clip, scale) => {
  const left = Math.max(box.x, clip.x)
  const top = Math.max(box.y, clip.y)
  const right = Math.min(box.x + box.width, clip.x + clip.width)
  const bottom = Math.min(box.y + box.height, clip.y + clip.height)
  if (right - left < MIN_VISIBLE || bottom - top < MIN_VISIBLE) return null
  const x = Math.round((left - clip.x) * scale)
  const y = Math.round((top - clip.y) * scale)
  return {
    x,
    y,
    width: Math.round((right - clip.x) * scale) - x,
    height: Math.round((bottom - clip.y) * scale) - y,
  }
}
