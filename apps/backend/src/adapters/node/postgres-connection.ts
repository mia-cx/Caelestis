import { randomUUID } from 'node:crypto'
import { getTableName } from 'drizzle-orm'
import { DatabaseError, Pool, type PoolClient, type PoolConfig, types } from 'pg'
import {
  canvasTiles,
  statusReadModelRevisions,
  templateAlarmTileStatuses,
  templateTileMeasurements,
  templateTileStatuses,
  tileBlobObjects,
  tileBlobReservations,
  tileHistory,
} from '../../db/schema.js'
import { type IngestCommand, ingestTimings } from '../../metrics/ingest-timing.js'
import { causes } from '../../runtime/errors.js'
import { type SerialQueue, serialQueue } from '../../runtime/serial-queue.js'
import { type ConstraintKind, ConstraintViolation } from '../constraint-violation.js'
import { SET_PREVIOUS_CHANGES } from '../previous-changes.js'
import type {
  SqlConnection,
  SqlResult,
  SqlStatement,
  TransactionalSqlConnection,
} from '../sql-connection.js'
import {
  DriverStatement,
  type Executed,
  runBatch,
  type StatementDriver,
} from './driver-statement.js'
import { assertUnchanged, readMigrations } from './migrations.js'

/** Translate parameter markers while preserving quoted strings and identifiers verbatim. */
const postgresParameters = (query: string): string => {
  let ordinal = 0
  return query.replace(/'(?:''|[^'])*'|"(?:""|[^"])*"|\?\d*/g, (token) => {
    if (!token.startsWith('?')) return token
    const index = token.length === 1 ? ordinal + 1 : Number(token.slice(1))
    ordinal = Math.max(ordinal, index)
    return `$${index}`
  })
}

const integer = (value: string): number => {
  const number = Number(value)
  if (!Number.isSafeInteger(number)) throw new RangeError('Database integer exceeds the wire range')
  return number
}

const TRANSACTION_ATTEMPTS = 10
const SERIALIZABLE = 'BEGIN ISOLATION LEVEL SERIALIZABLE'
/** One consistent view that never fails to serialize, so reads need neither a lane nor retries. */
const SNAPSHOT = 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'
/**
 * Read-only snapshots that may hold a pool client at once. A snapshot holds its client for its
 * whole transaction, and one cold scope read starts a snapshot per tier, so a few scopes loading
 * together would otherwise take every client. Of the pool's ten, the owner session holds one and
 * snapshots at most two, which leaves seven for tile writes and every other query.
 */
const SNAPSHOT_SLOTS = 2

/** Run at most `slots` operations at once; the rest wait in call order. */
const limiter = (slots: number) => {
  let running = 0
  const waiting: (() => void)[] = []
  return async <A>(operation: () => Promise<A>): Promise<A> => {
    if (running < slots) running++
    else await new Promise<void>((resolve) => waiting.push(resolve))
    try {
      return await operation()
    } finally {
      // Hand the slot straight to the next waiter, or give it back.
      const next = waiting.shift()
      if (next) next()
      else running--
    }
  }
}
/**
 * Every table a tile commit reads or writes. Batches that touch any of them take turns.
 *
 * Rows alone do not decide conflicts under SERIALIZABLE: these tables are small, so the planner
 * scans them whole and a read locks the relation, and two overlapping transactions that each
 * read and write one of them abort each other however disjoint their rows are. A reservation and
 * a commit both read and write the reservation and object tables, so letting them overlap turns
 * every warmup burst into a retry storm.
 */
const TILE_LANE_TABLES = new RegExp(
  `\\b(${[
    canvasTiles,
    statusReadModelRevisions,
    templateAlarmTileStatuses,
    templateTileMeasurements,
    templateTileStatuses,
    tileBlobObjects,
    tileBlobReservations,
    tileHistory,
  ]
    .map(getTableName)
    .join('|')})\\b`,
)
/** Each lane is timed under its own command. */
type Lane = Extract<IngestCommand, 'tileLane' | 'coordinatorLane'>
const laneFor = (statements: readonly SqlStatement[]): Lane | undefined =>
  statements.some(
    (statement) => statement instanceof DriverStatement && TILE_LANE_TABLES.test(statement.query),
  )
    ? 'tileLane'
    : undefined
const READ = /^\s*(?:select|with)\b/i
const WRITE = /\b(?:insert|update|delete)\b/i
/** Every statement only reads. The snapshot transaction is READ ONLY, so a misjudged write fails. */
const readOnly = (statements: readonly SqlStatement[]): boolean =>
  statements.every(
    (statement) =>
      statement instanceof DriverStatement &&
      READ.test(statement.query) &&
      !WRITE.test(statement.query),
  )
