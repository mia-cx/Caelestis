import { millis, seconds, sha256Hex } from '@caelestis/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryBlobStore } from '../src/adapters/memory/memory-blob-store.js'
import { coordinatorDatabase } from '../src/adapters/node/coordinator-database.js'
import { SqlCoordinatorStorage } from '../src/adapters/node/coordinator-storage.js'
import { relationalSqlStore } from '../src/adapters/relational-sql-store.js'
import type {
  SqlConnection,
  SqlResult,
  SqlStatement,
  TransactionalSqlConnection,
} from '../src/adapters/sql-connection.js'
import { createApp } from '../src/app.js'
import { ArchiveOperationActiveError, StaleArchiveOperationError } from '../src/archive/errors.js'
import { exportPage, finishExport, startExport } from '../src/archive/export.js'
import { closeProcessWrites, fencedConnection, openProcessWrites } from '../src/archive/fence.js'
import {
  ARCHIVE_CHAIN_SEED,
  ARCHIVE_OBJECT_PREFIXES,
  ARCHIVE_TABLES,
  chainLine,
} from '../src/archive/format.js'
import { releaseServer } from '../src/archive/operation.js'
import { readArchiveOperation } from '../src/archive/operation-row.js'
import type { ArchiveHost } from '../src/archive/port.js'
import { appendRestore, beginRestore, discardRestore } from '../src/archive/restore.js'
import { TemplateBackfill } from '../src/backfill/import.js'
import type { BackfillStorage } from '../src/backfill/port.js'
import { TelemetryCoordinator } from '../src/coordination/telemetry.js'
import { openMemoryDatabase } from '../src/node/memory-stores.js'
import { makeBackendContext } from '../src/runtime/backend-runtime.js'
import { MemoryObjectStorage, runningImport } from './support/archive.js'
import { beforePaintCutover } from './support/paint-upgrade.js'

const closes: Array<() => Promise<void>> = []
afterEach(async () => {
  await Promise.all(closes.splice(0).map((close) => close()))
})
const relational = async () => {
  const opened = openMemoryDatabase()
  closes.push(opened.close)
  return opened
}
const settle = async () => {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve()
}

/** The gate row of a live operation, for coordinator tests that freeze on its behalf. */
const holdRow = (connection: SqlConnection, operationId: string) =>
  connection
    .prepare(
      'INSERT INTO "archive_operation" ("id", "kind", "operation_id", "started_at_ms", "position", "state_json") VALUES (1, \'export\', ?, 0, 0, \'{"phase":"frozen"}\')',
    )
    .bind(operationId)
    .run()

/** Every export page, with the backfill visits each page made. */
const exportAll = async (host: ArchiveHost, visits: { count: number }) => {
  await startExport(host)
  const pages: { lines: readonly string[]; visits: number }[] = []
  let cursor: string | null = null
  do {
    visits.count = 0
    const page = await exportPage(host, cursor)
    pages.push({ lines: page.lines, visits: visits.count })
    cursor = page.next
  } while (cursor !== null)
  return pages
}

const archiveHost = (connection: SqlConnection, visits: { count: number }): ArchiveHost => ({
  connection,
  objects: new MemoryObjectStorage(),
  counters: {
    exportCounterRows: async () => [],
    beginCounterImport: async () => {},
    beginCounterDiscard: async () => {},
    closeCounterOperation: async () => {},
    importCounterRows: async () => {},
    discardCounterRows: async () => {},
    freeze: async () => {},
    thaw: async () => {},
  },
  backfill: () => ({
    exportState: async () => {
      visits.count += 1
      return []
    },
    importState: async () => {},
    discardState: async () => true,
  }),
  serverId: '01890f3e-7b2c-7abc-8def-0000000000aa',
  activated: async () => {},
})

