import { millis, seconds, WORLD_TEMPLATE_SURFACE } from '@caelestis/shared'
import { describe, expect, it } from 'vitest'
import { openMemoryDatabase, seedTileObservation } from '../src/node/memory-stores.js'
import {
  leaderboardContractExpected,
  nodeTemplateContractExpected,
  paintMissContractExpected,
  regionRenewalContractExpected,
  runLeaderboardContract,
  runNodeTemplateContract,
  runPaintMissContract,
  runRegionRenewalContract,
  runServerBanContract,
  serverBanContractExpected,
} from './support/sql-contract.js'

const ids = {
  template: '01890f3e-7b2c-7abc-8def-012345678904',
  version: '01890f3e-7b2c-7abc-8def-012345678905',
  tag: '01890f3e-7b2c-7abc-8def-012345678907',
}
const createdAt = millis(1_000)
const hash = 'a'.repeat(64)
const token = (tokenHash: string) => ({
  tokenHash,
  label: tokenHash,
  scope: 'read' as const,
  createdWithToken: tokenHash,
  createdAt,
})
const version = (
  versionId: string,
  overrides: Partial<{ name: string; nodeId: string | null }> = {},
) => ({
  templateId: ids.template,
  versionId,
  surface: WORLD_TEMPLATE_SURFACE,
  season: 1,
  nodeId: overrides.nodeId ?? null,
  name: overrides.name ?? 'Template',
  createdWithToken: 'f'.repeat(64),
  createdByUserId: null,
  createdAt,
  bbox: { minX: 0, minY: 0, maxX: 1, maxY: 1 },
  totalPixels: 1,
  chunks: [{ tileX: 0, tileY: 0, hash }],
})