const RETRY_LOG_LIMIT = 20
/** Serialization failure and deadlock: the transaction rolled back and can run again. */
const RETRYABLE_CODES: readonly unknown[] = ['40001', '40P01']
const retryable = (error: unknown): boolean =>
  causes(error).some((cause) => 'code' in cause && RETRYABLE_CODES.includes(cause.code))
/** The failing statement and the database's reason, for the first few retries in a log. */
const describeAbort = (error: unknown): string =>
  causes(error)
    .map((cause) => {
      const reason =
        'detail' in cause && typeof cause.detail === 'string' ? ` (${cause.detail})` : ''
      return `${cause.message.replace(/\s+/g, ' ').slice(0, 300)}${reason}`
    })
    .join(': ')

/** SQLSTATE class 23 codes for the constraints the stores distinguish. */
const CONSTRAINT_CODES: Readonly<Record<string, ConstraintKind>> = {
  '23505': 'unique',
  '23503': 'foreign-key',
  '23514': 'check',
}

const postgresConstraintViolation = (error: unknown): ConstraintViolation | null => {
  if (!(error instanceof DatabaseError) || error.code === undefined) return null
  const kind = CONSTRAINT_CODES[error.code]
  return kind === undefined
    ? null
    : new ConstraintViolation(kind, error.constraint ?? null, { cause: error })
}

const OWNERSHIP_LOCK = "hashtext('caelestis-runtime'), hashtext(current_schema())"
const SESSION_LOCK = "hashtext('caelestis-runtime-sessions'), hashtext(current_schema())"

/**
 * PostgreSQL/CNPG through a connection pool, fenced by two advisory locks.
 *
 * The owner session holds the ownership lock exclusively for the life of the process.
 * Every pooled session that carries application work also holds a shared session lock. A
 * replacement owner takes the ownership lock once the old owner session is gone, then must
 * obtain the session lock exclusively before it serves, which the database only grants once every
 * session of the old process has closed. Losing the owner session ends this process's pool at
 * once, so no query of a former owner can commit after a replacement starts writing. Reads and
 * single statements run concurrently on the pool, as do batches that only read; transactions that
 * write take turns, see `inLane`.
 */
export class PostgresConnection implements TransactionalSqlConnection, StatementDriver<PoolClient> {
  readonly dialect = 'postgres'
  readonly pool: Pool
  private owner: PoolClient | undefined
  /** The owner session's application name, unique per process, which fenced sessions verify. */
  private ownerName: string | undefined
  private ownerFailure: Error | undefined
  private lostOwnership: ((error: Error) => void) | undefined
  private readonly fenced = new WeakSet<PoolClient>()
  private readonly lanes = new Map<Lane, SerialQueue>()
  private readonly snapshots = limiter(SNAPSHOT_SLOTS)
  private retriesLogged = 0
  private closing = false
  private ended: Promise<void> | undefined

  constructor(config: PoolConfig) {
    this.pool = new Pool({
      max: 10,
      connectionTimeoutMillis: 10_000,
      statement_timeout: 30_000,
      ...config,
      types: {
        getTypeParser(oid, format) {
          if (format !== 'binary' && (oid === 20 || oid === 1700)) return integer
          return types.getTypeParser(oid, format)
        },
      },
    })
    // An idle pooled session can drop without affecting ownership; the pool discards it and the
    // next checkout opens and fences a new one. Without a listener the event would crash the
    // process.
    this.pool.on('error', (error) => {
      if (!this.closing) console.error('PostgreSQL pooled connection error', error)
    })
  }

  /** Hold the ownership lock on a dedicated session for the life of the process. */
  async claimOwnership(onLost: (error: Error) => void): Promise<void> {
    if (this.owner) throw new Error('Ownership already acquired')
    const client = await this.pool.connect()
    const lost = (error: Error) => {
      this.ownerFailure ??= error
      // Release every session lock now, so a replacement owner is not held up by a process that
      // has already lost ownership. In-flight queries fail with their connection.
      // The dead owner client goes back to the pool as broken so draining does not wait on it.
      this.owner?.release(true)
      this.owner = undefined
      this.endPool()
      if (!this.closing) onLost(error)
    }
    client.on('error', lost)
    this.lostOwnership = lost
    try {
      const name = `caelestis-owner-${randomUUID()}`
      await client.query("SELECT set_config('application_name', $1, false)", [name])
      const lock = await client.query<{ acquired: boolean }>(
        `SELECT pg_try_advisory_lock(${OWNERSHIP_LOCK}) AS acquired`,
      )
      if (!lock.rows[0]?.acquired) throw new Error('Another Caelestis server owns this database')
      this.ownerName = name
      // The previous owner's sessions may still be closing; wait for the last of them, bounded
      // by the statement timeout, then let this process's own sessions take shared locks.
      try {
        await client.query(`SELECT pg_advisory_lock(${SESSION_LOCK})`)
      } catch (cause) {
        throw new Error('A previous Caelestis server is still releasing this database', { cause })
      }
      await client.query(`SELECT pg_advisory_unlock(${SESSION_LOCK})`)
      this.owner = client
    } catch (error) {
      client.release(true)
      throw error
    }
  }

