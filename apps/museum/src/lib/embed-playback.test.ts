import { describe, expect, it } from 'vitest'
import { createPlayback } from './embed-playback.ts'

/** An embed on screen at moment 100, over a player that does as it's told. */
function embed({ playing = true, onScreen = true } = {}) {
  const view = { clock: 100, playing: false }
  // Snapshots every 60, as older history plays: a seek lands on one, a return doesn't.
  const player = {
    seek: (t: number) => {
      view.clock = Math.round(t / 60) * 60
    },
    returnTo: (t: number) => {
      view.clock = t
    },
    setPlaying: (on: boolean) => {
      view.playing = on
    },
  }
  const playback = createPlayback(() => view, playing)
  playback.show(onScreen)
  playback.begin(player)
  return { view, playback }
}

describe('an embed', () => {
  it('plays on screen, pauses off it, and carries on when back', () => {
    const { view, playback } = embed()
    expect(view.playing).toBe(true)
    playback.show(false)
    expect(view.playing).toBe(false)
    playback.show(true)
    expect(view.playing).toBe(true)
  })

  it('stays paused when back on screen after the viewer paused it', () => {
    const { view, playback } = embed()
    playback.toggle()
    playback.show(false)
    playback.show(true)
    expect(view.playing).toBe(false)
  })

  it('plays once on screen when its host asked before', () => {
    const { view, playback } = embed({ playing: false, onScreen: false })
    playback.play(true)
    expect([view.playing, playback.playing]).toEqual([false, true])
    playback.show(true)
    expect(view.playing).toBe(true)
  })
})

describe("a host's drag of its playhead", () => {
  it.each([true, false])('holds the map at each move, then plays on if it was: %s', (playing) => {
    const { view, playback } = embed({ playing })
    playback.scrub('start')
    playback.scrub('move', 300)
    expect(view).toEqual({ clock: 300, playing: false })
    playback.scrub('move', 190)
    expect(view.clock).toBe(180)
    playback.scrub('end')
    expect(view).toEqual({ clock: 180, playing })
  })

  it.each([true, false])(
    'returns exactly to where it began when cancelled, between two snapshots, playing: %s',
    (playing) => {
      const { view, playback } = embed({ playing })
      playback.scrub('start')
      playback.scrub('move', 300)
      playback.scrub('cancel')
      expect(view).toEqual({ clock: 100, playing })
      expect(playback.scrubbing).toBe(false)
    },
  )

  it('stays held when the embed leaves the screen and comes back', () => {
    const { view, playback } = embed()
    playback.scrub('start')
    playback.show(false)
    playback.show(true)
    expect(view.playing).toBe(false)
    playback.scrub('end')
    expect(view.playing).toBe(true)
  })

  it('stays paused after it when the host paused during it', () => {
    const { view, playback } = embed()
    playback.scrub('start')
    playback.play(false)
    playback.scrub('end')
    expect(view.playing).toBe(false)
  })

  it('changes nothing when cancelled without one under way', () => {
    const { view, playback } = embed()
    playback.scrub('cancel')
    expect(view).toEqual({ clock: 100, playing: true })
  })
})
