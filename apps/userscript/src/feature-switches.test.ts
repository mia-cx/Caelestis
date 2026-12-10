import { afterEach, expect, it } from 'vitest'
import {
  featureOn,
  loadFeatureSwitches,
  parseFeatureSwitches,
  setFeatureOn,
} from './feature-switches.js'
import type { FeatureId } from './features.js'

const DEFAULTS = new Map<FeatureId, boolean>([
  ['charge-countdown', true],
  ['level-calculator', true],
])

afterEach(() => localStorage.clear())

it('reads a missing, unknown or malformed switch as its default', () => {
  const stored = JSON.stringify({
    'charge-countdown': 'off',
    'retired-feature': false,
  })
  expect(Object.fromEntries(parseFeatureSwitches(stored, DEFAULTS))).toEqual({
    'charge-countdown': true,
    'level-calculator': true,
  })
  for (const unreadable of [null, '', '{', '[false]', 'false'])
    expect([...parseFeatureSwitches(unreadable, DEFAULTS).values()]).toEqual([true, true])
})

it('keeps a switched-off feature off across a reload', () => {
  loadFeatureSwitches(DEFAULTS)
  setFeatureOn('charge-countdown', false)
  expect(featureOn('charge-countdown')).toBe(false)

  loadFeatureSwitches(DEFAULTS)
  expect(featureOn('charge-countdown')).toBe(false)
  expect(featureOn('level-calculator')).toBe(true)

  setFeatureOn('charge-countdown', true)
  loadFeatureSwitches(DEFAULTS)
  expect(featureOn('charge-countdown')).toBe(true)
})
