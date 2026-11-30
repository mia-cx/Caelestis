// @vitest-environment happy-dom
import type { PresencePeer } from '@caelestis/shared'
import { describe, expect, it } from 'vitest'
import { type SceneInputs, sceneItems } from '../presence-scene.js'
import { moderatablePaintersAt, secondaryGesture } from './painter-menu.js'

const peer = (
  sessionId: string,
  displayName: string,
  rects: Pick<PresencePeer, 'viewport' | 'draft'>,
): PresencePeer => ({
  sessionId,
  painter: { wplaceUserId: sessionId.length, displayName },
  ...rects,
})

// Bea's viewport overlaps Ada's; Cy only drafts, inside both; Dee is elsewhere.
const ada = peer('ada', 'Ada', { viewport: { x: 0, y: 0, w: 100, h: 100 }, draft: null })
const bea = peer('bea', 'Bea', {
  viewport: { x: 50, y: 50, w: 100, h: 100 },
  draft: { rect: { x: 60, y: 60, w: 10, h: 10 }, pixels: 4 },
})
const cy = peer('cy', 'Cy', {
  viewport: null,
  draft: { rect: { x: 55, y: 55, w: 4, h: 4 }, pixels: 2 },
})
const dee = peer('dee', 'Dee', { viewport: { x: 500, y: 500, w: 50, h: 50 }, draft: null })

const scene = (showPresenceViewports = true) =>
  sceneItems({
    view: { peers: [dee, cy, bea, ada], regions: [], online: 4, connected: true, me: null },
    flags: {
      showPresence: true,
      showPresenceViewports,
      showPresenceClaims: true,
      showPresenceClaimsOnlyWhilePainting: false,
    },
    paintOpen: false,
    editingIds: [],
    quickClaims: [],
    quickPreview: null,
    tool: [],
    capture: [],
  } satisfies SceneInputs)

const names = (peers: readonly PresencePeer[]) => peers.map(({ painter }) => painter.displayName)
const everyone = () => true

describe('the painters an administrator’s right-click lists', () => {
  it('lists each painter whose viewport or draft covers the pixel once, by name', () => {
    expect(names(moderatablePaintersAt(scene(), { x: 56, y: 56 }, everyone))).toEqual([
      'Ada',
      'Bea',
      'Cy',
    ])
    // Bea's draft and viewport both cover this pixel; she is listed once.
    expect(names(moderatablePaintersAt(scene(), { x: 120.5, y: 65 }, everyone))).toEqual(['Bea'])
    // Rects are half-open: Ada's right edge is not hers.
    expect(names(moderatablePaintersAt(scene(), { x: 100, y: 10 }, everyone))).toEqual([])
  })

  it('lists only painters this tab administers a server for', () => {
    expect(
      names(moderatablePaintersAt(scene(), { x: 56, y: 56 }, (sessionId) => sessionId === 'bea')),
    ).toEqual(['Bea'])
    expect(moderatablePaintersAt(scene(), { x: 56, y: 56 }, () => false)).toEqual([])
  })

  it('lists no one where viewports are hidden and nothing is drawn', () => {
    expect(names(moderatablePaintersAt(scene(false), { x: 56, y: 56 }, everyone))).toEqual([])
  })
})

type Step = 'press' | 'jitter' | 'drag back' | 'drag' | 'release' | 'menu'

describe('when a right-click opens the painter menu', () => {
  // Each browser's order of press, movement, release and `contextmenu`, and the step that opens
  // the menu, or null where Wplace keeps the gesture.
  it.each<[string, readonly Step[], Step | null]>([
    ['Linux or macOS click: menu at the press', ['press', 'jitter', 'menu', 'release'], 'release'],
    ['Windows click: menu at the release', ['press', 'jitter', 'release', 'menu'], 'menu'],
    ['keyboard menu key', ['menu'], 'menu'],
    ['Linux right-drag back to its start', ['press', 'menu', 'drag', 'drag back', 'release'], null],
    ['Windows right-drag', ['press', 'drag', 'release', 'menu'], null],
  ])('%s', (_, steps, opensAt) => {
    const gesture = secondaryGesture()
    let current: Step = 'press'
    const opened: Step[] = []
    const open = () => opened.push(current)
    for (const step of steps) {
      current = step
      if (step === 'press') gesture.press(100, 100)
      else if (step === 'jitter') gesture.move(102, 101)
      else if (step === 'drag') gesture.move(160, 100)
      else if (step === 'drag back') gesture.move(100, 100)
      else if (step === 'release') gesture.release()
      else gesture.menu(open)
    }
    expect(opened).toEqual(opensAt === null ? [] : [opensAt])
  })
})
