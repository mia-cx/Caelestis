import type { SqlDialectName } from './sql-connection.js'

const POSTGRES_SETTING = 'caelestis.changed_rows'

/**
 * A batch statement's condition "the previous statement changed a row". SQLite answers it with
 * `changes()`. PostgreSQL has no equivalent, so its connection stores the previous statement's
 * count in a session setting before running a statement that reads it.
 */
export const PREVIOUS_CHANGED: Readonly<Record<SqlDialectName, string>> = {
  sqlite: 'changes() > 0',
  postgres: `current_setting('${POSTGRES_SETTING}')::bigint > 0`,
}

/** The PostgreSQL statement that stores the previous count, its one parameter. */
export const SET_PREVIOUS_CHANGES = `SELECT set_config('${POSTGRES_SETTING}', $1, true)`

export const readsPreviousChanges = (dialect: SqlDialectName, query: string): boolean =>
  query.includes(PREVIOUS_CHANGED[dialect])
