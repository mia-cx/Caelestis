import { type AnyColumn, sql } from 'drizzle-orm'
import { PREVIOUS_CHANGED } from './previous-changes.js'
import type { SqlDialectName } from './sql-connection.js'

/** The few expressions that differ between SQLite/D1 and PostgreSQL. */
export const sqlDialect = (dialect: SqlDialectName) => {
  const postgres = dialect === 'postgres'
  return {
    nullEqual: postgres ? 'IS NOT DISTINCT FROM' : 'IS',
    greatest: postgres ? 'greatest' : 'max',
    least: postgres ? 'least' : 'min',
    jsonEach: postgres ? 'jsonb_array_elements(?::jsonb)' : 'json_each(?)',
    previousChanged: PREVIOUS_CHANGED[dialect],
    jsonField: (field: string, type: 'text' | 'bigint' | 'json' = 'bigint') => {
      if (!postgres) return `json_extract(value, '$.${field}')`
      if (type === 'json') return `(value -> '${field}')::text`
      return `(value ->> '${field}')::${type}`
    },
    jsonAggregate: (column: AnyColumn) =>
      postgres ? sql<string>`json_agg(${column})::text` : sql<string>`json_group_array(${column})`,
  }
}
