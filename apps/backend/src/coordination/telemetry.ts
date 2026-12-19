import type { SqlConnection } from '../adapters/sql-connection.js'
import { serialQueue } from '../runtime/serial-queue.js'
import {
  COUNTER_OPERATION,
  discardCounterRows,
  exportCounterRows,
  importCounterRows,
  moveCounterOperation,
} from './counter-archive.js'
import { type CounterArchiveTable, initializeCounterTables } from './counter-tables.js'
import type { CoordinatorDatabase } from './database.js'
import { recoverCounters } from './recover-counters.js'

export const TELEMETRY_SHARD_METHODS = [
  'recover',
  'readDroppedLateCount',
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
 * Retain the old archive format and finish any outstanding pre-cutover template minutes.
 */
export class TelemetryCoordinator {
  private readonly serial = serialQueue()

  constructor(
    private readonly database: CoordinatorDatabase,
    private readonly connection: SqlConnection,
  ) {}

  initialize(): Promise<void> {
    return initializeCounterTables(this.database)
  }

  /** Drain before serving new writes. A concurrent archive freeze waits for the drain. */
  recover(): Promise<void> {
    return this.serial(() => recoverCounters(this.database, this.connection))
  }

  async readDroppedLateCount(): Promise<number> {
    return (
      await this.database.one<{ count: number }>(
        'SELECT dropped_late_deltas AS count FROM counter_stats WHERE singleton = 1',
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
    return this.serial(async () => {
      await moveCounterOperation(this.database, operationId, COUNTER_OPERATION.closed)
      await recoverCounters(this.database, this.connection, operationId)
    })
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
    await this.serial(() =>
      this.database.run(
        'INSERT INTO counter_freeze (operation_id) VALUES (?1) ON CONFLICT DO NOTHING',
        operationId,
      ),
    )
  }

  async thaw(operationId: string): Promise<void> {
    await this.database.run('DELETE FROM counter_freeze WHERE operation_id = ?1', operationId)
  }
}