describe('SqlStore contract', () => {
  const store = async () => openMemoryDatabase().sql

  it('keeps node and template guards aligned with the relational contract', async () => {
    const sql = await store()
    expect(await runNodeTemplateContract(sql)).toEqual(nodeTemplateContractExpected)
  })

  it('ranks the leaderboard from reporter-reduced painter days', async () => {
    const { sql, connection } = openMemoryDatabase()
    expect(await runLeaderboardContract(sql, connection)).toEqual(leaderboardContractExpected)
  })

  it('credits paint misses once, even against a stale copy', async () => {
    expect(await runPaintMissContract(await store())).toEqual(paintMissContractExpected)
  })

  it('keeps an inactive template’s painter inside a short progress window across folds', async () => {
    const sql = await store()
    await sql.createTemplate(version(ids.version))
    const window = { start: seconds(36_060), end: seconds(36_240) }
    await sql.updateTemplate(ids.template, { progressWindow: window }, millis(2_000))
    await sql.applyPaintEvent('minute', 42, 'Mia', millis(36_120_000), {
      reporterTokenHash: hash,
      painterBuckets: [
        {
          templateId: ids.template,
          wplaceUserId: 42,
          resolution: 60,
          bucketStart: seconds(36_120),
          placed: 3,
          correct: 2,
          repairs: 1,
        },
      ],
    })
    const range = {
      templateIds: [ids.template],
      fromSeconds: seconds(36_000),
      toSeconds: seconds(36_600),
    }
    const picker = () =>
      sql.readPainterTotals({ ...range, windows: new Map([[ids.template, window]]) }, 10)
    const expected = [{ wplaceUserId: 42, placed: 3, correct: 2, repairs: 1 }]
    expect(await picker()).toEqual(expected)
    await sql.foldPaintHistory(seconds(36_000 + 7 * 3_600))
    expect(await picker()).toEqual(expected)
  })

  it('omits a grid bucket starting before an unaligned history range', async () => {
    const sql = await store()
    await sql.applyPaintEvent('minute', 42, 'Mia', millis(120_000), {
      reporterTokenHash: hash,
      painterBuckets: [120, 300].map((at) => ({
        templateId: ids.template,
        wplaceUserId: 42,
        resolution: 60,
        bucketStart: seconds(at),
        placed: 1,
        correct: 1,
        repairs: 0,
      })),
    })
    const query = {
      templateIds: [ids.template],
      resolution: 300,
      fromSeconds: seconds(61),
      toSeconds: seconds(600),
    }
    expect(await sql.readBuckets(query)).toMatchObject([{ bucketStart: 300 }])
    expect(await sql.readPainterBuckets({ ...query, wplaceUserIds: [42] })).toMatchObject([
      { bucketStart: 300 },
    ])
  })

  it('renews many owners in one call, matching credential and painter together', async () => {
    expect(await runRegionRenewalContract(await store())).toEqual(regionRenewalContractExpected)
  })

  it('keeps every browser when one account is banned from several at once', async () => {
    expect(await runServerBanContract(await store())).toEqual(serverBanContractExpected)
  })

  it('keeps tag assignment within existing template ownership and paginates equal-time tokens stably', async () => {
    const sql = await store()
    await sql.createTemplate(version(ids.version))
    expect(await sql.mutateTag({ type: 'create', id: ids.tag, name: 'Important' }, createdAt)).toBe(
      true,
    )
    expect(
      await sql.mutateTag(
        { type: 'assign', id: ids.tag, templateId: ids.template, attached: true },
        createdAt,
      ),
    ).toBe(true)
    expect(await sql.listTemplateTagIds(ids.template)).toEqual([ids.tag])
    expect(
      await sql.mutateTag(
        { type: 'assign', id: ids.tag, templateId: 'missing', attached: true },
        createdAt,
      ),
    ).toBe(false)

    await sql.insertAccessToken(token('b'.repeat(64)))
    await sql.insertAccessToken(token('a'.repeat(64)))
    const page = await sql.listAccessTokens({ limit: 1 })
    expect(page.map((entry) => entry.tokenHash)).toEqual(['a'.repeat(64)])
    const cursor = page[0]
    if (cursor === undefined) throw new Error('token page unexpectedly empty')
    expect(
      (await sql.listAccessTokens({ after: cursor, limit: 1 })).map((entry) => entry.tokenHash),
    ).toEqual(['b'.repeat(64)])
  })

  it('makes observation and paint delivery idempotent at the persistence boundary', async () => {
    const { sql, connection } = openMemoryDatabase()
    const observation = {
      season: 1,
      tile: { x: 0, y: 0 },
      hash,
      observedAt: millis(5_000),
      reportedAt: seconds(5),
      reportedWithToken: 'e'.repeat(64),
      reportedByUserId: 42,
    }
    await seedTileObservation(sql, observation)
    await seedTileObservation(sql, observation)
    expect(await sql.readLatestTile(1, { x: 0, y: 0 })).toMatchObject({
      hash,
      observedAt: millis(5_000),
    })

    const accounting = {
      reporterTokenHash: hash,
      painterBuckets: [
        {
          templateId: ids.template,
          wplaceUserId: 42,
          resolution: 60,
          bucketStart: seconds(0),
          placed: 3,
          correct: 2,
          repairs: 1,
        },
      ],
    }
    expect(await sql.applyPaintEvent('event-1', 42, 'Mia', millis(5_000), accounting)).toBe(true)
    expect(
      await sql.applyPaintEvent('event-1', 42, 'Mia', millis(5_001), {
        reporterTokenHash: 'b'.repeat(64),
        painterBuckets: [],
      }),
    ).toBe(false)
    const claim = await connection
      .prepare("SELECT accounting_json FROM applied_events WHERE event_id = 'event-1'")
      .first<{ accounting_json: string }>()
    expect(JSON.parse(claim?.accounting_json ?? 'null')).toEqual(accounting)
  })

  it('orders claims, refuses a different owner, and removes expired ownership', async () => {
    const sql = await store()
    const now = Date.now()
    const document = {
      items: [
        {
          id: 'shape',
          op: 'add' as const,
          shape: { kind: 'rectangle' as const, x: 0, y: 0, w: 2, h: 2 },
        },
      ],
    }
    const region = (id: string, createdAt: number, expiresAt: number) => ({
      id,
      season: 1,
      surface: WORLD_TEMPLATE_SURFACE,
      templateId: null,
      claimant: { wplaceUserId: 42, displayName: 'Mia' },
      document,
      rect: { x: 0, y: 0, w: 2, h: 2 },
      label: id,
      createdAt,
      expiresAt,
    })
    await sql.regions.createRegion(region('b', now, now + 10_000), 'owner')
    await sql.regions.createRegion(region('a', now, now + 10_000), 'owner')
    expect((await sql.regions.listRegions(1, WORLD_TEMPLATE_SURFACE)).map(({ id }) => id)).toEqual([
      'a',
      'b',
    ])
    expect(
      await sql.regions.updateRegion('a', document, 'other', null, {
        tokenHash: 'other',
        actorId: 42,
        admin: false,
      }),
    ).toBeNull()
    expect(await sql.regions.expireRegions(now + 10_000)).toBeUndefined()
    expect(await sql.regions.readRegion('a')).toBeNull()
    expect(await sql.regions.readRegion('b')).toBeNull()
  })
})
