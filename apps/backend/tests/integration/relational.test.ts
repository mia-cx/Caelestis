import { join } from 'node:path'
import { millis, WORLD_TEMPLATE_SURFACE } from '@caelestis/shared'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { coordinatorDatabase } from '../../src/adapters/node/coordinator-database.js'
import { PostgresConnection } from '../../src/adapters/node/postgres-connection.js'
import { relationalSqlStore } from '../../src/adapters/relational-sql-store.js'
import { schedulerContract } from '../support/scheduler-contract.js'
import {
  leaderboardContractExpected,
  nodeTemplateContractExpected,
  regionRenewalContractExpected,
  runLeaderboardContract,
  runNodeTemplateContract,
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
  it('fences concurrent durable jobs on the selected database', async () => {
    if (connection === undefined) throw new Error('Integration fixture did not open a database')
    await schedulerContract(coordinatorDatabase(connection))
  })
  it('ranks the leaderboard from reporter-reduced painter days in the selected real database', async () => {
    if (connection === undefined) throw new Error('Integration fixture did not open a database')
    await connection.migrate(migrations)
    expect(await runLeaderboardContract(relationalSqlStore(connection))).toEqual(
      leaderboardContractExpected,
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