  /**
   * A pooled session may carry application work only while it holds the shared session lock and
   * this process's owner session still holds the ownership lock.
   *
   * The database releases the ownership lock the moment the owner backend dies, possibly before
   * this process hears of it. A replacement can then take ownership, drain the old sessions that
   * remain, and serve, while this process still believes it owns the database and opens a fresh
   * session, which the shared lock alone would admit. So a session checks, once it holds its
   * shared lock, that the ownership lock is held by a backend carrying this process's owner
   * name. A session that passes holds its shared lock for its lifetime, so no replacement can
   * drain past it; a session that fails ends this process's pool.
   */
  private async fence(client: PoolClient): Promise<void> {
    if (this.owner === undefined || this.fenced.has(client)) return
    const lock = await client.query<{ held: boolean }>(
      `SELECT pg_try_advisory_lock_shared(${SESSION_LOCK}) AS held`,
    )
    const owned = lock.rows[0]?.held
      ? await client.query<{ owned: boolean }>(
          `SELECT EXISTS (
             SELECT 1 FROM pg_locks AS lock
             INNER JOIN pg_stat_activity AS session ON session.pid = lock.pid
             WHERE lock.locktype = 'advisory' AND lock.granted AND lock.mode = 'ExclusiveLock'
               AND lock.classid = hashtext('caelestis-runtime')::oid
               AND lock.objid = hashtext(current_schema())::oid
               AND session.application_name = $1
           ) AS owned`,
          [this.ownerName],
        )
      : undefined
    if (!owned?.rows[0]?.owned) {
      const error = new Error('Another Caelestis server is taking over this database')
      this.ownerFailure ??= error
      this.lostOwnership?.(error)
      throw error
    }
    this.fenced.add(client)
  }

  private endPool(): Promise<void> {
    this.ended ??= this.pool.end().catch(() => undefined)
    return this.ended
  }

  /** Owned deployments never reconnect behind a lost ownership lock. */
  async withClient<T>(operation: (client: PoolClient) => Promise<T>): Promise<T> {
    const requestedAt = performance.now()
    if (this.closing) throw new Error('Database is closing')
    if (this.ownerFailure) throw this.ownerFailure
    const client = await this.pool.connect()
    ingestTimings.record('sql', 'poolWait', performance.now() - requestedAt)
    let broken = false
    try {
      await this.fence(client)
      if (this.ownerFailure) throw this.ownerFailure
      return await operation(client)
    } catch (error) {
      broken = this.ownerFailure !== undefined
      throw error
    } finally {
      client.release(broken)
    }
  }

  async execute(client: PoolClient, query: string, values: readonly unknown[]): Promise<Executed> {
    const text = postgresParameters(query)
    const startedAt = performance.now()
    try {
      const result = await client.query<unknown[]>({ text, values: [...values], rowMode: 'array' })
      return {
        rows: result.rows,
        columns: result.fields.map((field) => field.name),
        changes: ['INSERT', 'UPDATE', 'DELETE'].includes(result.command)
          ? (result.rowCount ?? 0)
          : 0,
      }
    } catch (cause) {
      throw (
        postgresConstraintViolation(cause) ??
        new Error(`PostgreSQL query failed: ${text}`, { cause })
      )
    } finally {
      ingestTimings.record('sql', 'statement', performance.now() - startedAt)
    }
  }

  async setPreviousChanges(client: PoolClient, changes: number): Promise<void> {
    await client.query(SET_PREVIOUS_CHANGES, [String(changes)])
  }

  prepare(query: string): SqlStatement {
    return new DriverStatement(this, query)
  }

  /**
   * A batch is one transaction. A batch that only reads runs in a read-only snapshot outside every
   * lane: it neither conflicts with writers nor waits for them, so a long read, such as a scope's
   * saved progress, never holds up a tile commit queued behind it. Snapshots wait for one of
   * `SNAPSHOT_SLOTS` before they take a client, so they never starve the pool.
   */
  async batch<T>(statements: SqlStatement[]): Promise<SqlResult<T>[]> {
    if (readOnly(statements))
      return this.snapshots(() =>
        this.transactionAs(SNAPSHOT, (connection) => connection.batch<T>(statements)),
      )
    return this.inLane(laneFor(statements), () =>
      this.retrying(() => this.commitBatch<T>(statements)),
    )
  }

