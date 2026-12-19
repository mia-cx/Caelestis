import { join } from 'node:path'
import { millis, seconds, WORLD_TEMPLATE_SURFACE } from '@caelestis/shared'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { coordinatorDatabase } from '../../src/adapters/node/coordinator-database.js'
import { readMigrations } from '../../src/adapters/node/migrations.js'
import { PostgresConnection } from '../../src/adapters/node/postgres-connection.js'
import { relationalSqlStore } from '../../src/adapters/relational-sql-store.js'
import { TelemetryCoordinator } from '../../src/coordination/telemetry.js'
import { schedulerContract } from '../support/scheduler-contract.js'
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
} from '../support/sql-contract.js'

const postgresUrl = process.env.CAELESTIS_TEST_POSTGRES_URL

if (process.env.CAELESTIS_INTEGRATION_DATABASE !== '1' || postgresUrl === undefined) {
  throw new Error(
    'Refusing integration database tests. Set CAELESTIS_INTEGRATION_DATABASE=1 and CAELESTIS_TEST_POSTGRES_URL.',
  )
}

const migrations = join(process.cwd(), 'migrations-postgres')

let connection: PostgresConnection | undefined
let closeFixture: (() => Promise<void>) | undefined

beforeEach(async () => {
  const schema = `caelestis_test_${crypto.randomUUID().replaceAll('-', '')}`
  const admin = new PostgresConnection({ connectionString: postgresUrl, ssl: false })
  try {
    await admin.pool.query(`CREATE SCHEMA ${schema}`)
    const fixture = new PostgresConnection({
      connectionString: postgresUrl,
      options: `-c search_path=${schema}`,
      ssl: false,
    })
    connection = fixture
    closeFixture = async () => {
      await fixture.close()
      await admin.pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
      await admin.close()
    }
  } catch (error) {
    await admin.close()
    throw error
  }
})

afterEach(async () => {
  const cleanup = closeFixture
  closeFixture = undefined
  connection = undefined
  await cleanup?.()
})

