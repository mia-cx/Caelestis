import type { BatchItem } from 'drizzle-orm/batch'
import { drizzle, type SqliteRemoteResult } from 'drizzle-orm/sqlite-proxy'
import { chunkRows, IDS_PER_STATEMENT } from '../db/d1-limits.js'
import type { SqlConnection } from './sql-connection.js'

/** Drizzle over any `SqlConnection`. A `run` answers its changed-row count as its one row. */
export const relationalDatabase = (connection: SqlConnection) =>
  drizzle(
    async (query, parameters, method) => {
      const statement = connection.prepare(query).bind(...parameters)
      if (method === 'run') return { rows: [(await statement.run()).meta.changes] }
      const rows = await statement.raw()
      return { rows: method === 'get' ? (rows[0] ?? []) : rows }
    },
    async (queries) => {
      const results = await connection.batch(
        queries.map(({ sql, params }) => connection.prepare(sql).bind(...params)),
      )
      return results.map((result, index) => ({
        rows:
          queries[index]?.method === 'run'
            ? [result.meta.changes]
            : result.results.map((row) => Object.values(row as Record<string, unknown>)),
      }))
    },
  )

/**
 * `read` over `ids` in chunks small enough for D1's bound-parameter limit, sent as one batch. D1
 * counts a batch as one query against its per-invocation budget, however many statements it holds.
 * A batch answers rows keyed by column name, so `read` must not select two columns of one name.
 */
export const readByIds = async <Query extends BatchItem<'sqlite'>>(
  database: ReturnType<typeof relationalDatabase>,
  ids: readonly string[],
  read: (chunk: string[]) => Query,
): Promise<Query['_']['result']> => {
  const [first, ...rest] = chunkRows([...new Set(ids)], IDS_PER_STATEMENT).map(read)
  if (first === undefined) return []
  return (await database.batch([first, ...rest])).flat()
}

/** The rows a `run` changed, read from the row `relationalDatabase` answers with. */
export const changedRows = (result: SqliteRemoteResult | undefined): number =>
  Number(result?.rows?.[0] ?? 0)