  /** Retry serialization failures with a short jittered backoff; the operation must be re-runnable. */
  private async retrying<T>(run: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await run()
      } catch (error) {
        if (attempt === TRANSACTION_ATTEMPTS || !retryable(error)) throw error
        const backoff = Math.min(200, 5 * 2 ** (attempt - 1)) * (0.5 + Math.random())
        // One record per retry, so the count of this stage is the number of aborted attempts.
        ingestTimings.record('sql', 'retry', backoff)
        if (this.retriesLogged < RETRY_LOG_LIMIT) {
          this.retriesLogged++
          console.warn('PostgreSQL transaction retried', describeAbort(error))
        }
        await new Promise((resolve) => setTimeout(resolve, backoff))
      }
    }
  }

  /**
   * Transactions in the same lane take turns; transactions without a lane overlap freely.
   *
   * Overlapping SERIALIZABLE transactions that read and write the same small tables abort each
   * other, and a commit that exhausts its retries is answered to the client as unavailable.
   * Batches on the tile tables queue in one lane; the coordinator's callback transactions, on
   * their own tables, queue in another. Everything else, such as painters and telemetry, runs
   * concurrently and the rare conflict is retried.
   */
  private inLane<T>(lane: Lane | undefined, run: () => Promise<T>): Promise<T> {
    if (lane === undefined) return run()
    const requestedAt = performance.now()
    const turn = () => {
      const wait = performance.now() - requestedAt
      // Queue delay counts toward the `sql` aggregate and the lane's own `queue` stage.
      ingestTimings.record('sql', 'transaction', wait)
      ingestTimings.record(lane, 'queue', wait)
      return ingestTimings.timed(lane, 'total', run)
    }
    let queue = this.lanes.get(lane)
    if (queue === undefined) {
      queue = serialQueue()
      this.lanes.set(lane, queue)
    }
    return queue(turn)
  }

  /** A batch is its own transaction, in the lane `batch` chose rather than the callbacks' lane. */
  private commitBatch<T>(statements: SqlStatement[]): Promise<SqlResult<T>[]> {
    return this.serializableTransaction((connection) => connection.batch<T>(statements))
  }

  /**
   * Run one serializable callback transaction in the coordinator lane (see `inLane`).
   *
   * Callback transactions come from the coordinator's counter accounting and startup; their rows
   * are shared per template, so they take turns with each other and with nothing else. A
   * serialization failure is still retried, since a migration or maintenance job may run its own
   * transaction alongside.
   */
  async transaction<T>(operation: (connection: SqlConnection) => Promise<T>): Promise<T> {
    return this.inLane('coordinatorLane', () =>
      this.retrying(() => this.serializableTransaction(operation)),
    )
  }

  private serializableTransaction<T>(
    operation: (connection: SqlConnection) => Promise<T>,
  ): Promise<T> {
    return this.transactionAs(SERIALIZABLE, operation)
  }

  private async transactionAs<T>(
    begin: string,
    operation: (connection: SqlConnection) => Promise<T>,
  ): Promise<T> {
    return this.withClient(async (client) => {
      await client.query(begin)
      try {
        const result = await operation({
          dialect: this.dialect,
          prepare: (query) => new DriverStatement(this, query, [], client),
          batch: (statements) => runBatch(this, client, statements),
        })
        await client.query('COMMIT')
        return result
      } catch (error) {
        await client.query('ROLLBACK')
        throw error
      }
    })
  }

  /** Serialize migration jobs and verify immutable SQL before applying pending migrations. */
  async migrate(directory: string): Promise<void> {
    await this.withClient(async (client) => {
      try {
        await client.query('BEGIN')
        await client.query("SELECT pg_advisory_xact_lock(hashtext('caelestis-migrations'))")
        await client.query(
          'CREATE TABLE IF NOT EXISTS caelestis_migrations (name TEXT PRIMARY KEY, sha256 TEXT NOT NULL)',
        )
        for (const migration of readMigrations(directory)) {
          const applied = await client.query<{ sha256: string }>(
            'SELECT sha256 FROM caelestis_migrations WHERE name = $1',
            [migration.name],
          )
          if (applied.rows[0]) {
            assertUnchanged(migration, applied.rows[0].sha256)
            continue
          }
          await client.query(migration.source)
          await client.query('INSERT INTO caelestis_migrations VALUES ($1, $2)', [
            migration.name,
            migration.digest,
          ])
        }
        await client.query('COMMIT')
      } catch (error) {
        await client.query('ROLLBACK')
        throw error
      }
    })
  }

  async close(): Promise<void> {
    this.closing = true
    this.owner?.release(true)
    await this.endPool()
  }
}
