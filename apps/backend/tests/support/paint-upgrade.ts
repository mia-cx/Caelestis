import { join } from 'node:path'
import { MemoryBlobStore } from '../../src/adapters/memory/memory-blob-store.js'
import { readMigrations } from '../../src/adapters/node/migrations.js'
import { SqliteConnection } from '../../src/adapters/node/sqlite-connection.js'
import { relationalSqlStore } from '../../src/adapters/relational-sql-store.js'

/** Let a fixture write the actual old schema before running the production cutover. */
export const beforePaintCutover = (filename = ':memory:') => {
  const connection = new SqliteConnection(filename)
  connection.sqlite.exec(
    'CREATE TABLE caelestis_migrations (name TEXT PRIMARY KEY, sha256 TEXT NOT NULL)',
  )
  for (const migration of readMigrations(join(import.meta.dirname, '../../migrations'))) {
    if (migration.name.startsWith('0043_'))
      return {
        connection,
        sql: relationalSqlStore(connection),
        blobs: new MemoryBlobStore(),
        close: async () => connection.close(),
        upgrade: () => connection.sqlite.exec(migration.source),
      }
    connection.sqlite.exec(migration.source)
    connection.sqlite
      .prepare('INSERT INTO caelestis_migrations VALUES (?, ?)')
      .run(migration.name, migration.digest)
  }
  throw new Error('Missing migration 0043')
}
