/**
 * How a page controls the Wplace Museum player it embeds (`https://wplace.museum/embed`), over
 * `postMessage`. The museum checks what arrives with `readHostMessage`; a host page connects with
 * `connectMuseumEmbed`. `apps/museum/docs/embed.md` describes the links and messages in full.
 *
 * Times are Unix milliseconds. Speeds are archive milliseconds per second of viewing. Positions
 * are pixels on Wplace's canvas: a tile is 1000 pixels wide and the canvas 2048 tiles.
 */

import { isRecord } from './guards.js'

/** Raised when a message changes in a way an older host or embed would misread. */
export const MUSEUM_EMBED_VERSION = 1
/** Marks the protocol's messages among others a page may receive. */
const PROTOCOL = 'wplace-museum'
/** Pixels along each side of Wplace's canvas. */
const CANVAS_PIXELS = 2_048_000
/** The last moment a JavaScript date can hold, in Unix milliseconds. */
const LATEST = 8.64e15

/** What one overlay may hold. A large template goes as an image per tile. */
export const MUSEUM_OVERLAY_LIMITS = {
  images: 1024,
  /** Bytes of PNG in all. */
  bytes: 64 * 1024 * 1024,
  /** Pixels along each side of an image. */
  side: 4096,
} as const

/** A PNG whose top left pixel lies on canvas pixel `x`, `y`. */
export type MuseumOverlayImage = { x: number; y: number; png: Blob }

/** Where the map looks: its centre in degrees and a web map's zoom level. */
export type MuseumView = { lat: number; lng: number; zoom: number }

/** What a host page asks of the embed. */
export type MuseumHostMessage =
  /** Opens the connection. The embed answers `ready`, now or once it shows the map. */
  | { type: 'hello' }
  | { type: 'play' }
  | { type: 'pause' }
  /** Jumps to `time`, playing on if it was playing. */
  | { type: 'seek'; time: number }
  /** A drag of the playhead: it holds playback from `start` until `end`, which plays on if it was
   * playing, or `cancel`, which also returns to where the drag began. */
  | { type: 'scrub'; phase: 'start' | 'cancel' }
  | { type: 'scrub'; phase: 'move'; time: number }
  | { type: 'scrub'; phase: 'end'; time?: number }
  | { type: 'speed'; speed: number }
  /** Loops `start` to `end`, or to the newest moment, beginning at `start`. */
  | { type: 'span'; start: number; end?: number }
  /** `auto` follows the viewer's system. */
  | { type: 'theme'; theme: 'day' | 'night' | 'auto' }
  | ({ type: 'view'; animate?: boolean } & MuseumView)
  /** Frames the canvas pixels from `x[0]`, `y[0]` up to `x[1]`, `y[1]`. For an area across the
   * antimeridian, `x[1]` runs past the canvas's width. */
  | { type: 'fit'; x: [number, number]; y: [number, number]; animate?: boolean }
  /** Replaces every image drawn over the map; an empty list clears them. */
  | { type: 'overlay'; images: MuseumOverlayImage[] }
  /** How opaque the images are together, 0 to 1. They start at 1. */
  | { type: 'overlay-opacity'; opacity: number }

/** What the embed shows. */
export type MuseumState = {
  /** The playhead. */
  time: number
  /** Whether it plays, or will once a drag ends or the embed is back on screen. */
  playing: boolean
  /** A drag of the playhead is under way: the host's own position leads. */
  scrubbing: boolean
  speed: number
  /** The span it loops. */
  span: [number, number]
  /** The first and last moments there are to play. */
  range: [number, number]
  view: MuseumView
}

/** What the embed tells its host page. */
export type MuseumEmbedMessage =
  /** The map shows and takes messages. `id` is new each time the embed's page loads. */
  | { type: 'ready'; id: string }
  /** Something in it changed; about 30 a second at most. */
  | ({ type: 'state' } & MuseumState)
  /** `player`: the player stopped. `overlay`: an image couldn't be drawn. `message`: a message
   * wasn't understood. `version`: the host speaks another version. `message` is for developers. */
  | { type: 'error'; code: 'player' | 'overlay' | 'message' | 'version'; message: string }

/** `message` as it is posted, marked with the protocol and its version. */
export const museumEnvelope = <T extends MuseumHostMessage | MuseumEmbedMessage>(message: T) => ({
  ...message,
  protocol: PROTOCOL,
  version: MUSEUM_EMBED_VERSION,
})

/** The version of the protocol `data` was posted with, or undefined for anything else. */
export const museumMessageVersion = (data: unknown): unknown =>
  isRecord(data) && data.protocol === PROTOCOL ? data.version : undefined

const within = (value: unknown, low: number, high: number): value is number =>
  typeof value === 'number' && value >= low && value <= high
const isTime = (value: unknown): value is number => within(value, -LATEST, LATEST)

/** `value` as a range from a lower to a higher number, both in `0..=high`. */
const readRange = (value: unknown, high: number): [number, number] | undefined => {
  if (!Array.isArray(value) || value.length !== 2) return undefined
  const [from, to] = value
  return within(from, 0, high) && within(to, 0, high) && from < to ? [from, to] : undefined
}

