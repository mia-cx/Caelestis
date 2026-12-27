/**
 * A stand-in for the museum's embed page, speaking the shared protocol: it checks each message
 * with `readHostMessage`, as the real one does, and plays as `apps/museum/docs/embed.md` says.
 * Only the clock is the test's own: `play` moves it.
 */
import {
  type MuseumEmbedMessage,
  type MuseumHostMessage,
  type MuseumState,
  museumEnvelope,
  readHostMessage,
} from '@caelestis/shared/museum-embed'
import { vi } from 'vitest'

const ORIGIN = 'https://wplace.museum'
const DAY_MS = 86_400_000

type Embed = {
  /** What the page asked of it, oldest first, without the greetings. */
  readonly messages: MuseumHostMessage[]
  readonly state: MuseumState
  readonly post: (message: MuseumEmbedMessage) => void
  readonly play: (ms: number) => void
  readonly press: () => void
}

export class FakeMuseum {
  /** The first and last moments it holds, in Unix milliseconds. */
  range: [number, number]
  /** A museum that can't be reached never answers. */
  reachable = true
  readonly embeds: Embed[] = []

  constructor(range: [number, number]) {
    this.range = range
    const windows = new WeakMap<Element, unknown>()
    const open = () => this.#open()
    vi.spyOn(HTMLIFrameElement.prototype, 'contentDocument', 'get').mockReturnValue(null)
    vi.spyOn(HTMLIFrameElement.prototype, 'contentWindow', 'get').mockImplementation(function (
      this: HTMLIFrameElement,
    ) {
      const known = windows.get(this) ?? open()
      windows.set(this, known)
      return known as Window
    })
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(private readonly on: (entries: { isIntersecting: boolean }[]) => void) {}
        observe = () => this.on([{ isIntersecting: true }])
        disconnect = () => {}
      },
    )
  }

  #open() {
    const state: MuseumState = {
      time: this.range[0],
      playing: true,
      scrubbing: false,
      speed: 3_600_000,
      span: [...this.range],
      range: this.range,
      view: { lat: 0, lng: 0, zoom: 4 },
    }
    let held: { time: number; playing: boolean } | undefined
    /** It played to its span's end and stands there a moment, which a pause doesn't cut short. */
    let atLoopEnd = false
    const setPlaying = (playing: boolean) => {
      if (playing && !atLoopEnd && state.time === state.span[1]) state.time = state.span[0]
      state.playing = playing
    }
    const messages: MuseumHostMessage[] = []
    const within = (time: number) => Math.min(state.span[1], Math.max(state.span[0], time))
    const source: Pick<Window, 'postMessage'> = {
      postMessage: (data: unknown) => {
        const message = readHostMessage(data)
        if (message === undefined) throw new Error(`not understood: ${JSON.stringify(data)}`)
        if (!this.reachable) return
        if (message.type === 'hello') {
          post({ type: 'ready', id: '1' })
          return
        }
        messages.push(message)
        if (message.type === 'span') {
          const [first, newest] = this.range
          // A span after everything it holds becomes its last day.
          state.span =
            message.start < newest
              ? [Math.max(first, message.start), Math.min(newest, message.end ?? newest)]
              : [newest - DAY_MS, newest]
          state.time = state.span[0]
          atLoopEnd = false
        } else if (message.type === 'seek') {
          state.time = within(message.time)
          atLoopEnd = false
        } else if (message.type === 'speed') state.speed = message.speed
        else if (message.type === 'play' || message.type === 'pause') {
          if (held) held.playing = message.type === 'play'
          else setPlaying(message.type === 'play')
        } else if (message.type === 'scrub') {
          if (message.phase === 'cancel') state.time = held?.time ?? state.time
          else {
            held ??= { time: state.time, playing: state.playing }
            if ('time' in message && message.time !== undefined) state.time = within(message.time)
            atLoopEnd = false
          }
          if (message.phase === 'cancel' || message.phase === 'end') {
            state.playing = held?.playing ?? state.playing
            held = undefined
          }
          state.scrubbing = held !== undefined
        } else return
        post({ type: 'state', ...state })
      },
    }
    // Messages between windows always arrive later, so a page also hears states from before its
    // last command.
    const post = (message: MuseumEmbedMessage) => {
      const data = museumEnvelope(message)
      setTimeout(() =>
        window.dispatchEvent(
          new MessageEvent('message', { data, origin: ORIGIN, source: source as Window }),
        ),
      )
    }
    this.embeds.push({
      messages,
      state,
      post,
      play: (ms) => {
        if (state.playing && !state.scrubbing) {
          state.time = within(state.time + (ms / 1_000) * state.speed)
          atLoopEnd = state.time === state.span[1]
        }
        post({ type: 'state', ...state })
      },
      press: () => {
        setPlaying(!state.playing)
        post({ type: 'state', ...state })
      },
    })
    return source
  }

  get embed() {
    const embed = this.embeds.at(-1)
    if (embed === undefined) throw new Error('the page embeds no museum')
    return embed
  }

  /** What the page asked of the newest embed, of one kind. */
  sent<T extends MuseumHostMessage['type']>(type: T) {
    return this.embed.messages.filter(
      (message): message is Extract<MuseumHostMessage, { type: T }> => message.type === type,
    )
  }

  /** Plays on for `ms` of viewing, and tells the page, which hears it once timers run. */
  play(ms: number) {
    this.embed.play(ms)
  }

  /** The viewer clicks the map, or presses Space on it. */
  press() {
    this.embed.press()
  }
}