describe('archive snapshot boundary', () => {
  it('waits for writes admitted before the gate and refuses later ones at once', async () => {
    let release: () => void = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    /** Every write waits for `held`, standing in for a slow transaction in another request. */
    class HeldStatement implements SqlStatement {
      bind(): SqlStatement {
        return this
      }
      async run<T>(): Promise<SqlResult<T>> {
        await held
        return { results: [], meta: { changes: 1 } }
      }
      async all<T>(): Promise<SqlResult<T>> {
        return { results: [], meta: { changes: 0 } }
      }
      async first<T>(): Promise<T | null> {
        return null
      }
      async raw<T>(): Promise<T[]> {
        return []
      }
    }
    const connection: TransactionalSqlConnection = {
      dialect: 'sqlite',
      prepare: () => new HeldStatement(),
      batch: async () => [],
      transaction: (operation) => operation(connection),
    }
    const fenced = fencedConnection(connection)
    const admitted = fenced.prepare('INSERT INTO tags (id) VALUES (1)').run()
    let drained = false
    const draining = closeProcessWrites(connection, 'export-1').then(() => {
      drained = true
    })
    await settle()
    expect(drained).toBe(false)
    release()
    await admitted
    await draining
    await expect(fenced.prepare('UPDATE tags SET id = 2').run()).rejects.toBeInstanceOf(
      ArchiveOperationActiveError,
    )
    expect(await fenced.prepare('SELECT 1').first()).toBeNull()
    // A late release of an older operation must not reopen writes this one closed.
    openProcessWrites(connection, 'export-0')
    await expect(fenced.prepare('UPDATE tags SET id = 2').run()).rejects.toBeInstanceOf(
      ArchiveOperationActiveError,
    )
    openProcessWrites(connection, 'export-1')
    expect(await fenced.prepare('UPDATE tags SET id = 2').run()).toMatchObject({
      meta: { changes: 1 },
    })
  })

  it('fails a D1 write inside its own batch once the gate row exists, whatever the cache says', async () => {
    const opened = await relational()
    // D1 has no in-process transactions; every write there carries the guard statement.
    const d1: SqlConnection = {
      dialect: 'sqlite',
      prepare: (query) => opened.connection.prepare(query),
      batch: (statements) => opened.connection.batch(statements),
    }
    const store = relationalSqlStore(d1)
    expect(await store.archiveOperationActive()).toBe(false)
    await opened.connection
      .prepare(
        'INSERT INTO "archive_operation" ("id", "kind", "operation_id", "started_at_ms", "position", "state_json") VALUES (1, \'export\', \'x\', 0, 0, \'{}\')',
      )
      .run()
    await expect(store.writeServerSettings({ name: 'Too late' })).rejects.toMatchObject({
      cause: expect.any(ArchiveOperationActiveError),
    })
    expect((await opened.sql.readServerSettings()).name).toBeNull()
  })

  it('answers an HTTP write that slips past the cached gate with the gate’s own 503', async () => {
    const opened = await relational()
    const d1: SqlConnection = {
      dialect: 'sqlite',
      prepare: (query) => opened.connection.prepare(query),
      batch: (statements) => opened.connection.batch(statements),
    }
    const store = relationalSqlStore(d1)
    const admin = 'race-admin'
    const app = createApp(makeBackendContext(new MemoryBlobStore(), store), {
      server: { id: '00000000-0000-7000-8000-000000000000', name: 'Race', auth: 'access_token' },
      currentSeason: 0,
      bootstrapAdminToken: admin,
    })
    // This isolate read the gate open just before another one began an export.
    expect(await store.archiveOperationActive()).toBe(false)
    await holdRow(opened.connection, 'export-elsewhere')
    const response = await app.request('/v1/admin/server', {
      method: 'PATCH',
      headers: { authorization: `Bearer ${admin}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Too late' }),
    })
    expect(response.status).toBe(503)
    expect(response.headers.get('retry-after')).toBe('60')
    expect((await opened.sql.readServerSettings()).name).toBeNull()
  })

  it('pauses an Eralyon import without changing the state an export reads', async () => {
    const values = new Map<string, unknown>([['job', runningImport('mural')]])
    const alarms: number[] = []
    const storage: BackfillStorage = {
      get: async <T>(key: string) => values.get(key) as T | undefined,
      put: async (key, value) => {
        values.set(key, value)
      },
      list: async <T>() => new Map([...values].map(([key, value]) => [key, value as T])),
      delete: async (keys) => keys.filter((key) => values.delete(key)).length,
      setAlarm: async (at) => {
        alarms.push(at)
      },
      deleteAlarm: async () => {},
    }
    // Only a fresh read sees the gate, as in the second after it closes on another isolate.
    const gateClosing = (connection: SqlConnection) => ({
      ...relationalSqlStore(connection),
      archiveOperationActive: async (options?: { readonly fresh?: boolean }) =>
        options?.fresh === true,
    })
    const importer = new TemplateBackfill(
      storage,
      openMemoryDatabase(gateClosing).sql,
      new MemoryBlobStore(),
      { snapshots: async () => [], tile: async () => null },
      () => 5_000,
    )
    const before = await importer.exportState(null, 100)
    await importer.step()
    await importer.step()
    expect(await importer.exportState(null, 100)).toEqual(before)
    expect(alarms).toEqual([65_000, 65_000])

    await importer.importState(before)
    expect(alarms.at(-1)).toBe(5_100)
  })
})

describe('archive export budgets', () => {
  it('bounds pages by work when most templates never ran an import', async () => {
    const opened = await relational()
    const hash = 'a'.repeat(64)
    await opened.connection.batch(
      Array.from({ length: 1_100 }, (_, index) =>
        opened.connection
          .prepare(
            'INSERT INTO templates (id, season, name, created_with_token, created_at_ms, updated_at_ms) VALUES (?, 0, ?, ?, 1, 1)',
          )
          .bind(`template-${String(index).padStart(5, '0')}`, `Template ${index}`, hash),
      ),
    )
    const visits = { count: 0 }
    const pages = await exportAll(archiveHost(opened.connection, visits), visits)
    expect(pages.reduce((total, page) => total + page.visits, 0)).toBe(1_100)
    expect(Math.max(...pages.map((page) => page.visits))).toBeLessThanOrEqual(200)
  })

  it('measures rows before reading them, so large rows never overfill a page', async () => {
    const opened = await relational()
    const accounting = JSON.stringify({ note: 'x'.repeat(1_000_000) })
    await opened.connection.batch(
      Array.from({ length: 12 }, (_, index) =>
        opened.connection
          .prepare(
            'INSERT INTO applied_events (event_id, wplace_user_id, seen_at_ms, accounting_json) VALUES (?, 1, 1, ?)',
          )
          .bind(`event-${index}`, accounting),
      ),
    )
    const visits = { count: 0 }
    const pages = await exportAll(archiveHost(opened.connection, visits), visits)
    const pageBytes = pages.map((page) =>
      page.lines.reduce((total, line) => total + line.length, 0),
    )
    expect(Math.max(...pageBytes)).toBeLessThanOrEqual(8 * 1024 * 1024)
    const events = pages
      .flatMap((page) => page.lines)
      .filter((line) => line.startsWith('{"kind":"row","table":"applied_events"'))
    expect(events).toHaveLength(12)
    expect(new Set(events.map((line) => JSON.parse(line).values.event_id)).size).toBe(12)
  })
})

describe('archive operation lifecycle', () => {
  it('lets a stalled release of a pre-upgrade restore delete nothing issued after it finished', async () => {
    const opened = await relational()
    const host = archiveHost(opened.connection, { count: 0 })
    const token = async (secret: string) => {
      const tokenHash = await sha256Hex(new TextEncoder().encode(secret))
      return {
        tokenHash,
        label: secret,
        scope: 'admin' as const,
        createdWithToken: tokenHash,
        createdAt: millis(0),
      }
    }
    const own = await token('DESTINATION-OWN')
    await opened.sql.insertAccessToken(own)
    await opened.connection
      .prepare(
        'INSERT INTO "archive_operation" ("id", "kind", "operation_id", "started_at_ms", "position", "state_json") VALUES (1, \'import\', \'legacy\', 0, 2, ?)',
      )
      .bind(JSON.stringify({ phase: 'releasing', ended: true, preservedTokens: [own.tokenHash] }))
      .run()
    const stale = await readArchiveOperation(opened.connection)
    if (stale === null) throw new Error('the legacy operation was not stored')

    expect(await releaseServer(host, stale)).toBe(true)
    const issued = await token('ISSUED-AFTER-RESTORE')
    await opened.sql.insertAccessToken(issued)
    // The first caller resumes with the operation it read before another caller finished.
    await releaseServer(host, stale)
    expect(await opened.sql.readAccessToken(issued.tokenHash)).not.toBeNull()
    expect(await opened.sql.readAccessToken(own.tokenHash)).not.toBeNull()
  })

  const coordinatorHost = async () => {
    const opened = await relational()
    const coordinator = new TelemetryCoordinator(
      coordinatorDatabase(opened.connection),
      opened.connection,
    )
    await coordinator.initialize()
    const visits = { count: 0 }
    let thawFailures = 0
    /** When set, the next freeze completes but its reply waits for this promise. */
    let delayNextFreeze: { readonly reply: Promise<void>; readonly frozen: () => void } | null =
      null
    const host: ArchiveHost = {
      ...archiveHost(opened.connection, visits),
      counters: {
        exportCounterRows: (...args) => coordinator.exportCounterRows(...args),
        beginCounterImport: async (id) => coordinator.beginCounterImport?.(id),
        beginCounterDiscard: async (id) => coordinator.beginCounterDiscard?.(id),
        closeCounterOperation: async (id) => coordinator.closeCounterOperation?.(id),
        importCounterRows: (...args) => coordinator.importCounterRows(...args),
        discardCounterRows: (id) => coordinator.discardCounterRows(id),
        freeze: async (id) => {
          await coordinator.freeze(id)
          const delay = delayNextFreeze
          delayNextFreeze = null
          if (delay === null) return
          delay.frozen()
          await delay.reply
        },
        thaw: async (id) => {
          if (thawFailures > 0) {
            thawFailures -= 1
            throw new Error('thaw RPC failed')
          }
          await coordinator.thaw(id)
        },
      },
    }
    const delayFreeze = () => {
      let frozen: () => void = () => {}
      const reached = new Promise<void>((resolve) => {
        frozen = resolve
      })
      let reply: () => void = () => {}
      delayNextFreeze = {
        reply: new Promise<void>((resolve) => {
          reply = resolve
        }),
        frozen,
      }
      return { reached, reply }
    }
    return {
      host,
      coordinator,
      opened,
      failNextThaw: () => (thawFailures = 1),
      delayFreeze,
    }
  }

  it('undoes a delayed freeze whose export was already finished', async () => {
    const { host, opened, delayFreeze } = await coordinatorHost()
    const delayed = delayFreeze()
    const start = startExport(host)
    await delayed.reached
    // The stalled start's lease expired, so the finish can take over and finish first.
    await opened.connection
      .prepare('UPDATE "archive_lease" SET "expires_at_ms" = 0 WHERE "id" = 1')
      .run()
    expect(await finishExport(host)).toBe(true)
    delayed.reply()
    await expect(start).rejects.toThrow('Another request changed')
    expect(await readArchiveOperation(opened.connection)).toBeNull()
    expect(await opened.sql.archiveOperationActive({ fresh: true })).toBe(false)
    await opened.sql.writeServerSettings({ name: 'Open again' })
    expect(await finishExport(host)).toBe(false)
  })

  it('opens the server when a release dies between deleting the row and thawing', async () => {
    const { host, opened, failNextThaw } = await coordinatorHost()
    await startExport(host)
    failNextThaw()
    await expect(finishExport(host)).rejects.toThrow('thaw RPC failed')
    // Deleting the operation row reopens the in-process gate, even if thaw fails.
    expect(await readArchiveOperation(opened.connection)).toBeNull()
    await opened.sql.writeServerSettings({ name: 'Open again' })
  })

  it('lets the next start finish a release a crash left behind', async () => {
    const { host, opened, failNextThaw } = await coordinatorHost()
    await startExport(host)
    failNextThaw()
    await expect(finishExport(host)).rejects.toThrow('thaw RPC failed')
    const next = await startExport(host)
    expect(await readArchiveOperation(opened.connection)).toMatchObject({ operationId: next.id })
  })

  it('refuses counter rows for an operation whose freeze is gone, under a newer freeze', async () => {
    const { coordinator } = await coordinatorHost()
    await coordinator.freeze('new-op')
    const retained = {
      template_id: 'mural',
      bucket_start_s: 0,
      placed: 1,
      correct: 1,
      repairs: 0,
    }
    await expect(
      coordinator.importCounterRows('old-op', 'retained_counters', [retained]),
    ).rejects.toBeInstanceOf(StaleArchiveOperationError)
    expect(await coordinator.exportCounterRows('retained_counters', null, 10)).toEqual([])
  })

  it('finishes a freeze a crash interrupted before pages are read', async () => {
    const opened = await relational()
    const frozen: string[] = []
    const visits = { count: 0 }
    const base = archiveHost(opened.connection, visits)
    const host: ArchiveHost = {
      ...base,
      counters: { ...base.counters, freeze: async (id) => void frozen.push(id) },
    }
    // The row a process leaves when it dies between closing the gate and freezing counters.
    await opened.connection
      .prepare(
        'INSERT INTO "archive_operation" ("id", "kind", "operation_id", "started_at_ms", "position", "state_json") VALUES (1, \'export\', \'crashed\', 0, 0, ?)',
      )
      .bind(JSON.stringify({ phase: 'freezing' }))
      .run()
    await exportPage(host, null)
    expect(frozen).toEqual(['crashed'])
  })
})

describe('archive request fencing', () => {
  const relationalStore = async () => {
    const opened = await relational()
    const coordinator = new TelemetryCoordinator(
      coordinatorDatabase(opened.connection),
      opened.connection,
    )
    await coordinator.initialize()
    return { opened, coordinator }
  }

  /** Lets one wrapped host call stall until the test releases it; later calls pass through. */
  const pauseOnce = <A extends unknown[], R>(fn: (...args: A) => Promise<R>) => {
    let signal!: () => void
    const reachedAt = new Promise<void>((resolve) => (signal = resolve))
    let resume!: () => void
    const held = new Promise<void>((resolve) => (resume = resolve))
    let armed = true
    return {
      reachedAt,
      resume,
      wrap: async (...args: A): Promise<R> => {
        if (armed) {
          armed = false
          signal()
          await held
        }
        return fn(...args)
      },
    }
  }

  const expireLease = async (connection: SqlConnection) => {
    await connection.prepare('UPDATE "archive_lease" SET "expires_at_ms" = 0 WHERE "id" = 1').run()
  }

  /** A restore in `ready`, frozen under `operationId`, accepting records for `tables`. */
  const readyRestore = async (
    coordinator: TelemetryCoordinator,
    connection: SqlConnection,
    operationId: string,
    tables: Readonly<Record<string, readonly string[]>> = {},
  ) => {
    await coordinator.freeze(operationId)
    await coordinator.beginCounterImport?.(operationId)
    await connection
      .prepare(
        'INSERT INTO "archive_operation" ("id", "kind", "operation_id", "started_at_ms", "position", "state_json") VALUES (1, \'import\', ?, 0, 1, ?)',
      )
      .bind(
        operationId,
        JSON.stringify({
          archiveId: 'archive-1',
          sourceServerId: 'source-1',
          tables,
          chain: ARCHIVE_CHAIN_SEED,
          counts: {},
          ended: false,
          phase: 'ready',
          preservedTokens: [],
        }),
      )
      .run()
  }

  const DISCARD_STEP_COUNT =
    2 +
    ARCHIVE_TABLES.filter((table) => table.deferred.length > 0).length +
    ARCHIVE_TABLES.filter((table) => !table.seeded).length +
    ARCHIVE_OBJECT_PREFIXES.length

  const discardStep = async (connection: SqlConnection) => {
    const operation = await readArchiveOperation(connection)
    if (operation === null) return null
    return (JSON.parse(operation.stateJson) as { discard?: { step: number } }).discard?.step ?? 0
  }

  /** Real per-template coordinator storage, wired as the host's backfill archive. */
  const backfillStores = async (connection: TransactionalSqlConnection) => {
    const database = coordinatorDatabase(connection)
    await SqlCoordinatorStorage.initialize(database)
    const stores = new Map<string, SqlCoordinatorStorage>()
    const storage = (id: string) => {
      let store = stores.get(id)
      if (store === undefined) {
        store = new SqlCoordinatorStorage(database, `backfill:${id}`)
        stores.set(id, store)
      }
      return store
    }
    const backfill = (id: string) => ({
      exportState: async (_after: string | null, limit: number) => [
        ...(await storage(id).list({ prefix: '', limit })).entries(),
      ],
      importState: async (page: readonly (readonly [string, unknown])[]) => {
        for (const [key, value] of page) await storage(id).put(key, value)
      },
      discardState: async (limit: number) => {
        const keys = [...(await storage(id).list({ prefix: '', limit })).keys()]
        if (keys.length > 0) await storage(id).delete(keys)
        return (await storage(id).list({ prefix: '', limit: 1 })).size === 0
      },
    })
    return { backfill, storage }
  }

  /** A discard that already ran every deletion step and sits in its final pass. */
  const finishingDiscard = async (
    connection: SqlConnection,
    operationId: string,
    templates: readonly string[],
  ) => {
    await connection
      .prepare(
        'INSERT INTO "archive_operation" ("id", "kind", "operation_id", "started_at_ms", "position", "state_json") VALUES (1, \'import\', ?, 0, 1, ?)',
      )
      .bind(
        operationId,
        JSON.stringify({
          archiveId: 'archive-1',
          sourceServerId: 'source-1',
          tables: {},
          chain: ARCHIVE_CHAIN_SEED,
          counts: {},
          ended: true,
          phase: 'discarding',
          preservedTokens: [],
          discard: { step: DISCARD_STEP_COUNT, after: null, templates },
        }),
      )
      .run()
  }

  const hostFor = (opened: { connection: SqlConnection }, coordinator: TelemetryCoordinator) => {
    const visits = { count: 0 }
    const base = archiveHost(opened.connection, visits)
    const host: ArchiveHost = {
      ...base,
      counters: {
        exportCounterRows: (...args) => coordinator.exportCounterRows(...args),
        beginCounterImport: async (id) => coordinator.beginCounterImport?.(id),
        beginCounterDiscard: async (id) => coordinator.beginCounterDiscard?.(id),
        closeCounterOperation: async (id) => coordinator.closeCounterOperation?.(id),
        importCounterRows: (...args) => coordinator.importCounterRows(...args),
        discardCounterRows: (id) => coordinator.discardCounterRows(id),
        freeze: (id) => coordinator.freeze(id),
        thaw: (id) => coordinator.thaw(id),
      },
    }
    return host
  }

  it('keeps the original pace through an upgrade mid-restore and discard within the D1 Free budget', async () => {
    const { connection, upgrade, close } = beforePaintCutover()
    closes.push(close)
    const coordinator = new TelemetryCoordinator(coordinatorDatabase(connection), connection)
    await coordinator.initialize()
    // Use D1's batch-only connection interface and count statements inside each batch.
    const host = hostFor(
      {
        connection: {
          dialect: connection.dialect,
          prepare: (query) => connection.prepare(query),
          batch: (statements) => connection.batch(statements),
        },
      },
      coordinator,
    )
    const bucket = {
      template_id: 'mural',
      resolution: 60,
      bucket_start_s: 0,
      placed: 7,
      correct: 5,
      repairs: 1,
    }
    await readyRestore(coordinator, connection, 'restore-1', {
      telemetry_buckets: Object.keys(bucket),
      painter_telemetry_buckets: [...Object.keys(bucket), 'wplace_user_id'],
    })
    const first = Array.from({ length: 500 }, (_, index) => ({
      ...bucket,
      bucket_start_s: index * 60,
    })).map((values) => JSON.stringify({ kind: 'row', table: 'telemetry_buckets', values }))
    const oversized = JSON.stringify({
      kind: 'row',
      table: 'telemetry_buckets',
      values: { ...bucket, template_id: 'é'.repeat(1_000_001) },
    })
    await expect(appendRestore(host, 1, [oversized])).rejects.toThrow("D1's 2 MB limit")
    // An installed CLI can send 500 mixed rows on Workers Paid. Alternating table shapes
    // prevents packing so the database has to accept more than the Free plan allows.
    const mixed = Array.from({ length: 500 }, (_, index) =>
      JSON.stringify({
        kind: 'row',
        table: index % 2 === 0 ? 'telemetry_buckets' : 'painter_telemetry_buckets',
        values: {
          ...bucket,
          bucket_start_s: (index + 500) * 60,
          ...(index % 2 === 0 ? {} : { wplace_user_id: 7 }),
        },
      }),
    )
    expect(await appendRestore(host, 1, mixed)).toEqual({ position: 501, ended: false })
    const queries = vi.spyOn(connection, 'execute')
    await appendRestore(host, 501, first)
    expect(queries.mock.calls.length).toBeLessThanOrEqual(49)
    expect(queries.mock.calls.every(([, , args]) => args.length <= 100)).toBe(true)
    // Startup ran 0043 before the painter rows arrived. Pace stays at seven for both minutes.
    upgrade()
    const last = Array.from({ length: 499 }, (_, index) =>
      JSON.stringify({
        kind: 'row',
        table: 'painter_telemetry_buckets',
        values: {
          ...bucket,
          bucket_start_s: index === 498 ? 4_102_358_400 : 60,
          wplace_user_id: index,
        },
      }),
    )
    let chain = ARCHIVE_CHAIN_SEED
    for (const line of [...mixed, ...first, ...last]) chain = await chainLine(chain, line)
    const end = JSON.stringify({
      kind: 'end',
      chain,
      counts: {
        'row:telemetry_buckets': 750,
        'row:painter_telemetry_buckets': 749,
      },
    })
    queries.mockClear()
    expect(await appendRestore(host, 1001, [...last, end])).toEqual({ position: 1501, ended: true })
    expect(queries.mock.calls.every(([, , args]) => args.length <= 100)).toBe(true)
    // Leave one statement for authentication with a stored admin token.
    expect(queries.mock.calls.length).toBeLessThanOrEqual(49)
    const sql = relationalSqlStore(connection)
    expect(
      await sql.readPainterTotals(
        {
          templateIds: ['mural'],
          fromSeconds: seconds(4_102_358_400),
          toSeconds: seconds(4_102_358_460),
          windows: new Map(),
        },
        1,
      ),
    ).toEqual([])
    expect(
      await sql.readBuckets({
        templateIds: ['mural'],
        resolution: 60,
        exact: true,
        fromSeconds: seconds(0),
        toSeconds: seconds(120),
      }),
    ).toMatchObject([{ placed: 7 }, { placed: 7 }])
    for (let step = 0; step < 100; step++) {
      queries.mockClear()
      const done = await discardRestore(host)
      expect(queries.mock.calls.length).toBeLessThanOrEqual(49)
      if (done) {
        expect(await connection.prepare('SELECT since_s FROM paint_cutover').first()).toEqual({
          since_s: 0,
        })
        return
      }
    }
    throw new Error('Discard never reopened the server')
  })

  it('refuses a second archive request while one holds the lease', async () => {
    const { opened, coordinator } = await relationalStore()
    const host = hostFor(opened, coordinator)
    await readyRestore(coordinator, opened.connection, 'restore-1')
    const bytes = new Uint8Array([1, 2, 3])
    const objects = host.objects as MemoryObjectStorage
    const paused = pauseOnce(objects.put.bind(objects))
    objects.put = paused.wrap as typeof objects.put
    const append = appendRestore(host, 1, [
      JSON.stringify({
        kind: 'object',
        key: 'branding/late',
        sha256: await sha256Hex(bytes),
        data: Buffer.from(bytes).toString('base64'),
        metadata: {},
      }),
    ])
    await paused.reachedAt
    await expect(discardRestore(host)).rejects.toThrow('archive request is running')
    paused.resume()
    expect(await append).toMatchObject({ position: 2 })
  })

  it('takes over an expired lease, then fences the stale holder out of its batch', async () => {
    const { opened, coordinator } = await relationalStore()
    const host = hostFor(opened, coordinator)
    await readyRestore(coordinator, opened.connection, 'restore-1', {
      tags: ['id', 'name', 'name_key'],
    })
    const paused = pauseOnce((statements: SqlStatement[]) => opened.connection.batch(statements))
    const staleHost: ArchiveHost = {
      ...host,
      connection: {
        dialect: 'sqlite',
        prepare: (query) => opened.connection.prepare(query),
        batch: <T = unknown>(statements: SqlStatement[]) =>
          paused.wrap(statements) as Promise<SqlResult<T>[]>,
      },
    }
    const append = appendRestore(staleHost, 1, [
      JSON.stringify({
        kind: 'row',
        table: 'tags',
        values: { id: 't1', name: 'Tag', name_key: 'tag' },
      }),
    ])
    await paused.reachedAt
    await expireLease(opened.connection)
    for (;;) if (await discardRestore(host)) break
    paused.resume()
    await expect(append).rejects.toThrow('Another request changed')
    expect(await opened.connection.prepare('SELECT 1 FROM "tags"').first()).toBeNull()
    expect(await readArchiveOperation(opened.connection)).toBeNull()
  })

  it('refuses a stale append’s counter rows that land inside the discard’s final pass', async () => {
    const { opened, coordinator } = await relationalStore()
    const host = hostFor(opened, coordinator)
    await readyRestore(coordinator, opened.connection, 'restore-1')
    const paused = pauseOnce(coordinator.importCounterRows.bind(coordinator))
    host.counters.importCounterRows = paused.wrap as typeof host.counters.importCounterRows
    const append = appendRestore(host, 1, [
      JSON.stringify({
        kind: 'counter',
        table: 'pending_counters',
        values: { template_id: 'mural', bucket_start_s: 0, placed: 1, correct: 0, repairs: 0 },
      }),
    ])
    await paused.reachedAt
    await expireLease(opened.connection)
    while (((await discardStep(opened.connection)) ?? DISCARD_STEP_COUNT) < DISCARD_STEP_COUNT)
      await discardRestore(host)
    // The next discard call runs the final pass: stall it after the counter checks.
    const scanning = pauseOnce(host.objects.list.bind(host.objects))
    ;(host.objects as MemoryObjectStorage).list = scanning.wrap as never
    const finishing = discardRestore(host)
    await scanning.reachedAt
    paused.resume()
    await expect(append).rejects.toThrow()
    scanning.resume()
    expect(await finishing).toBe(true)
    expect(await readArchiveOperation(opened.connection)).toBeNull()
    expect(await coordinator.exportCounterRows('pending_counters', null, 10)).toEqual([])
    // End to end: the emptied server accepts a new restore.
    const begun = await beginRestore(
      host,
      JSON.stringify({
        kind: 'header',
        format: 'caelestis-server-archive',
        version: 1,
        id: 'archive-2',
        createdAt: 1,
        source: { serverId: 'source-1' },
        tables: {},
        counters: {},
        objects: [],
      }),
    )
    expect(begun.position).toBe(1)
  })

  it('keeps a later import when a stale discard resumes after another released', async () => {
    const { opened, coordinator } = await relationalStore()
    const host = hostFor(opened, coordinator)
    await readyRestore(coordinator, opened.connection, 'restore-1')
    const paused = pauseOnce(coordinator.discardCounterRows.bind(coordinator))
    host.counters.discardCounterRows = paused.wrap as typeof host.counters.discardCounterRows
    const discardA = (async () => {
      for (;;) if (await discardRestore(host)) return
    })()
    await paused.reachedAt
    await expireLease(opened.connection)
    for (;;) if (await discardRestore(host)) break
    await coordinator.freeze('restore-2')
    await coordinator.beginCounterImport('restore-2')
    await coordinator.importCounterRows('restore-2', 'pending_counters', [
      { template_id: 'mural', bucket_start_s: 0, placed: 1, correct: 0, repairs: 0 },
    ])
    paused.resume()
    await expect(discardA).rejects.toThrow()
    expect(await coordinator.exportCounterRows('pending_counters', null, 10)).toHaveLength(1)
  })

  it('cleans a late backfill write the final pass finds by recorded template ids', async () => {
    const { opened, coordinator } = await relationalStore()
    const host = hostFor(opened, coordinator)
    const templateColumns = [
      'id',
      'season',
      'name',
      'created_with_token',
      'created_at_ms',
      'updated_at_ms',
    ]
    await readyRestore(coordinator, opened.connection, 'restore-1', {
      templates: templateColumns,
    })
    await appendRestore(host, 1, [
      JSON.stringify({
        kind: 'row',
        table: 'templates',
        values: {
          id: 'mural',
          season: 0,
          name: 'Mural',
          created_with_token: 'a'.repeat(64),
          created_at_ms: 1,
          updated_at_ms: 1,
        },
      }),
    ])
    const storage = new SqlCoordinatorStorage(
      coordinatorDatabase(opened.connection),
      'backfill:mural',
    )
    await SqlCoordinatorStorage.initialize(coordinatorDatabase(opened.connection))
    const paused = pauseOnce(async (page: readonly (readonly [string, unknown])[]) => {
      for (const [key, value] of page) await storage.put(key, value)
    })
    const staleHost: ArchiveHost = {
      ...host,
      backfill: () => ({
        exportState: async (_after: string | null, limit: number) => [
          ...(await storage.list({ prefix: '', limit })).entries(),
        ],
        importState: paused.wrap,
        discardState: async (limit: number) => {
          const keys = [...(await storage.list({ prefix: '', limit })).keys()]
          if (keys.length > 0) await storage.delete(keys)
          return (await storage.list({ prefix: '', limit: 1 })).size === 0
        },
      }),
    }
    const append = appendRestore(staleHost, 2, [
      JSON.stringify({
        kind: 'backfill',
        templateId: 'mural',
        key: 'basis:v1',
        value: { seed: 1 },
      }),
    ])
    await paused.reachedAt
    await expireLease(opened.connection)
    // The discard claims, records 'mural', and passes its backfill step while the append
    // still waits: the late write lands behind the step that would have cleaned it.
    while (((await discardStep(opened.connection)) ?? DISCARD_STEP_COUNT) < 1)
      await discardRestore(staleHost)
    paused.resume()
    await expect(append).rejects.toThrow()
    for (;;) if (await discardRestore(staleHost)) break
    expect([...(await storage.list({ prefix: '', limit: 10 })).keys()]).toEqual([])
    expect(await readArchiveOperation(opened.connection)).toBeNull()
  })

  it('checkpoints the final backfill scan across calls', async () => {
    const { opened, coordinator } = await relationalStore()
    const { backfill } = await backfillStores(opened.connection)
    const host: ArchiveHost = { ...hostFor(opened, coordinator), backfill }
    await finishingDiscard(opened.connection, 'restore-1', ['t1', 't2', 't3', 't4', 't5'])
    // Without a checkpoint every call would rescan the first two ids and never finish.
    expect(await discardRestore(host, 2)).toBe(false)
    expect(await discardRestore(host, 2)).toBe(false)
    // The fifth id fits the third call's budget, so this call releases the server.
    expect(await discardRestore(host, 2)).toBe(true)
    expect(await readArchiveOperation(opened.connection)).toBeNull()
  })

  it('restarts cleanup when a later verification chunk finds residue', async () => {
    const { opened, coordinator } = await relationalStore()
    const { backfill } = await backfillStores(opened.connection)
    const host: ArchiveHost = { ...hostFor(opened, coordinator), backfill }
    await finishingDiscard(opened.connection, 'restore-1', ['t1', 't2', 't3', 't4'])
    await backfill('t3').importState([['late', { seed: 1 }]])
    expect(await discardRestore(host, 2)).toBe(false)
    // 't3' sits in the second chunk; finding it restarts cleanup instead of releasing.
    expect(await discardRestore(host, 2)).toBe(false)
    for (;;) if (await discardRestore(host)) break
    expect(await backfill('t3').exportState(null, 10)).toEqual([])
    expect(await readArchiveOperation(opened.connection)).toBeNull()
  })
})
