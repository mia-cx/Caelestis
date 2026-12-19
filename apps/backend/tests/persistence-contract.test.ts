import { millis, seconds, WORLD_TEMPLATE_SURFACE } from '@caelestis/shared'
import { describe, expect, it } from 'vitest'
import { openMemoryDatabase, seedTileObservation } from '../src/node/memory-stores.js'
import { beforePaintCutover } from './support/paint-upgrade.js'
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

  it('discards impossible future paint without postponing the switch for other templates', async () => {
    const { connection, sql, upgrade, close } = beforePaintCutover()
    await sql.createTemplate(version(ids.version))
    const future = 4_102_358_400 // 2099-12-31 UTC
    await connection.batch([
      connection.prepare("INSERT INTO telemetry_buckets VALUES ('other',60,0,1,1,0)"),
      connection
        .prepare('INSERT INTO telemetry_buckets VALUES (?,60,?,1,1,0)')
        .bind(ids.template, future),
      connection
        .prepare(
          'INSERT INTO painter_telemetry_buckets (template_id,wplace_user_id,resolution,bucket_start_s,placed,correct,repairs) VALUES (?,7,60,?,1,1,0)',
        )
        .bind(ids.template, future),
      connection
        .prepare(
          'INSERT INTO contributions (template_id,wplace_user_id,day_s,reported_with_token,reported_by_user_id,placed,correct,repairs) VALUES (?,7,?,?,7,1,1,0)',
        )
        .bind(ids.template, future, hash),
      connection
        .prepare(`INSERT INTO paint_misses (template_id,event_id,part,version_id,wplace_user_id,reported_with_token,occurred_at_s,painter_resolution,pixels)
        VALUES (?,'future',0,?,7,?,?,60,'[[0,0,0,0,3,1]]')`)
        .bind(ids.template, ids.version, hash, future),
    ])
    upgrade()
    expect(
      await connection
        .prepare('SELECT since_s = (unixepoch() / 86400 + 1) * 86400 AS ok FROM paint_cutover')
        .first(),
    ).toEqual({ ok: 1 })
    const query = {
      templateIds: [ids.template],
      includeUnpublished: true,
      fromSeconds: seconds(0),
      toSeconds: seconds(future + 60),
      resolution: 60,
    }
    expect(await sql.readBuckets(query)).toEqual([])
    expect(await sql.readPainterTotals({ ...query, windows: new Map() }, 10)).toEqual([])
    expect(await sql.readLeaderboard(query, 10)).toEqual([])
    expect(await sql.listStaleMissTemplates()).toEqual([])
    expect(await sql.readPaintMisses(ids.template, 'next', 10)).toEqual([])
    await close()
  })

  it('keeps every historical grid and combines both sides of the cutover once across folds', async () => {
    const { connection, sql, upgrade, close } = beforePaintCutover()
    const templateId = ids.template
    await sql.createTemplate(version(ids.version))
    // At zero, a template five-minute bucket precedes its painter detail. In the next
    // six-hour cell the ladders differ. The third cell has cumulative overlapping tiers.
    const tiers = [60, 300, 900, 3600, 21600]
    const template = connection.prepare('INSERT INTO telemetry_buckets VALUES (?, ?, ?, ?, 1, 1)')
    const painter = connection.prepare(`INSERT INTO painter_telemetry_buckets
      (template_id,wplace_user_id,resolution,bucket_start_s,placed,correct,repairs)
      VALUES (?,42,?,?,?,1,0)`)
    await connection.batch([
      template.bind(templateId, 300, 0, 5),
      painter.bind(templateId, 60, 180, 2),
      template.bind(templateId, 60, 21600, 7),
      painter.bind(templateId, 60, 21600, 2),
      ...tiers.flatMap((tier, index) => [
        template.bind(templateId, tier, 43200, 10 + index),
        painter.bind(templateId, tier, 43200, 3 + index),
      ]),
      connection
        .prepare(`INSERT INTO contributions (
        template_id,wplace_user_id,day_s,reported_with_token,reported_by_user_id,placed,correct,repairs
      ) VALUES (?,42,0,?,42,34,8,2),(?,42,0,?,43,30,10,1),(?,42,86400,?,42,0,0,0)`)
        .bind(templateId, hash, templateId, hash, templateId, hash),
    ])
    upgrade()
    const row = await connection
      .prepare('SELECT since_s FROM paint_cutover')
      .first<{ since_s: number }>()
    if (!row) throw new Error('Missing cutover')
    const boundary = row.since_s
    expect(boundary % 86400).toBe(0)
    const templateIds = [templateId]
    const historical = { templateIds, fromSeconds: seconds(0), toSeconds: seconds(86400) }
    const contributions = { ...historical, includeUnpublished: true }
    const painterIds = { wplaceUserIds: [42] }
    const checkHistorical = async () => {
      for (const [index, resolution] of tiers.entries()) {
        for (const exact of [true, false]) {
          // A cumulative overlap contributes just the selected tier, even on adaptive reads.
          const query = {
            ...historical,
            resolution,
            exact,
            fromSeconds: seconds(21601),
            toSeconds: seconds(43201),
          }
          expect(await sql.readBuckets(query)).toEqual([
            {
              templateId,
              resolution,
              bucketStart: 43200,
              placed: 10 + index,
              correct: 1,
              repairs: 1,
            },
          ])
          expect(await sql.readPainterBuckets({ ...query, ...painterIds })).toEqual([
            {
              templateId,
              wplaceUserId: 42,
              resolution,
              bucketStart: 43200,
              placed: 3 + index,
              correct: 1,
              repairs: 0,
            },
          ])
          const aligned = {
            ...historical,
            resolution,
            exact,
            fromSeconds: seconds(21600),
            toSeconds: seconds(43200),
          }
          const visible = resolution === 60 || !exact
          expect(await sql.readBuckets(aligned)).toMatchObject(visible ? [{ placed: 7 }] : [])
          expect(await sql.readPainterBuckets({ ...aligned, ...painterIds })).toMatchObject(
            visible ? [{ placed: 2 }] : [],
          )
        }
      }
      const partial = { ...historical, resolution: 300, toSeconds: seconds(100) }
      expect(await sql.readBuckets(partial)).toMatchObject([{ bucketStart: 0, placed: 5 }])
      expect(await sql.readPainterBuckets({ ...partial, ...painterIds })).toEqual([])
      // Unlike adaptive history, the original picker sums every stored painter tier.
      expect(await sql.readPainterTotals({ ...historical, windows: new Map() }, 10)).toMatchObject([
        { placed: 29, correct: 7, repairs: 0 },
      ])
      expect(await sql.readContributions(contributions)).toMatchObject([
        { day: 0, placed: 34, correct: 10, repairs: 2 },
      ])
      expect(await sql.readLeaderboard(contributions, 10)).toMatchObject([
        { placed: 34, correct: 10, repairs: 2, activeDays: 1 },
      ])
      const unaligned = { ...contributions, fromSeconds: seconds(1) }
      expect(await sql.readContributions(unaligned)).toEqual([])
      expect(await sql.readLeaderboard(unaligned, 10)).toEqual([])
    }
    await checkHistorical()
    expect(await sql.readLeaderboard({ templateIds, includeUnpublished: true }, 10)).toMatchObject([
      { activeDays: 1, lastDay: 0 },
    ])
    await sql.applyPaintEvent('first-new', 42, 'Mia', millis(boundary * 1000), {
      reporterTokenHash: hash,
      painterBuckets: [
        {
          templateId,
          wplaceUserId: 42,
          resolution: 60,
          bucketStart: seconds(boundary),
          placed: 4,
          correct: 3,
          repairs: 1,
        },
      ],
    })
    const both = { ...contributions, toSeconds: seconds(boundary + 1), resolution: 21600 }
    const checkBoth = async () => {
      expect(await sql.readContributions(both)).toMatchObject([
        { day: 0, placed: 34 },
        { day: boundary, placed: 4 },
      ])
      expect(await sql.readLeaderboard(both, 10)).toMatchObject([
        { placed: 38, correct: 13, repairs: 3, activeDays: 2 },
      ])
      expect(await sql.readPainterTotals({ ...both, windows: new Map() }, 10)).toMatchObject([
        { placed: 33, correct: 10, repairs: 1 },
      ])
      expect((await sql.readBuckets(both)).map((row) => row.placed)).toEqual([5, 7, 14, 4])
      expect(
        (await sql.readPainterBuckets({ ...both, ...painterIds })).map((row) => row.placed),
      ).toEqual([2, 2, 7, 4])
    }
    await checkBoth()
    await sql.foldPaintHistory(seconds(boundary + 32 * 86400))
    await checkHistorical()
    await checkBoth()
    await close()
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

  it('keeps in-range minutes at the start of an unaligned history range', async () => {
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
    const expected = [
      { bucketStart: 120, resolution: 60 },
      { bucketStart: 300, resolution: 300 },
    ]
    expect(await sql.readBuckets(query)).toMatchObject(expected)
    expect(await sql.readPainterBuckets({ ...query, wplaceUserIds: [42] })).toMatchObject(expected)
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
