/**
 * When an embed plays: while it should, is on screen, and nobody is dragging a playhead. The
 * viewer's strip and a host page's messages both go through here, so neither undoes the other.
 */

import type { Player, View } from './player.ts'

export function createPlayback(
  view: () => Pick<View, 'clock' | 'playing'>,
  startsPlaying: boolean,
) {
  let player: Pick<Player, 'seek' | 'returnTo' | 'setPlaying'> | undefined
  let onScreen = false
  /** Whether to play when on screen. */
  let resume = startsPlaying
  /** Where a drag began and whether to play on after it, while one is under way. */
  let held: { clock: number; playing: boolean } | undefined

  function hold() {
    if (held) return
    held = { clock: view().clock, playing: resume }
    player?.setPlaying(false)
  }

  function release() {
    if (!held) return
    resume = held.playing
    held = undefined
    if (resume && onScreen) player?.setPlaying(true)
  }

  return {
    /** Takes over `loaded`, which shows its opening view, paused. */
    begin(loaded: Pick<Player, 'seek' | 'returnTo' | 'setPlaying'>) {
      player = loaded
      if (onScreen && resume) player.setPlaying(true)
    },
    /** Plays as the embed comes on screen, if it should, and pauses as it leaves. */
    show(now: boolean) {
      if (now === onScreen) return
      onScreen = now
      if (resume && !held) player?.setPlaying(now)
    },
    /** The viewer's Play or Pause, by what they see it do. */
    toggle() {
      if (held) held.playing = !held.playing
      else {
        resume = !view().playing
        player?.setPlaying(resume)
      }
    },
    /** A host's play or pause. */
    play(on: boolean) {
      if (held) held.playing = on
      else {
        resume = on
        player?.setPlaying(on && onScreen)
      }
    },
    /** A host's drag of its playhead: `move` begins one if `start` never came. Returns the time
     * it moved to, if it did. */
    scrub(phase: 'start' | 'move' | 'end' | 'cancel', time?: number): number | undefined {
      if (phase === 'cancel') {
        const from = held?.clock
        if (from !== undefined) player?.returnTo(from)
        release()
        return from
      }
      if (phase !== 'end') hold()
      if (time !== undefined) player?.seek(time)
      if (phase === 'end') release()
      return time
    },
    get playing() {
      return held?.playing ?? resume
    },
    get scrubbing() {
      return held !== undefined
    },
  }
}