describe('external relational adapter contract', () => {
  it('recovers a pending minute once and ignores a future bucket during the PostgreSQL upgrade', async () => {
    if (!connection) throw new Error('Integration fixture did not open a database')
    const counters = new TelemetryCoordinator(coordinatorDatabase(connection), connection)
    await counters.initialize()
    for (const migration of readMigrations(migrations)) {
      if (migration.name.startsWith('0043_')) {
        await connection.pool.query(`
          INSERT INTO painter_telemetry_buckets (template_id,wplace_user_id,resolution,bucket_start_s,placed,correct,repairs)
          VALUES ('mural',7,60,0,9,4,0), ('mural',7,60,4102358400,1,1,0);
          INSERT INTO pending_counters VALUES ('mural',0,3,2,1);
        `)
      }
      await connection.pool.query(migration.source)
    }
    await counters.recover()
    await counters.recover()
    const sql = relationalSqlStore(connection)
    const range = {
      templateIds: ['mural'],
      fromSeconds: seconds(0),
      toSeconds: seconds(4102358460),
    }
    expect(await sql.readBuckets({ ...range, resolution: 60 })).toMatchObject([
      { placed: 3, correct: 2, repairs: 1 },
    ])
    expect(await sql.readPainterTotals({ ...range, windows: new Map() }, 1)).toMatchObject([
      { placed: 9 },
    ])
  })

  it('fences concurrent durable jobs on the selected database', async () => {
    if (connection === undefined) throw new Error('Integration fixture did not open a database')
    await schedulerContract(coordinatorDatabase(connection))
  })
  it('ranks the leaderboard from reporter-reduced painter days in the selected real database', async () => {
    if (connection === undefined) throw new Error('Integration fixture did not open a database')
    await connection.migrate(migrations)
    expect(await runLeaderboardContract(relationalSqlStore(connection), connection)).toEqual(
      leaderboardContractExpected,
    )
  })
  it('credits paint misses once in the selected real database', async () => {
    if (connection === undefined) throw new Error('Integration fixture did not open a database')
    await connection.migrate(migrations)
    expect(await runPaintMissContract(relationalSqlStore(connection))).toEqual(
      paintMissContractExpected,
    )
  })
  it('renews many claim owners in one statement in the selected real database', async () => {
    if (connection === undefined) throw new Error('Integration fixture did not open a database')
    await connection.migrate(migrations)
    expect(await runRegionRenewalContract(relationalSqlStore(connection))).toEqual(
      regionRenewalContractExpected,
    )
  })
  it('keeps every browser of an account banned from several at once in the selected real database', async () => {
    if (connection === undefined) throw new Error('Integration fixture did not open a database')
    await connection.migrate(migrations)
    expect(await runServerBanContract(relationalSqlStore(connection))).toEqual(
      serverBanContractExpected,
    )
  })
  it('commits a tile write while a scope-sized progress read is still running', async () => {
    if (connection === undefined) throw new Error('Integration fixture did not open a database')
    await connection.migrate(migrations)
    const sql = relationalSqlStore(connection)
    // A 181-template scope's reads across three tiers, each with its starting frames, on empty
    // history: 1,086 statements, enough to take this database a second or more.
    const queries = Array.from({ length: 181 * 3 }, (_, index) => ({
      versionId: `version-${index}`,
      from: seconds(0),
      to: seconds(1_000_000),
      resolution: 0,
      initialAt: seconds(500_000),
    }))
    const settled: string[] = []
    const read = sql.readTemplateProgress(queries).then(() => settled.push('read'))
    // A write on the tile tables, which take turns with every other batch on them.
    const write = connection
      .batch([connection.prepare('DELETE FROM tile_history WHERE tile_x < 0')])
      .then(() => settled.push('write'))
    await Promise.all([read, write])
    expect(settled).toEqual(['write', 'read'])
  })
  it('keeps clients for tile writes and other queries while several scopes load at once', async () => {
    if (connection === undefined) throw new Error('Integration fixture did not open a database')
    await connection.migrate(migrations)
    await connection.claimOwnership(() => undefined)
    const sql = relationalSqlStore(connection)
    // Four cold scopes each read three tiers at once: twelve read-only batches, more than the nine
    // clients the owner session leaves in the pool.
    const tier = (index: number) =>
      Array.from({ length: 181 }, (_, template) => ({
        versionId: `version-${index}-${template}`,
        from: seconds(0),
        to: seconds(1_000_000),
        resolution: 0,
        initialAt: seconds(500_000),
      }))
    const settled: string[] = []
    const reads = Array.from({ length: 4 * 3 }, (_, index) =>
      sql.readTemplateProgress(tier(index)).then(() => settled.push('read')),
    )
    const write = connection
      .batch([connection.prepare('DELETE FROM tile_history WHERE tile_x < 0')])
      .then(() => settled.push('write'))
    const query = connection
      .prepare('SELECT 1 AS one')
      .first()
      .then(() => settled.push('query'))
    await Promise.all([...reads, write, query])
    expect(settled.slice(0, 2).sort()).toEqual(['query', 'write'])
  })
  it('migrates and preserves shared persistence boundaries in the selected real database', async () => {
    if (connection === undefined) throw new Error('Integration fixture did not open a database')
    await connection.migrate(migrations)
    const sql = relationalSqlStore(connection)
    const createdAt = millis(Date.now())
    await sql.insertAccessToken({
      tokenHash: 'c'.repeat(64),
      label: 'integration token c',
      scope: 'read',
      createdWithToken: 'c'.repeat(64),
      createdAt,
    })
    await sql.insertAccessToken({
      tokenHash: 'd'.repeat(64),
      label: 'integration token d',
      scope: 'read',
      createdWithToken: 'd'.repeat(64),
      createdAt,
    })
    expect((await sql.listAccessTokens()).map((token) => token.tokenHash)).toEqual([
      'c'.repeat(64),
      'd'.repeat(64),
    ])

    expect(await runNodeTemplateContract(sql)).toEqual(nodeTemplateContractExpected)

    const now = Date.now()
    const document = {
      items: [
        {
          id: 'shape',
          op: 'add' as const,
          shape: { kind: 'rectangle' as const, x: 0, y: 0, w: 1, h: 1 },
        },
      ],
    }
    const region = (id: string) => ({
      id,
      season: 1,
      surface: WORLD_TEMPLATE_SURFACE,
      templateId: null,
      claimant: { wplaceUserId: 42, displayName: 'Mia' },
      document,
      rect: { x: 0, y: 0, w: 1, h: 1 },
      label: id,
      createdAt: now,
      expiresAt: now + 1_000,
    })
    await sql.regions.createRegion(region('b'), 'owner')
    await sql.regions.createRegion(region('a'), 'owner')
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
    await sql.regions.expireRegions(now + 1_000)
    expect(await sql.regions.readRegion('a')).toBeNull()
  })
})
