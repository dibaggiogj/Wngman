/**
 * Shared additive Durable Object SQLite schema migration runner (`_schema_migrations`).
 *
 * Airworthiness invariants:
 * - Runs inside each DO constructor's `ctx.blockConcurrencyWhile(...)` barrier.
 * - Uses `storage.transactionSync(...)` (Cloudflare DO SQLite restricts raw `BEGIN`/`COMMIT`).
 * - Avoids `PRAGMA user_version` (restricted in Cloudflare DO SQLite).
 * - Defers `PRAGMA foreign_keys = ON` until `Q0.95-3` Commit `3A` reorders parent-before-child inserts.
 */

export interface DoSchemaMigration {
  readonly version: number;
  readonly name: string;
  readonly up: (sql: SqlStorage) => void;
}

export interface AppliedMigrationRow extends Record<string, SqlStorageValue> {
  version: number;
  name: string;
  applied_at: number;
}

export type SqlExecutor = Pick<SqlStorage, "exec">;

export type MigratableDoStorage = Pick<DurableObjectStorage, "sql" | "transactionSync">;

export function ensureMigrationsTable(sql: SqlExecutor): void {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS _schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at INTEGER NOT NULL
    );
  `);
}

export function listAppliedMigrations(sql: SqlExecutor): AppliedMigrationRow[] {
  ensureMigrationsTable(sql);
  return sql
    .exec<AppliedMigrationRow>(
      "SELECT version, name, applied_at FROM _schema_migrations ORDER BY version ASC"
    )
    .toArray();
}

export function runDoSchemaMigrations(
  storage: MigratableDoStorage,
  migrations: readonly DoSchemaMigration[],
  nowMs = Date.now()
): number {
  let prevVersion = 0;
  for (const m of migrations) {
    if (!Number.isInteger(m.version) || m.version <= prevVersion) {
      throw new Error(
        `Invalid DO migration order: version ${m.version} (${m.name}) must be a positive integer > ${prevVersion}.`
      );
    }
    prevVersion = m.version;
  }

  ensureMigrationsTable(storage.sql);
  const appliedVersions = new Set(
    storage.sql
      .exec<{ version: number }>("SELECT version FROM _schema_migrations ORDER BY version ASC")
      .toArray()
      .map((row) => Number(row.version))
  );

  let newlyApplied = 0;
  for (const migration of migrations) {
    if (appliedVersions.has(migration.version)) {
      continue;
    }
    storage.transactionSync(() => {
      migration.up(storage.sql);
      storage.sql.exec(
        "INSERT INTO _schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
        migration.version,
        migration.name,
        nowMs
      );
    });
    appliedVersions.add(migration.version);
    newlyApplied += 1;
  }

  return newlyApplied;
}
