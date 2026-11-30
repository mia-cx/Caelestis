import { WORLD_TEMPLATE_SURFACE } from '@caelestis/shared'
import { expect, it } from 'vitest'
import { shardServerBanRoutes } from './port.js'

it('spreads a ban from an earlier season through every season up to the current one', async () => {
  const applied: number[] = []
  const routes = shardServerBanRoutes(
    { season: 0, surface: WORLD_TEMPLATE_SURFACE },
    (season) => ({
      registerPresenceRoom: async () => {},
      applyPresenceBans: async () => {
        applied.push(season)
      },
    }),
    2,
  )
  await routes.spread()
  expect(applied.sort()).toEqual([0, 1, 2])
})