const readImages = (value: unknown): MuseumOverlayImage[] | undefined => {
  if (!Array.isArray(value) || value.length > MUSEUM_OVERLAY_LIMITS.images) return undefined
  const images: MuseumOverlayImage[] = []
  let bytes = 0
  // By index, so a hole in the list fails as a missing image does.
  for (let i = 0; i < value.length; i++) {
    const image: unknown = value[i]
    if (!isRecord(image) || !(image.png instanceof Blob)) return undefined
    const { x, y, png } = image
    if (!Number.isInteger(x) || !within(x, 0, CANVAS_PIXELS - 1)) return undefined
    if (!Number.isInteger(y) || !within(y, 0, CANVAS_PIXELS - 1)) return undefined
    bytes += png.size
    images.push({ x, y, png })
  }
  return bytes <= MUSEUM_OVERLAY_LIMITS.bytes ? images : undefined
}

/**
 * The host message in `data`, or undefined when any part of it is missing, of the wrong type or
 * out of bounds. Holds only the fields the protocol names. A PNG's own content is still unchecked.
 */
export const readHostMessage = (data: unknown): MuseumHostMessage | undefined => {
  if (!isRecord(data)) return undefined
  const { type } = data
  switch (type) {
    case 'hello':
    case 'play':
    case 'pause':
      return { type }
    case 'seek':
      return isTime(data.time) ? { type, time: data.time } : undefined
    case 'scrub': {
      const { phase, time } = data
      if (phase === 'start' || phase === 'cancel') return { type, phase }
      if (phase === 'end' && time === undefined) return { type, phase }
      return (phase === 'move' || phase === 'end') && isTime(time)
        ? { type, phase, time }
        : undefined
    }
    case 'speed':
      return within(data.speed, Number.MIN_VALUE, Number.MAX_VALUE)
        ? { type, speed: data.speed }
        : undefined
    case 'span': {
      const { start, end } = data
      if (!isTime(start)) return undefined
      if (end === undefined) return { type, start }
      return isTime(end) && start < end ? { type, start, end } : undefined
    }
    case 'theme': {
      const { theme } = data
      return theme === 'day' || theme === 'night' || theme === 'auto' ? { type, theme } : undefined
    }
    case 'view': {
      const { lat, lng, zoom } = data
      return within(lat, -90, 90) && within(lng, -180, 180) && within(zoom, -10, 30)
        ? { type, lat, lng, zoom, animate: data.animate === true }
        : undefined
    }
    case 'fit': {
      const x = readRange(data.x, 2 * CANVAS_PIXELS)
      const y = readRange(data.y, CANVAS_PIXELS)
      return x && y && x[1] - x[0] <= CANVAS_PIXELS
        ? { type, x, y, animate: data.animate === true }
        : undefined
    }
    case 'overlay': {
      const images = readImages(data.images)
      return images && { type, images }
    }
    case 'overlay-opacity':
      return within(data.opacity, 0, 1) ? { type, opacity: data.opacity } : undefined
    default:
      return undefined
  }
}

/** How often a host says hello until the embed answers, in milliseconds. */
const HELLO_MS = 250

/** A host page's connection to the embed in an iframe. */
export type MuseumEmbed = {
  /** Asks the embed for `message`. It takes them once `onReady` has been called. */
  send: (message: MuseumHostMessage) => void
  disconnect: () => void
}

/**
 * Connects to the museum embed in `iframe`, whose `src` must be set. `onReady` is called when the
 * embed takes messages, and again each time the iframe loads anew: hand it the overlay there.
 *
 * While the viewer drags a playhead of the host's own, and while `state.scrubbing`, draw that
 * playhead where the viewer holds it: states sent before the embed heard of the drag's end are
 * still arriving.
 */
export const connectMuseumEmbed = (
  iframe: HTMLIFrameElement,
  on: {
    onReady: () => void
    onState: (state: MuseumState) => void
    onError?: (error: Extract<MuseumEmbedMessage, { type: 'error' }>) => void
  },
): MuseumEmbed => {
  const { origin } = new URL(iframe.src)
  const send = (message: MuseumHostMessage): void =>
    iframe.contentWindow?.postMessage(museumEnvelope(message), origin)

  let greeting: ReturnType<typeof setInterval> | undefined
  let connected: string | undefined
  const greet = (): void => {
    // Until it navigates, the iframe holds a blank page of the host's own origin, and the browser
    // logs an error for a message to the museum's.
    if (iframe.contentDocument?.URL !== 'about:blank') send({ type: 'hello' })
  }
  const startGreeting = (): void => {
    clearInterval(greeting)
    greeting = setInterval(greet, HELLO_MS)
    greet()
  }

  const receive = (event: MessageEvent): void => {
    if (event.source !== iframe.contentWindow || event.origin !== origin) return
    const version = museumMessageVersion(event.data)
    if (version === undefined) return
    // The origin is the museum's, whose messages carry the shapes above.
    const message = event.data as MuseumEmbedMessage
    // Every version keeps the shape of an error, so a host hears that it speaks another one.
    if (message.type === 'error') {
      // Neither changes until the iframe loads anew, so stop asking.
      if (message.code === 'player' || message.code === 'version') clearInterval(greeting)
      on.onError?.(message)
    }
    if (version !== MUSEUM_EMBED_VERSION) return
    if (message.type === 'state') on.onState(message)
    if (message.type !== 'ready') return
    clearInterval(greeting)
    // The iframe's `load` can come after the embed is ready, and greets it once more.
    if (message.id === connected) return
    connected = message.id
    on.onReady()
  }

  window.addEventListener('message', receive)
  iframe.addEventListener('load', startGreeting)
  startGreeting()
  return {
    send,
    disconnect: () => {
      clearInterval(greeting)
      window.removeEventListener('message', receive)
      iframe.removeEventListener('load', startGreeting)
    },
  }
}
