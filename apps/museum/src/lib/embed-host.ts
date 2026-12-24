/**
 * The embed's end of its connection to the page that frames it (`@caelestis/shared/museum-embed`).
 * It hears only that page, takes only what `readHostMessage` lets through, and answers only the
 * origin that said hello.
 */

import {
  MUSEUM_EMBED_VERSION,
  type MuseumEmbedMessage,
  type MuseumHostMessage,
  type MuseumState,
  museumEnvelope,
  museumMessageVersion,
  readHostMessage,
} from '@caelestis/shared/museum-embed'

/** The least time between two states: about 30 a second, enough for a playhead to glide. */
const REPORT_MS = 33

/**
 * Listens for the page framing this one. `onConnect` is called once it said hello and the map
 * shows, and may be called again. `onMessage` hears its messages after `ready`, except
 * the theme, which it may set before; `state` reads what to report.
 */
export function connectHost(
  onConnect: () => void,
  onMessage: (message: Exclude<MuseumHostMessage, { type: 'hello' }>) => void,
  state: () => MuseumState | undefined,
) {
  const id = String(Math.random())
  let origin: string | undefined
  let ready = false
  /** Why the player stopped, for a host that greets the embed later. */
  let stopped: string | undefined
  let reported = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  function post(message: MuseumEmbedMessage) {
    if (origin) window.parent.postMessage(museumEnvelope(message), origin)
  }

  /** Tells the host the state soon: many changes at once make one message, the latest. */
  function report() {
    if (!origin || !ready) return
    timer ??= setTimeout(
      () => {
        timer = undefined
        reported = performance.now()
        const now = state()
        if (now) post({ type: 'state', ...now })
      },
      Math.max(0, reported + REPORT_MS - performance.now()),
    )
  }

  function greet() {
    if (!origin) return
    if (stopped !== undefined) {
      post({ type: 'error', code: 'player', message: stopped })
      return
    }
    if (!ready) return
    onConnect()
    post({ type: 'ready', id })
    report()
  }

  function receive(event: MessageEvent) {
    if (window.parent === window || event.source !== window.parent) return
    // A page without an origin of its own, such as a sandboxed one, can't be answered safely.
    if (event.origin === 'null' || (origin && event.origin !== origin)) return
    const version = museumMessageVersion(event.data)
    if (version === undefined) return
    const message = version === MUSEUM_EMBED_VERSION ? readHostMessage(event.data) : undefined
    if (message?.type === 'hello') {
      origin = event.origin
      greet()
    } else if (message) {
      if (origin && (ready || message.type === 'theme')) onMessage(message)
    } else {
      const answer: MuseumEmbedMessage =
        version === MUSEUM_EMBED_VERSION
          ? { type: 'error', code: 'message', message: 'The message is not one the embed takes.' }
          : {
              type: 'error',
              code: 'version',
              message: `The embed speaks version ${MUSEUM_EMBED_VERSION}.`,
            }
      window.parent.postMessage(museumEnvelope(answer), event.origin)
    }
  }

  window.addEventListener('message', receive)
  return {
    /** The map shows: the host may talk to it. */
    ready() {
      ready = true
      greet()
    },
    report,
    fail(code: 'player' | 'overlay', message: string) {
      if (code === 'player') stopped = message
      post({ type: 'error', code, message })
    },
    disconnect() {
      clearTimeout(timer)
      window.removeEventListener('message', receive)
    },
  }
}
