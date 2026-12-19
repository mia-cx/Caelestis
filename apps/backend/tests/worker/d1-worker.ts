import { millis } from '@caelestis/shared'
import { d1Connection } from '../../src/adapters/cloudflare/d1-connection.js'
import { relationalSqlStore } from '../../src/adapters/relational-sql-store.js'
import {
  runLeaderboardContract,
  runNodeTemplateContract,
  runPaintMissContract,
  runRegionRenewalContract,
  runServerBanContract,
} from '../support/sql-contract.js'

const assertEqual = (actual: unknown, expected: unknown): void => {
  if (JSON.stringify(actual) !== JSON.stringify(expected))
    throw new Error('D1 contract assertion failed')
}

export default {
  async fetch(request: Request, env: { readonly DB: D1Database }): Promise<Response> {
    if (new URL(request.url).pathname === '/migrate') {
      for (const statement of (await request.text()).split('--> statement-breakpoint'))
        if (statement.trim()) await env.DB.prepare(statement).run()
      return new Response(null, { status: 204 })
    }
    const connection = d1Connection(env.DB)
    const sql = relationalSqlStore(connection)
    const createdAt = millis(100)
    for (const tokenHash of ['b'.repeat(64), 'a'.repeat(64)])
      await sql.insertAccessToken({
        tokenHash,
        label: tokenHash,
        scope: 'read',
        createdWithToken: tokenHash,
        createdAt,
      })
    const initial = await sql.readServerSettings()
    assertEqual(
      [initial.name, initial.description, initial.homeCopy, initial.logo],
      [null, null, null, null],
    )
    await sql.writeServerSettings({ name: 'D1 server' })
    await sql.writeServerSettings({ description: 'real binding' })
    await sql.writeServerSettings({ homeCopy: 'Welcome painters', logoText: 'UP' })
    return Response.json({
      tokenHashes: (await sql.listAccessTokens()).map((token) => token.tokenHash),
      settings: await sql.readServerSettings(),
      nodeTemplate: await runNodeTemplateContract(sql),
      leaderboard: await runLeaderboardContract(sql, connection),
      regionRenewal: await runRegionRenewalContract(sql),
      serverBans: await runServerBanContract(sql),
      paintMisses: await runPaintMissContract(sql),
    })
  },
}
