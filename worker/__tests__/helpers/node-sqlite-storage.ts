import { DatabaseSync, type SQLInputValue, type SQLOutputValue } from "node:sqlite";
import { afterEach } from "vitest";

const openStorages = new Set<NodeSqliteStorage>();
const preCloseHooks = new Set<() => Promise<void>>();

export function registerPreCloseSqliteHook(hook: () => Promise<void>): void {
  preCloseHooks.add(hook);
}

export function closeAllOpenNodeSqliteStorages(): number {
  let closedCount = 0;
  for (const instance of Array.from(openStorages)) {
    instance.close();
    closedCount += 1;
  }
  return closedCount;
}

export function getOpenNodeSqliteStorageCount(): number {
  return openStorages.size;
}

try {
  afterEach(async () => {
    for (const hook of preCloseHooks) {
      await hook();
    }
    closeAllOpenNodeSqliteStorages();
  });
} catch {
  // Safe when imported outside an active Vitest runner context.
}

function stripSqlComments(sql: string): string {
  let out = "";
  let i = 0;
  let quote = "";
  while (i < sql.length) {
    const ch = sql[i]!;
    const next = sql[i + 1];
    if (quote) {
      out += ch;
      if (ch === quote) {
        if (next === quote) {
          out += next;
          i += 2;
          continue;
        }
        quote = "";
      }
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "-" && next === "-") {
      i += 2;
      while (i < sql.length && sql[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < sql.length && !(sql[i] === "*" && sql[i + 1] === "/")) i += 1;
      i += 2;
      out += " ";
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function hasMultipleSqlStatements(stripped: string): boolean {
  let quote = "";
  let sawSemicolon = false;
  for (let i = 0; i < stripped.length; i++) {
    const ch = stripped[i]!;
    const next = stripped[i + 1];
    if (quote) {
      if (ch === quote) {
        if (next === quote) {
          i += 1;
          continue;
        }
        quote = "";
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === ";") {
      sawSemicolon = true;
      continue;
    }
    if (sawSemicolon && !/\s/.test(ch)) {
      return true;
    }
  }
  return false;
}

function isDdlOrTransactionSql(stripped: string): boolean {
  return /^\s*(?:CREATE|ALTER|DROP|SAVEPOINT|RELEASE|ROLLBACK|VACUUM|REINDEX)\b/i.test(stripped);
}

function isDmlWriteSql(stripped: string): boolean {
  return /^\s*(?:INSERT|UPDATE|DELETE|REPLACE)\b/i.test(stripped);
}

function normalizeBinding(val: unknown): SQLInputValue {
  if (ArrayBuffer.isView(val)) {
    return new Uint8Array(val.buffer, val.byteOffset, val.byteLength);
  }
  if (
    val instanceof ArrayBuffer ||
    Object.prototype.toString.call(val) === "[object ArrayBuffer]"
  ) {
    return new Uint8Array(val as ArrayBuffer);
  }
  return val as SQLInputValue;
}

function normalizeOutputValue(val: SQLOutputValue): SqlStorageValue {
  if (val === null || typeof val === "string" || typeof val === "number") {
    return val;
  }
  if (typeof val === "bigint") {
    return Number(val);
  }
  if (ArrayBuffer.isView(val)) {
    const view = new Uint8Array(val.buffer, val.byteOffset, val.byteLength);
    const copy = new Uint8Array(view.byteLength);
    copy.set(view);
    return copy.buffer;
  }
  return val as unknown as SqlStorageValue;
}

function normalizeRow<T extends Record<string, SqlStorageValue>>(
  rawRow: Record<string, SQLOutputValue>
): T {
  const plain: Record<string, SqlStorageValue> = {};
  for (const [key, val] of Object.entries({ ...rawRow })) {
    plain[key] = normalizeOutputValue(val);
  }
  return plain as T;
}

export class NodeSqliteCursor<T extends Record<string, SqlStorageValue>> {
  public readonly columnNames: string[];
  public readonly rowsRead: number;
  public readonly rowsWritten: number;
  private readonly rows: readonly T[];
  private cursorIndex = 0;

  public constructor(
    rows: readonly T[],
    columnNames: readonly string[],
    rowsRead: number,
    rowsWritten: number
  ) {
    this.rows = rows;
    this.columnNames = [...columnNames];
    this.rowsRead = rowsRead;
    this.rowsWritten = rowsWritten;
  }

  public next(): IteratorResult<T, undefined> {
    if (this.cursorIndex < this.rows.length) {
      const value = this.rows[this.cursorIndex]!;
      this.cursorIndex += 1;
      return { done: false, value };
    }
    return { done: true, value: undefined };
  }

  public toArray(): T[] {
    return [...this.rows];
  }

  public one(): T {
    if (this.rows.length !== 1) {
      throw new Error(`Expected exactly 1 row from SQL query, got ${this.rows.length}.`);
    }
    return this.rows[0]!;
  }

  public close(): void {
    this.cursorIndex = this.rows.length;
  }

  public [Symbol.dispose](): void {
    this.close();
  }

  public *raw<U extends SqlStorageValue[]>(): IterableIterator<U> {
    for (const row of this.rows) {
      yield this.columnNames.map((col) => row[col] ?? null) as U;
    }
  }

  public [Symbol.iterator](): IterableIterator<T> {
    let idx = 0;
    const rows = this.rows;
    return {
      next(): IteratorResult<T, undefined> {
        if (idx < rows.length) {
          return { done: false, value: rows[idx++]! };
        }
        return { done: true, value: undefined };
      },
      [Symbol.iterator]() {
        return this;
      }
    };
  }
}

export class NodeSqliteStorage implements Disposable {
  public writeCount = 0;
  private readonly db: DatabaseSync;
  private closed = false;
  private savepointSeq = 0;

  public constructor() {
    this.db = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
    openStorages.add(this);
  }

  public get isOpen(): boolean {
    return !this.closed && this.db.isOpen;
  }

  public asSqlStorage(): SqlStorage {
    return this as unknown as SqlStorage;
  }

  public get databaseSize(): number {
    if (this.closed) return 0;
    const pageCount = Number(this.db.prepare("PRAGMA page_count").get()?.page_count ?? 0) || 0;
    const pageSize = Number(this.db.prepare("PRAGMA page_size").get()?.page_size ?? 0) || 0;
    return pageCount * pageSize;
  }

  public exec<T extends Record<string, SqlStorageValue>>(
    queryRaw: string,
    ...bindings: unknown[]
  ): SqlStorageCursor<T> {
    const stripped = stripSqlComments(queryRaw).trim();
    if (!stripped) {
      return new NodeSqliteCursor<T>([], [], 0, 0) as unknown as SqlStorageCursor<T>;
    }

    if (
      bindings.length === 0 &&
      (isDdlOrTransactionSql(stripped) || hasMultipleSqlStatements(stripped))
    ) {
      this.db.exec(queryRaw);
      if (/\b(?:INSERT|UPDATE|DELETE|REPLACE)\b/i.test(stripped)) {
        this.writeCount += 1;
      }
      return new NodeSqliteCursor<T>([], [], 0, 0) as unknown as SqlStorageCursor<T>;
    }

    const stmt = this.db.prepare(queryRaw);
    const boundParams = bindings.map((b) => normalizeBinding(b));
    const cols = stmt.columns();
    const isWrite = isDmlWriteSql(stripped);

    if (cols.length > 0) {
      const rawRows = stmt.all(...boundParams);
      const rows = rawRows.map((r) => normalizeRow<T>(r));
      let rowsWritten = 0;
      if (isWrite) {
        this.writeCount += 1;
        const ch = this.db.prepare("SELECT changes() AS c").get();
        rowsWritten = Number(ch?.c ?? 0) || 0;
      }
      return new NodeSqliteCursor<T>(
        rows,
        cols.map((c) => c.name),
        rows.length,
        rowsWritten
      ) as unknown as SqlStorageCursor<T>;
    }

    const result = stmt.run(...boundParams);
    if (isWrite) {
      this.writeCount += 1;
    }
    return new NodeSqliteCursor<T>(
      [],
      [],
      0,
      Number(result.changes) || 0
    ) as unknown as SqlStorageCursor<T>;
  }

  public transactionSync<R>(closure: () => R): R {
    const spName = `sp_${++this.savepointSeq}`;
    this.db.exec(`SAVEPOINT ${spName}`);
    try {
      const out = closure();
      this.db.exec(`RELEASE SAVEPOINT ${spName}`);
      return out;
    } catch (err) {
      this.db.exec(`ROLLBACK TO SAVEPOINT ${spName}; RELEASE SAVEPOINT ${spName}`);
      throw err;
    }
  }

  public toJSON(): Record<string, unknown> {
    if (this.closed || !this.db.isOpen) {
      return { writeCount: this.writeCount, closed: true, tables: {} };
    }
    const tableRows = this.db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC"
      )
      .all();
    const tables: Record<string, Record<string, SqlStorageValue>[]> = {};
    for (const tr of tableRows) {
      const tableName = String(tr.name ?? "");
      if (!tableName) continue;
      const escaped = tableName.replace(/"/g, '""');
      const rows = this.db
        .prepare(`SELECT * FROM "${escaped}"`)
        .all()
        .map((r) => normalizeRow<Record<string, SqlStorageValue>>(r));
      tables[tableName] = rows;
    }
    return { writeCount: this.writeCount, tables };
  }

  public close(): void {
    if (this.closed) return;
    this.closed = true;
    openStorages.delete(this);
    if (this.db.isOpen) {
      this.db.close();
    }
  }

  public [Symbol.dispose](): void {
    this.close();
  }
}
