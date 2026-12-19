import { SELF, env, evictDurableObject, runInDurableObject } from "cloudflare:test";
import type { DurableObject as BrandedDurableObject } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { listAppliedMigrations } from "../../do-migrations";
import type { WorkerEnv } from "../../types";

type BrandedDoNamespace = DurableObjectNamespace<BrandedDurableObject>;

describe("Real workerd (cloudflareTest) — All 4 Durable Objects, _schema_migrations & Worker Routes", () => {
  it("serves GET /api/health ('0.9.0') and enforces single-origin CORS (403) inside real workerd", async () => {
    const okRes = await SELF.fetch("https://staging.downlockhud.app/api/health", {
      headers: {
        Origin: "https://staging.downlockhud.app"
      }
    });
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("Access-Control-Allow-Origin")).toBe(
      "https://staging.downlockhud.app"
    );
    const body = (await okRes.json()) as {
      ok: boolean;
      service: string;
      version: string;
    };
    expect(body).toEqual({
      ok: true,
      service: "downlock-hud-api",
      version: "0.9.0"
    });

    const badOriginRes = await SELF.fetch("https://staging.downlockhud.app/api/health", {
      headers: {
        Origin: "https://evil.example.com"
      }
    });
    expect(badOriginRes.status).toBe(403);
    await badOriginRes.text();
  });

  it(
    "bootstraps GlobalAdminDO _schema_migrations v1, upgrades pre-existing staging tables with 0 data loss, and survives eviction re-wake",
    { timeout: 20_000 },
    async () => {
      const workerEnv = env as unknown as WorkerEnv;
      const adminNs = workerEnv.GLOBAL_ADMIN as unknown as BrandedDoNamespace;
      const adminStub = adminNs.get(adminNs.idFromName("workerd:global:admin"));

      const policyRes1 = await adminStub.fetch("https://internal/groups/policy-map");
      expect(policyRes1.status).toBe(200);
      const policyMap1 = (await policyRes1.json()) as {
        defaultGroupId: string;
        groups: Record<string, { activeVersion: number }>;
      };
      expect(policyMap1.defaultGroupId.length).toBeGreaterThan(2);

      await runInDurableObject(adminStub, (_instance, state) => {
        const migrations = listAppliedMigrations(state.storage.sql);
        expect(migrations.map((m) => [m.version, m.name])).toEqual([
          [1, "v1_global_admin_baseline"]
        ]);
        // Simulate pre-Q0.95-2 live staging DO state: tables + live data present, _schema_migrations absent
        state.storage.sql.exec("DROP TABLE _schema_migrations");
        state.storage.sql.exec(
          "INSERT OR REPLACE INTO kv_store (key, val) VALUES (?, ?)",
          "workerd_pre_migration_probe",
          '"SURVIVED_UPGRADE_AND_EVICTION"'
        );
      });

      await evictDurableObject(adminStub);

      await runInDurableObject(adminStub, (_instance, state) => {
        expect(listAppliedMigrations(state.storage.sql).map((m) => [m.version, m.name])).toEqual([
          [1, "v1_global_admin_baseline"]
        ]);
        const row = state.storage.sql
          .exec<{
            val: string;
          }>("SELECT val FROM kv_store WHERE key = ?", "workerd_pre_migration_probe")
          .one();
        expect(Object.getPrototypeOf(row)).toBe(Object.prototype);
        expect(row.val).toBe('"SURVIVED_UPGRADE_AND_EVICTION"');
      });

      // Second eviction proves warm re-wake when _schema_migrations already records v1
      await evictDurableObject(adminStub);
      await runInDurableObject(adminStub, (_instance, state) => {
        expect(listAppliedMigrations(state.storage.sql)).toHaveLength(1);
      });
    }
  );

  it(
    "bootstraps CrewRoomDO _schema_migrations v1 and persists aircraft turn state across eviction",
    { timeout: 20_000 },
    async () => {
      const workerEnv = env as unknown as WorkerEnv;
      const roomNs = workerEnv.CREW_ROOMS as unknown as BrandedDoNamespace;
      const roomStub = roomNs.get(roomNs.idFromName("ac:GRP_WKD:KDAL:N8918Q"));

      const joinRes = await roomStub.fetch("https://internal/join", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          groupId: "GRP_WKD",
          roomId: "ac:KDAL:N8918Q",
          station: "KDAL",
          tail: "N8918Q",
          actorName: "SMITH J",
          deviceId: "dev_wkd_1",
          aircraft: {
            tail: "N8918Q",
            fleet: "737-800",
            stationIcao: "KDAL",
            turnId: "turn_wkd_01"
          }
        })
      });
      expect(joinRes.status).toBe(200);
      const joined = (await joinRes.json()) as {
        aircraft: { tail?: string; turnId?: string } | null;
      };
      expect(joined.aircraft?.tail).toBe("N8918Q");

      await runInDurableObject(roomStub, (_instance, state) => {
        expect(listAppliedMigrations(state.storage.sql).map((m) => [m.version, m.name])).toEqual([
          [1, "v1_crew_room_baseline"]
        ]);
      });

      await evictDurableObject(roomStub);

      const syncRes = await roomStub.fetch("https://internal/sync?deviceId=dev_wkd_1");
      expect(syncRes.status).toBe(200);
      const synced = (await syncRes.json()) as {
        aircraft: { tail?: string; turnId?: string } | null;
      };
      expect(synced.aircraft?.tail).toBe("N8918Q");
      expect(synced.aircraft?.turnId).toBe("turn_wkd_01");
    }
  );

  it(
    "bootstraps StationHubDO _schema_migrations v1 and persists custom lobbies across eviction",
    { timeout: 20_000 },
    async () => {
      const workerEnv = env as unknown as WorkerEnv;
      const hubNs = workerEnv.STATION_HUBS as unknown as BrandedDoNamespace;
      const hubStub = hubNs.get(hubNs.idFromName("hub:GRP_WKD_HUB:KDAL"));

      const createLobbyRes = await hubStub.fetch("https://internal/create-lobby", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ station: "KDAL", lobbyName: "HANGAR 2" })
      });
      expect(createLobbyRes.status).toBe(200);
      await createLobbyRes.json();

      await runInDurableObject(hubStub, (_instance, state) => {
        expect(listAppliedMigrations(state.storage.sql).map((m) => [m.version, m.name])).toEqual([
          [1, "v1_station_hub_baseline"]
        ]);
      });

      await evictDurableObject(hubStub);

      const statusRes = await hubStub.fetch("https://internal/status?rooms=lobby:KDAL:HANGAR%202");
      expect(statusRes.status).toBe(200);
      const hubStatus = (await statusRes.json()) as {
        stationLobbies: Array<{ lobbyName?: string }>;
      };
      expect(hubStatus.stationLobbies.map((l) => l.lobbyName)).toContain("HANGAR 2");
    }
  );

  it(
    "bootstraps CrewSpaceDO _schema_migrations v1 and persists BYOP space policy across eviction",
    { timeout: 20_000 },
    async () => {
      const workerEnv = env as unknown as WorkerEnv;
      const spaceNs = workerEnv.CREW_SPACES as unknown as BrandedDoNamespace;
      const spaceStub = spaceNs.get(spaceNs.idFromName("space:SPC_WORKERD01"));

      const createSpaceRes = await spaceStub.fetch("https://internal/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          spaceId: "SPC_WORKERD01",
          name: "KDAL NIGHT SHIFT",
          creatorPassId: "PS_CREATOR01",
          inviteHash: "a".repeat(64),
          nowMs: Date.now()
        })
      });
      expect(createSpaceRes.status).toBe(200);
      await createSpaceRes.json();

      await runInDurableObject(spaceStub, (_instance, state) => {
        expect(listAppliedMigrations(state.storage.sql).map((m) => [m.version, m.name])).toEqual([
          [1, "v1_crew_space_baseline"]
        ]);
      });

      await evictDurableObject(spaceStub);

      const spacePolicyRes = await spaceStub.fetch("https://internal/policy");
      expect(spacePolicyRes.status).toBe(200);
      const spacePolicy = (await spacePolicyRes.json()) as {
        spaceId: string;
        creatorPassId: string;
        activeVersion: number;
      };
      expect(spacePolicy.spaceId).toBe("SPC_WORKERD01");
      expect(spacePolicy.creatorPassId).toBe("PS_CREATOR01");
      expect(spacePolicy.activeVersion).toBe(1);
    }
  );
});
