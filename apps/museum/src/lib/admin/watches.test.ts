import { describe, expect, it } from 'vitest'
import { addedRate, type Limits, problem, type WatchInput } from './watches.ts'

const LIMITS: Limits = { every: 5, rate: 500, tiles: 20_000, lasts: 31 * 86_400 }
/** 10,000 tiles for `lasts` seconds. */
const watch = (every: number, lasts: number): WatchInput => ({
  name: '',
  x: [0, 99],
  y: [0, 99],
  every,
  from: 1000,
  until: 1000 + lasts,
})

describe('the requests a watch adds', () => {
  it('count every tile once in a watch shorter than its pace', () => {
    expect(addedRate(watch(60, 3600))).toBe('167')
    expect(problem(watch(60, 3600), 0, LIMITS)).toBeUndefined()
    expect(addedRate(watch(60, 5))).toBe('2,000')
    expect(problem(watch(60, 5), 0, LIMITS)).toMatch(/smaller area or a later end: 500/)
    expect(problem(watch(10, 3600), 0, LIMITS)).toMatch(/smaller area or a slower pace: 500/)
  })
})
