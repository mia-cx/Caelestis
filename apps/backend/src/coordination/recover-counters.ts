import { COUNTER_GRACE_SECONDS } from '@caelestis/shared'
import type { SqlConnection } from '../adapters/sql-connection.js'
import { sqlDialect } from '../adapters/sql-dialect.js'
import { readArchiveOperation } from '../archive/operation-row.js'
import type { CoordinatorDatabase } from './database.js'

// Each UUID-keyed minute takes under 200 bytes in JSON, well below D1's 2 MB per value.
const PAGE = 5_000

interface Minute {
  template_id: string
  bucket_start_s: number
  placed: number
  correct: number
  repairs: number
}

/**
 * Finish the old coordinator's last flush before accepting new historical writes. The
 * batch already includes retained counts, even when its database reply was lost.
 * Pending increments came later. Replaying a page therefore writes the same totals.
 */
export const recoverCounters = async (
  database: CoordinatorDatabase,
  connection: SqlConnection,
  releasing?: string,
) => {
  const { jsonEach, jsonField, greatest } = sqlDialect(connection.dialect)
  const page = () =>
    database.all<Minute>(`
    WITH minutes AS (
      SELECT template_id, bucket_start_s FROM pending_counters
      UNION SELECT template_id, bucket_start_s FROM flush_batch
      ORDER BY template_id, bucket_start_s LIMIT ${PAGE}
    )
    SELECT m.template_id, m.bucket_start_s,
      COALESCE(p.placed,0) + COALESCE(b.placed,r.placed,0) AS placed,
      COALESCE(p.correct,0) + COALESCE(b.correct,r.correct,0) AS correct,
      COALESCE(p.repairs,0) + COALESCE(b.repairs,r.repairs,0) AS repairs
    FROM minutes AS m
    LEFT JOIN pending_counters AS p USING (template_id,bucket_start_s)
    LEFT JOIN flush_batch AS b USING (template_id,bucket_start_s)
    LEFT JOIN retained_counters AS r USING (template_id,bucket_start_s)
    ORDER BY m.template_id, m.bucket_start_s`)
  let rows = await page()
  if (!rows.length) return
  // An archive that was open during deployment owns recovery until its release.
  if ((await readArchiveOperation(connection))?.operationId !== releasing) return
  while (rows.length) {
    const last = rows.at(-1)
    if (!last) return
    await connection.batch([
      connection
        .prepare(`
        INSERT INTO telemetry_buckets (template_id,resolution,bucket_start_s,placed,correct,repairs)
        SELECT ${jsonField('template_id', 'text')},60,${jsonField('bucket_start_s')},
          ${jsonField('placed')},${jsonField('correct')},${jsonField('repairs')}
        FROM ${jsonEach} WHERE ${jsonField('bucket_start_s')} <= ?
        ON CONFLICT (template_id,resolution,bucket_start_s) DO UPDATE SET
          placed = ${greatest}(telemetry_buckets.placed,excluded.placed),
          correct = ${greatest}(telemetry_buckets.correct,excluded.correct),
          repairs = ${greatest}(telemetry_buckets.repairs,excluded.repairs)
      `)
        .bind(JSON.stringify(rows), Math.floor(Date.now() / 1000) + COUNTER_GRACE_SECONDS),
      // Some old archives have no painter detail at all.
      connection.prepare(
        'UPDATE paint_cutover SET since_s = (SELECT since_s FROM historical_paint_end) WHERE id = 1 AND since_s = 0',
      ),
    ])
    // A crash between databases repeats the cumulative write, never the increment.
    await database.transaction(async (tx) => {
      for (const table of ['pending_counters', 'flush_batch'])
        await tx.run(
          `DELETE FROM ${table} WHERE (template_id,bucket_start_s) <= (?1,?2)`,
          last.template_id,
          last.bucket_start_s,
        )
    })
    if (rows.length < PAGE) return
    rows = await page()
  }
}
