import { expect, it } from 'vitest'
import { LIVE_CAPABILITIES } from '../live/session.js'
import { openMemoryDatabase } from '../node/memory-stores.js'
import { assembleManifest } from './assemble.js'

it('versions the same capabilities the same, whatever order the caller gives', async () => {
  const { sql, close } = openMemoryDatabase()
  const identity = { id: '01890f3e-7b2c-7abc-8def-0000000000aa', name: 'Caelestis' }
  const assemble = (server: Parameters<typeof assembleManifest>[1]['server']) =>
    assembleManifest(sql, { server, season: 0, includeUnpublished: false })
  try {
    const forward = await assemble({ ...identity, auth: 'access_token', ...LIVE_CAPABILITIES })
    const reversed = await assemble({
      ...Object.fromEntries(Object.entries(LIVE_CAPABILITIES).reverse()),
      auth: 'access_token',
      ...identity,
    })
    expect(forward.server).toMatchObject({
      ...identity,
      auth: 'access_token',
      ...LIVE_CAPABILITIES,
    })
    expect(reversed.server).toEqual(forward.server)
    expect(reversed.version).toBe(forward.version)
    // A server that stops offering one capability is a different manifest.
    const { livePaintParts: _, ...fewer } = LIVE_CAPABILITIES
    const changed = await assemble({ ...identity, auth: 'access_token', ...fewer })
    expect(changed.version).not.toBe(forward.version)
  } finally {
    await close()
  }
})
