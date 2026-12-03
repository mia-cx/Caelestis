import { expect, test } from 'vitest'
import { withDefaults } from './setting.js'

const defaults = {
  size: 0.6,
  otherColour: '#ffff00' as string | null,
  hiddenColours: [] as number[],
  dither: { algorithm: 'floyd-steinberg', strength: 100 },
}

test('a stored setting keeps what it saved and takes defaults for what it lacks or got wrong', () => {
  const stored = {
    size: 0.4,
    otherColour: null,
    hiddenColours: [3, 7],
    dither: { algorithm: 'bayer-4', strength: 'loud' },
    removed: true,
  }

  expect(withDefaults(defaults, stored)).toEqual({
    size: 0.4,
    otherColour: null,
    hiddenColours: [3, 7],
    dither: { algorithm: 'bayer-4', strength: 100 },
  })
})

test('unreadable storage falls back to the defaults', () => {
  expect(withDefaults(defaults, null)).toEqual(defaults)
  expect(withDefaults(defaults, 'corrupt')).toEqual(defaults)
})
