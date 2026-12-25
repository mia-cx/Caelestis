import { describe, expect, it } from 'vitest'
import { readWatch } from '../server/watches.ts'
import { problem, type WatchInput } from './watches.ts'

/** A watch every minute, lasting `lasts` seconds from an hour from now. */
const watch = (lasts: number): WatchInput => {
  const from = Math.floor(Date.now() / 1000) + 3600
  return { name: '', x: [0, 9], y: [0, 9], every: 60, from, until: from + lasts }
}
const send = (body: WatchInput) =>
  readWatch(new Request('https://museum.test', { method: 'POST', body: JSON.stringify(body) }))

describe('a watch shorter than its own pace', () => {
  it('can be neither saved in the form nor sent to the Worker', async () => {
    expect(problem(watch(59), 0)).toBe('Choose an end at least 1 min after the start.')
    await expect(send(watch(59))).rejects.toMatchObject({ status: 400 })

    const whole = watch(60)
    expect(problem(whole, 0)).toBeUndefined()
    expect(await send(whole)).toEqual(whole)
  })
})
