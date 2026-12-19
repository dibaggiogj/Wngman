import { ESLint } from "eslint";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  NodeSqliteStorage,
  getOpenNodeSqliteStorageCount
} from "./__tests__/helpers/node-sqlite-storage";
import { createMockDoState, createStatefulWorkerEnv } from "./__tests__/helpers/test-do-harness";
import { CrewGroupsRepo } from "./crew-groups";
import { GlobalAdminDO } from "./do-admin";
import { CrewRoomDO } from "./do-crew-room";
import { CrewSpaceDO } from "./do-crew-space";
import {
  listAppliedMigrations,
  runDoSchemaMigrations,
  type DoSchemaMigration
} from "./do-migrations";
import { PassesRepo } from "./do-passes";
import { PortalRepo } from "./do-portal";
import { StationHubDO } from "./do-station-hub";

interface GuardFile {
  readonly full?: string;
  readonly rel: string;
  readonly ext: string;
}

interface CiGuardExports {
  readonly checkZeroPersonalGmailLiterals: (
    file: GuardFile,
    content: string,
    violations: string[]
  ) => void;
  readonly checkWorkerProductionNoTestImports: (
    rootDir: string,
    file: GuardFile,
    content: string,
    violations: string[]
  ) => void;
}

async function loadCiGuards(): Promise<CiGuardExports> {
  const modPath = "../scripts/ci-guards.mjs";
  return (await import(/* @vite-ignore */ modPath)) as CiGuardExports;
}

