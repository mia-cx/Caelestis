import {
  COUNTER_OPERATION,
  discardCounterRows,
  exportCounterRows,
  importCounterRows,
  moveCounterOperation,
} from './counter-archive.js'
import { type CounterArchiveTable, initializeCounterTables } from './counter-tables.js'
import type { CoordinatorDatabase } from './database.js'

export const TELEMETRY_SHARD_METHODS = [
  'readDroppedLateCount',
  'readFlushFailureCount',
  'exportCounterRows',
  'importCounterRows',
  'discardCounterRows',
  'beginCounterImport',
  'beginCounterDiscard',
  'closeCounterOperation',
  'freeze',
  'thaw',
] as const

/**
 * Older server archives include the counter shard. Keep those rows and operational metrics
 * portable. Pending paints were already committed to painter history before reaching the shard.
 */
export class TelemetryCoordinator {
  constructor(private readonly database: CoordinatorDatabase) {}

  initialize(): Promise<void> {
    return initializeCounterTables(this.database)
  }

  async readDroppedLateCount(): Promise<number> {
    return (
      await this.database.one<{ count: number }>(
        'SELECT dropped_late_deltas AS count FROM counter_stats WHERE singleton = 1',
      )
    ).count
  }

  async readFlushFailureCount(): Promise<number> {
    return (
      await this.database.one<{ count: number }>(
        'SELECT consecutive_failures AS count FROM flush_retry_state WHERE singleton = 1',
      )
    ).count
  }

  exportCounterRows(
    table: CounterArchiveTable,
    after: readonly (string | number)[] | null,
    limit: number,
  ): Promise<Record<string, string | number>[]> {
    return exportCounterRows(this.database, table, after, limit)
  }

  beginCounterImport(operationId: string): Promise<void> {
    return moveCounterOperation(this.database, operationId, COUNTER_OPERATION.importing)
  }

  beginCounterDiscard(operationId: string): Promise<void> {
    return moveCounterOperation(this.database, operationId, COUNTER_OPERATION.cleaning)
  }

  closeCounterOperation(operationId: string): Promise<void> {
    return moveCounterOperation(this.database, operationId, COUNTER_OPERATION.closed)
  }

  importCounterRows(
    operationId: string,
    table: CounterArchiveTable,
    rows: readonly Readonly<Record<string, string | number>>[],
  ): Promise<void> {
    return importCounterRows(this.database, operationId, table, rows)
  }

  discardCounterRows(operationId: string): Promise<void> {
    return discardCounterRows(this.database, operationId)
  }

  async freeze(operationId: string): Promise<void> {
    await this.database.run(
      'INSERT INTO counter_freeze (operation_id) VALUES (?1) ON CONFLICT DO NOTHING',
      operationId,
    )
  }

  async thaw(operationId: string): Promise<void> {
    await this.database.run('DELETE FROM counter_freeze WHERE operation_id = ?1', operationId)
  }
}