describe("Q0.95-2 — CI Guards, Real node:sqlite Engine & Additive DO _schema_migrations", () => {
  it("enforces [PERSONAL GMAIL BAN] and [WORKER TEST ISOLATION] static CI guards", async () => {
    const guards = await loadCiGuards();
    const rootDir = resolve(process.cwd());

    const gmailViolations: string[] = [];
    const personalSample = ["someone", "gmail.com"].join("@");
    const upperSample = ["ADMIN", "GOOGLEMAIL.COM"].join("@");
    guards.checkZeroPersonalGmailLiterals(
      { rel: "worker/sample.test.ts", ext: ".ts" },
      `const bad1 = "${personalSample}";\nconst bad2 = "${upperSample}";`,
      gmailViolations
    );
    expect(gmailViolations).toHaveLength(2);

    const allowedDomainViolations: string[] = [];
    guards.checkZeroPersonalGmailLiterals(
      { rel: "worker/oidc-client.ts", ext: ".ts" },
      `const BLOCKED = ["gmail.com", "googlemail.com"]; const ok = "owner@downlock.test";`,
      allowedDomainViolations
    );
    expect(allowedDomainViolations).toEqual([]);

    const importViolations: string[] = [];
    const prodFile: GuardFile = {
      full: resolve(rootDir, "worker/routes-comms.ts"),
      rel: "worker/routes-comms.ts",
      ext: ".ts"
    };
    const bannedSnippets = [
      `import { createMockDoState } from "./__tests__/helpers/test-do-harness";`,
      `export { createMockOidcIdp } from "./mock-oidc-idp";`,
      `const lazy = () => import("./__tests__/helpers/node-sqlite-storage");`,
      `const reqMod = require("./test-do-harness");`,
      "const tpl = (n: string) => import(`./__tests__/helpers/${n}`);",
      `const concat = () => import("./__tests__/helpers/" + "mock-oidc-idp");`,
      `const withAttr = () => import("./__tests__/helpers/mock-oidc-idp", { with: {} });`
    ];
    for (const snippet of bannedSnippets) {
      const singleViolations: string[] = [];
      guards.checkWorkerProductionNoTestImports(rootDir, prodFile, snippet, singleViolations);
      expect(singleViolations).toHaveLength(1);
    }
    guards.checkWorkerProductionNoTestImports(
      rootDir,
      prodFile,
      bannedSnippets.join("\n"),
      importViolations
    );
    expect(importViolations).toHaveLength(7);

    // Confirm ESLint no-restricted-syntax rejects non-literal ImportExpression and dynamic test-helper imports in production worker/*.ts
    const eslint = new ESLint({ cwd: rootDir });
    const nonLiteralDynamicCases = [
      "export const loadTpl = (n: string) => import(`./__tests__/helpers/${n}`);\n",
      'export const loadConcat = () => import("./__tests__/helpers/" + "mock-oidc-idp");\n',
      'export const loadAttr = () => import("./__tests__/helpers/mock-oidc-idp", { with: {} });\n'
    ];
    for (const code of nonLiteralDynamicCases) {
      const [lintRes] = await eslint.lintText(code, {
        filePath: resolve(rootDir, "worker/routes-comms.ts")
      });
      const restrictedErrors = (lintRes?.messages ?? []).filter(
        (m) => m.ruleId === "no-restricted-syntax" && m.severity === 2
      );
      expect(restrictedErrors.length).toBeGreaterThanOrEqual(1);
    }

    const testFileViolations: string[] = [];
    guards.checkWorkerProductionNoTestImports(
      rootDir,
      {
        full: resolve(rootDir, "worker/worker.test.ts"),
        rel: "worker/worker.test.ts",
        ext: ".ts"
      },
      `import { createStatefulWorkerEnv } from "./__tests__/helpers/test-do-harness";`,
      testFileViolations
    );
    expect(testFileViolations).toEqual([]);
  });

  it("executes multi-statement DDL, normalizes null-prototype rows & ArrayBuffer BLOBs, supports nested SAVEPOINT rollback, and closes cleanly", () => {
    const beforeOpen = getOpenNodeSqliteStorageCount();
    const sql = new NodeSqliteStorage();
    expect(sql.isOpen).toBe(true);
    expect(getOpenNodeSqliteStorageCount()).toBe(beforeOpen + 1);

    sql.exec(`
      CREATE TABLE parts (
        id TEXT PRIMARY KEY,
        qty INTEGER NOT NULL,
        blob_data BLOB
      );
      CREATE INDEX idx_parts_qty ON parts(qty);
    `);
    expect(sql.writeCount).toBe(0);

    const rawBytes = new Uint8Array([0xde, 0xad, 0xbe, 0xef]);
    const insCursor = sql.exec(
      "INSERT INTO parts (id, qty, blob_data) VALUES (?, ?, ?)",
      "P-100",
      4,
      rawBytes.buffer
    );
    expect(insCursor.rowsWritten).toBe(1);
    expect(sql.writeCount).toBe(1);

    // Invalid undefined / boolean bindings throw honestly rather than coercing silently
    expect(() =>
      sql.exec("INSERT INTO parts (id, qty, blob_data) VALUES (?, ?, ?)", "P-BAD", undefined, null)
    ).toThrow();
    expect(() =>
      sql.exec("INSERT INTO parts (id, qty, blob_data) VALUES (?, ?, ?)", "P-BOOL", true, null)
    ).toThrow();

    const selCursor = sql.exec<{ id: string; qty: number; blob_data: ArrayBuffer }>(
      "SELECT id, qty, blob_data FROM parts WHERE id = ?",
      "P-100"
    );
    expect(selCursor.columnNames).toEqual(["id", "qty", "blob_data"]);
    expect(selCursor.rowsRead).toBe(1);
    const single = selCursor.one();
    expect(Object.getPrototypeOf(single)).toBe(Object.prototype);
    expect(single.id).toBe("P-100");
    expect(single.qty).toBe(4);
    expect(single.blob_data).toBeInstanceOf(ArrayBuffer);
    expect(Array.from(new Uint8Array(single.blob_data))).toEqual([0xde, 0xad, 0xbe, 0xef]);

    const iterRows = [...selCursor];
    expect(iterRows).toHaveLength(1);
    const rawValues = [...selCursor.raw()];
    expect(rawValues[0]?.[0]).toBe("P-100");

    // Nested transactionSync savepoints: inner rollback preserves outer write
    sql.transactionSync(() => {
      sql.exec("INSERT INTO parts (id, qty, blob_data) VALUES (?, ?, NULL)", "P-200", 7);
      expect(() =>
        sql.transactionSync(() => {
          sql.exec("INSERT INTO parts (id, qty, blob_data) VALUES (?, ?, NULL)", "P-FAIL", 99);
          throw new Error("INNER_ABORT");
        })
      ).toThrow("INNER_ABORT");
    });

    const allIds = sql
      .exec<{ id: string }>("SELECT id FROM parts ORDER BY id ASC")
      .toArray()
      .map((r) => r.id);
    expect(allIds).toEqual(["P-100", "P-200"]);
    expect(() => sql.exec("SELECT id FROM parts").one()).toThrow(/Expected exactly 1 row/);
    expect(() => sql.exec("SELECT id FROM parts WHERE id = 'NONE'").one()).toThrow(
      /Expected exactly 1 row/
    );

    const jsonDump = JSON.stringify(sql);
    expect(jsonDump).toContain("P-200");
    expect(jsonDump).not.toContain("P-FAIL");

    sql.close();
    expect(sql.isOpen).toBe(false);
    expect(getOpenNodeSqliteStorageCount()).toBe(beforeOpen);
  });

  it("serializes blockConcurrencyWhile in FIFO order without deadlocking after a rejected barrier", async () => {
    const inspect = createMockDoState();
    const order: string[] = [];

    const p1 = inspect.state.blockConcurrencyWhile(async () => {
      order.push("start-1");
      await new Promise((r) => setTimeout(r, 15));
      order.push("fail-1");
      throw new Error("BARRIER_1_FAILED");
    });

    const p2 = inspect.state.blockConcurrencyWhile(async () => {
      order.push("run-2");
      return "OK_2";
    });

    await expect(p1).rejects.toThrow("BARRIER_1_FAILED");
    await expect(p2).resolves.toBe("OK_2");
    expect(order).toEqual(["start-1", "fail-1", "run-2"]);
    inspect.close();
  });

  it("applies additive _schema_migrations v1 across all 4 DOs, upgrades pre-existing tables with 0 data loss, rolls back failed migrations atomically, and keeps standalone repos safe", async () => {
    const { env } = await createStatefulWorkerEnv({ appEnv: "staging" });

    // 1. All 4 Durable Objects bootstrap baseline v1 inside blockConcurrencyWhile
    const adminInspect = createMockDoState();
    const adminDo = new GlobalAdminDO(adminInspect.state, env);
    await adminInspect.waitForBlockConcurrency();
    expect(adminDo).toBeDefined();
    expect(listAppliedMigrations(adminInspect.sql).map((m) => [m.version, m.name])).toEqual([
      [1, "v1_global_admin_baseline"]
    ]);

    const roomInspect = createMockDoState();
    const roomDo = new CrewRoomDO(roomInspect.state, env);
    await roomInspect.waitForBlockConcurrency();
    expect(roomDo).toBeDefined();
    expect(listAppliedMigrations(roomInspect.sql).map((m) => [m.version, m.name])).toEqual([
      [1, "v1_crew_room_baseline"]
    ]);

    const hubInspect = createMockDoState();
    const hubDo = new StationHubDO(hubInspect.state, env);
    await hubInspect.waitForBlockConcurrency();
    expect(hubDo).toBeDefined();
    expect(listAppliedMigrations(hubInspect.sql).map((m) => [m.version, m.name])).toEqual([
      [1, "v1_station_hub_baseline"]
    ]);

    const spaceInspect = createMockDoState();
    const spaceDo = new CrewSpaceDO(spaceInspect.state, env);
    await spaceInspect.waitForBlockConcurrency();
    expect(spaceDo).toBeDefined();
    expect(listAppliedMigrations(spaceInspect.sql).map((m) => [m.version, m.name])).toEqual([
      [1, "v1_crew_space_baseline"]
    ]);

    // 2. Pre-existing staging DO SQLite tables (without _schema_migrations) upgrade cleanly with 0 data loss
    const legacyStagingInspect = createMockDoState();
    legacyStagingInspect.sql.exec(
      "CREATE TABLE kv_store (key TEXT PRIMARY KEY, val TEXT NOT NULL)"
    );
    legacyStagingInspect.sql.exec(
      "INSERT INTO kv_store (key, val) VALUES (?, ?)",
      "existing_live_key",
      '"PRE_MIGRATION_DATA"'
    );
    const upgradedStagingAdmin = new GlobalAdminDO(legacyStagingInspect.state, env);
    await legacyStagingInspect.waitForBlockConcurrency();
    expect(upgradedStagingAdmin).toBeDefined();
    expect(listAppliedMigrations(legacyStagingInspect.sql).map((m) => m.version)).toEqual([1]);
    expect(
      legacyStagingInspect.sql
        .exec<{ val: string }>("SELECT val FROM kv_store WHERE key = 'existing_live_key'")
        .one().val
    ).toBe('"PRE_MIGRATION_DATA"');

    // 3. Warm re-instantiation against existing storage is 100% idempotent with 0 data loss
    adminInspect.sql.exec("INSERT OR REPLACE INTO kv_store (key, val) VALUES (?, ?)", "k1", '"v1"');
    const warmAdmin = new GlobalAdminDO(adminInspect.state, env);
    await adminInspect.waitForBlockConcurrency();
    expect(warmAdmin).toBeDefined();
    expect(listAppliedMigrations(adminInspect.sql)).toHaveLength(1);
    expect(
      adminInspect.sql.exec<{ val: string }>("SELECT val FROM kv_store WHERE key = 'k1'").one().val
    ).toBe('"v1"');

    // 4. Additive v2 migration applies once; failed v3 migration rolls back atomically
    const customInspect = createMockDoState();
    const baseMigrations: readonly DoSchemaMigration[] = [
      {
        version: 1,
        name: "v1_init",
        up: (s) => s.exec("CREATE TABLE items (id TEXT PRIMARY KEY, label TEXT NOT NULL)")
      },
      {
        version: 2,
        name: "v2_add_tag",
        up: (s) => s.exec("ALTER TABLE items ADD COLUMN tag TEXT NOT NULL DEFAULT 'STD'")
      }
    ];
    expect(runDoSchemaMigrations(customInspect.storage, baseMigrations, 1_700_000_000_000)).toBe(2);
    expect(runDoSchemaMigrations(customInspect.storage, baseMigrations, 1_700_000_005_000)).toBe(0);
    customInspect.sql.exec("INSERT INTO items (id, label) VALUES (?, ?)", "A1", "HYD PUMP");
    expect(
      customInspect.sql.exec<{ tag: string }>("SELECT tag FROM items WHERE id = 'A1'").one().tag
    ).toBe("STD");

    const failingMigrations: readonly DoSchemaMigration[] = [
      ...baseMigrations,
      {
        version: 3,
        name: "v3_broken",
        up: (s) => {
          s.exec("INSERT INTO items (id, label, tag) VALUES ('BROKEN', 'TEMP', 'BAD')");
          s.exec("INVALID SQL SYNTAX THAT MUST ROLL BACK");
        }
      }
    ];
    expect(() => runDoSchemaMigrations(customInspect.storage, failingMigrations)).toThrow();
    expect(listAppliedMigrations(customInspect.sql).map((m) => m.version)).toEqual([1, 2]);
    expect(
      customInspect.sql.exec("SELECT id FROM items WHERE id = 'BROKEN'").toArray()
    ).toHaveLength(0);

    // 5. Standalone repository constructors remain self-initializing outside GlobalAdminDO
    const standaloneSql = new NodeSqliteStorage().asSqlStorage();
    const standaloneGroups = new CrewGroupsRepo(standaloneSql);
    const standalonePasses = new PassesRepo(standaloneSql);
    const standalonePortal = new PortalRepo(standaloneSql);
    expect(standaloneGroups.listAdminGroups()).toEqual([]);
    expect(standalonePasses.getTrialSettings().durationDays).toBe(90);
    expect(standalonePortal.listAllOrgs()).toEqual([]);
  });
});
