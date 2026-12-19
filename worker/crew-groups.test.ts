import { deflateSync } from "fflate";
import { beforeEach, describe, expect, it } from "vitest";
import { base64UrlEncode, clearEdgeRateLimitsForTests, computeTotpCode } from "./auth";
import { clearCrewGroupCachesForTests } from "./crew-groups";
import workerEntry from "./index";
import {
  MockHibernatingSocket,
  TEST_OWNER_EMAIL,
  TEST_TOTP_BASE32,
  createMockDoState,
  createMockExecutionContext,
  createStatefulWorkerEnv
} from "./__tests__/helpers/test-do-harness";
import {
  CREW_ROOM_POLICY_CHECK_MS,
  STALE_AC_RETENTION_MS,
  type AdminCrewGroupRecord,
  type WorkerEnv
} from "./types";

function packTestCrewQr(crewToken: string, groupId: string): string {
  const raw = new TextEncoder().encode(JSON.stringify({ k: crewToken, g: groupId, s: "DAL" }));
  return `DLCREW1:Z:${base64UrlEncode(deflateSync(raw, { level: 9 }))}`;
}

async function callApi(
  env: WorkerEnv,
  path: string,
  options?: {
    method?: string;
    body?: unknown;
    adminToken?: string;
    crewToken?: string;
    ip?: string;
  }
): Promise<Response> {
  const headers: Record<string, string> = {};
  if (options?.body !== undefined) headers["Content-Type"] = "application/json";
  if (options?.adminToken) headers["X-DownLock-Admin-Token"] = options.adminToken;
  if (options?.crewToken) headers["X-DownLock-Crew-Token"] = options.crewToken;
  if (options?.ip) headers["CF-Connecting-IP"] = options.ip;
  return workerEntry.fetch(
    new Request(`https://downlockhud.app${path}`, {
      method: options?.method ?? "GET",
      headers,
      ...(options?.body !== undefined ? { body: JSON.stringify(options.body) } : {})
    }),
    env,
    createMockExecutionContext()
  );
}

async function loginAsOwnerAdmin(env: WorkerEnv): Promise<string> {
  const validTotp = await computeTotpCode(TEST_TOTP_BASE32, Math.floor(Date.now() / 30_000));
  const res = await callApi(env, "/api/admin/login", {
    method: "POST",
    body: {
      email: TEST_OWNER_EMAIL,
      password: "StrongLastPass!2026",
      totpCode: validTotp
    }
  });
  return ((await res.json()) as { adminToken: string }).adminToken;
}

describe("Multi-Group Crew QRs, Dual Grace Rotation, Live 4403 Ejection & 4 Scale Guardrails", () => {
  beforeEach(() => {
    clearEdgeRateLimitsForTests();
    clearCrewGroupCachesForTests();
  });

  it("isolates KDAL lobbies, aircraft rooms, and 3s hub status across two groups with zero private label leaks", async () => {
    const { env, hubsByName, roomsByName } = await createStatefulWorkerEnv();
    const adminToken = await loginAsOwnerAdmin(env);

    const createGroup = async (label: string, email: string) => {
      const r = await callApi(env, "/api/admin/crew-groups", {
        method: "POST",
        adminToken,
        body: { label, contacts: [email], notes: `SECRET_NOTE_${label}` }
      });
      expect(r.status).toBe(200);
      return ((await r.json()) as { group: AdminCrewGroupRecord & { crewToken: string } }).group;
    };

    const groupA = await createGroup("PRIVATE_CARRIER_ONE", "lead1@carrier-a.example");
    const groupB = await createGroup("PRIVATE_CARRIER_TWO", "lead2@carrier-b.example");
    expect(groupA.groupId).not.toBe(groupB.groupId);

    const unlockA = await callApi(env, "/api/crew/unlock", {
      method: "POST",
      body: {
        qrPayload: packTestCrewQr(groupA.crewToken, groupA.groupId),
        deviceId: "dev_mech_a1"
      }
    });
    const bodyTextA = await unlockA.clone().text();
    expect(bodyTextA).not.toContain("PRIVATE_CARRIER_ONE");
    expect(bodyTextA).not.toContain("lead1@carrier-a.example");
    expect(bodyTextA).not.toContain("SECRET_NOTE");
    const tokA = ((await unlockA.json()) as { crewToken: string }).crewToken;

    const unlockB = await callApi(env, "/api/crew/unlock", {
      method: "POST",
      body: { inviteCode: groupB.backupCode, deviceId: "dev_mech_b1" }
    });
    const tokB = ((await unlockB.json()) as { crewToken: string }).crewToken;

    await callApi(env, "/api/lobbies/create", {
      method: "POST",
      crewToken: tokA,
      body: { station: "KDAL", lobbyName: "LINE MX" }
    });
    await callApi(env, "/api/aircraft/join", {
      method: "POST",
      crewToken: tokA,
      body: { station: "KDAL", tail: "N8712L", aircraft: { tail: "N8712L", gate: "C19" } }
    });

    // Group B at KDAL sees zero of Group A's lobbies or aircraft state
    const statusB = await callApi(env, "/api/room/status?station=KDAL", { crewToken: tokB });
    expect(await statusB.clone().text()).not.toContain("PRIVATE_CARRIER");
    expect(((await statusB.json()) as { stationLobbies: unknown[] }).stationLobbies).toHaveLength(
      0
    );

    const acSyncB = await callApi(env, "/api/aircraft/sync?station=KDAL&tail=N8712L", {
      crewToken: tokB
    });
    expect(await acSyncB.json()).toMatchObject({ aircraft: null });

    expect(hubsByName.has(`hub:${groupA.groupId}:KDAL`)).toBe(true);
    expect(hubsByName.has(`hub:${groupB.groupId}:KDAL`)).toBe(true);
    expect(roomsByName.has(`ac:${groupA.groupId}:KDAL:N8712L`)).toBe(true);
    expect(roomsByName.has(`ac:${groupB.groupId}:KDAL:N8712L`)).toBe(true);
  });

  it("enforces Dual Grace behavior: old DLCREW1 QR works at graceVersion while old backupCode dies immediately, plus END GRACE NOW & SUSPENDED", async () => {
    const { env } = await createStatefulWorkerEnv();
    const adminToken = await loginAsOwnerAdmin(env);

    const createRes = await callApi(env, "/api/admin/crew-groups", {
      method: "POST",
      adminToken,
      body: { label: "GRACE TEST GROUP", graceDays: 7 }
    });
    const v1Group = (
      (await createRes.json()) as {
        group: AdminCrewGroupRecord & { crewToken: string };
      }
    ).group;
    const oldV1BackupCode = v1Group.backupCode;
    const oldV1QrPayload = packTestCrewQr(v1Group.crewToken, v1Group.groupId);

    const mech1Unlock = await callApi(env, "/api/crew/unlock", {
      method: "POST",
      body: { qrPayload: oldV1QrPayload, deviceId: "dev_grace_1" }
    });
    const mech1V1Token = ((await mech1Unlock.json()) as { crewToken: string }).crewToken;

    // Rotate with 7-day grace -> REV 2 active, REV 1 in grace, fresh backupCode generated
    const rotRes = await callApi(env, `/api/admin/crew-groups/${v1Group.groupId}/rotate`, {
      method: "POST",
      adminToken,
      body: { graceDays: 7 }
    });
    const v2Group = (
      (await rotRes.json()) as {
        group: AdminCrewGroupRecord & { crewToken: string };
      }
    ).group;
    expect(v2Group.activeVersion).toBe(2);
    expect(v2Group.graceVersion).toBe(1);
    expect(v2Group.backupCode).not.toBe(oldV1BackupCode);

    // 1. Old backupCode is rejected IMMEDIATELY
    const oldCodeAttempt = await callApi(env, "/api/crew/unlock", {
      method: "POST",
      body: { inviteCode: oldV1BackupCode, deviceId: "dev_late" }
    });
    expect(oldCodeAttempt.status).toBe(403);
    expect(await oldCodeAttempt.json()).toMatchObject({ code: "CREW_ACCESS_DENIED" });

    // 2. Old DLCREW1 QR is STILL accepted at graceVersion (v=1, isGrace: true)
    const graceQrScan = await callApi(env, "/api/crew/unlock", {
      method: "POST",
      body: { qrPayload: oldV1QrPayload, deviceId: "dev_grace_2" }
    });
    expect(graceQrScan.status).toBe(200);
    const graceQrJson = (await graceQrScan.json()) as {
      version: number;
      isGrace: boolean;
      graceExpiresAt: number | null;
    };
    expect(graceQrJson.version).toBe(1);
    expect(graceQrJson.isGrace).toBe(true);
    expect(typeof graceQrJson.graceExpiresAt).toBe("number");

    // 3. Existing v1 token receives isGrace: true + graceExpiresAt on /api/room/status
    const statusGrace = await callApi(env, "/api/room/status?station=KDAL", {
      crewToken: mech1V1Token
    });
    expect(statusGrace.status).toBe(200);
    expect(await statusGrace.json()).toMatchObject({
      isGrace: true,
      graceExpiresAt: v2Group.graceExpiresAt
    });

    // 4. Same device ("dev_grace_1") scans new REV 2 QR -> activeDevices30d deduplicates (stays 2)
    const upgradeScan = await callApi(env, "/api/crew/unlock", {
      method: "POST",
      body: {
        qrPayload: packTestCrewQr(v2Group.crewToken, v2Group.groupId),
        deviceId: "dev_grace_1"
      }
    });
    const mech1V2Token = ((await upgradeScan.json()) as { crewToken: string }).crewToken;

    const listGroupsRes = await callApi(env, "/api/admin/crew-groups", { adminToken });
    const listed = ((await listGroupsRes.json()) as { groups: AdminCrewGroupRecord[] }).groups.find(
      (g) => g.groupId === v2Group.groupId
    )!;
    expect(listed.activeDevices30d).toBe(2);

    // 5. END GRACE NOW immediately cuts off remaining v1 tokens while v2 keeps working
    await callApi(env, `/api/admin/crew-groups/${v2Group.groupId}/end-grace`, {
      method: "POST",
      adminToken
    });
    expect(
      (await callApi(env, "/api/room/status?station=KDAL", { crewToken: mech1V1Token })).status
    ).toBe(403);
    expect(
      (await callApi(env, "/api/room/status?station=KDAL", { crewToken: mech1V2Token })).status
    ).toBe(200);

    // 6. Suspending group rejects even v2 tokens immediately
    await callApi(env, `/api/admin/crew-groups/${v2Group.groupId}`, {
      method: "PUT",
      adminToken,
      body: { status: "SUSPENDED" }
    });
    const suspendedRes = await callApi(env, "/api/room/status?station=KDAL", {
      crewToken: mech1V2Token
    });
    expect(suspendedRes.status).toBe(403);
    expect(await suspendedRes.json()).toMatchObject({ code: "CREW_GROUP_SUSPENDED" });
  });

  it("runs Hibernation-safe 30s CrewRoomDO alarm, ejects revoked sockets with 4403, and falls back to 14h idle alarm", async () => {
    const { env } = await createStatefulWorkerEnv();
    const adminToken = await loginAsOwnerAdmin(env);

    const gRes = await callApi(env, "/api/admin/crew-groups", {
      method: "POST",
      adminToken,
      body: { label: "WS EJECT GROUP", graceDays: 0 }
    });
    const grp = ((await gRes.json()) as { group: AdminCrewGroupRecord }).group;

    const inspect = createMockDoState();
    const { CrewRoomDO } = await import("./do-crew-room");
    const roomDo = new CrewRoomDO(inspect.state, env);

    const ws = new MockHibernatingSocket();
    ws.serializeAttachment({
      groupId: grp.groupId,
      tokenVersion: 1,
      roomId: "lobby:KDAL:LINE MX",
      station: "KDAL",
      clientId: "c1",
      deviceId: "dev_ws_1",
      name: "SMITH J.",
      inView: true,
      superseded: false,
      voiceJoined: false,
      talking: false,
      hotMic: false,
      sfuSessionId: "",
      audioTrackName: ""
    });
    inspect.state.acceptWebSocket(ws as unknown as WebSocket);

    const beforeAlarm = Date.now();
    await roomDo.alarm();
    expect(ws.closedCode).toBeNull();
    expect(inspect.getAlarm()! - beforeAlarm).toBeGreaterThanOrEqual(
      CREW_ROOM_POLICY_CHECK_MS - 50
    );
    expect(inspect.getAlarm()! - beforeAlarm).toBeLessThan(CREW_ROOM_POLICY_CHECK_MS + 2_000);

    await callApi(env, `/api/admin/crew-groups/${grp.groupId}/rotate`, {
      method: "POST",
      adminToken,
      body: { graceDays: 0 }
    });

    const ejectTs = Date.now();
    await roomDo.alarm();
    expect(ws.closedCode).toBe(4403);
    expect(inspect.getAlarm()! - ejectTs).toBeGreaterThanOrEqual(STALE_AC_RETENTION_MS - 1_000);
  });

  it("verifies blockOverLimit, side-effect-free switch preflight, 30s policy cache invalidation, 5M quota cap, and NAT-safe rate limits", async () => {
    const { env, stats } = await createStatefulWorkerEnv();
    const adminToken = await loginAsOwnerAdmin(env);

    // 1. 5,000,000 monthlyUnitCap ceiling (default starts at 4,800)
    const defaultQuota = await (
      await callApi(env, "/api/admin/api-settings", { adminToken })
    ).json();
    expect(defaultQuota).toMatchObject({
      settings: { provider: "APIMARKET", monthlyUnitCap: 4800 }
    });

    const raisedQuota = await callApi(env, "/api/admin/api-settings", {
      method: "PUT",
      adminToken,
      body: { monthlyUnitCap: 5_000_000 }
    });
    expect(raisedQuota.status).toBe(200);
    expect(await raisedQuota.json()).toMatchObject({
      settings: { monthlyUnitCap: 5_000_000 }
    });

    // 2. blockOverLimit + side-effect-free switch preflight
    const g1 = (
      (await (
        await callApi(env, "/api/admin/crew-groups", {
          method: "POST",
          adminToken,
          body: {
            label: "CAPPED GROUP",
            headcountLimit: 1,
            blockOverLimit: true,
            backupCode: "DL-8811-ALFA"
          }
        })
      ).json()) as { group: AdminCrewGroupRecord }
    ).group;

    expect(
      (
        await callApi(env, `/api/admin/crew-groups/${g1.groupId}`, {
          method: "PUT",
          adminToken,
          body: { backupCode: "SHORT1" }
        })
      ).status
    ).toBe(400);

    // Side-effect-free switch preflight does NOT write deviceId into crew_group_devices
    const preflightSwitch = await callApi(env, "/api/crew/unlock", {
      method: "POST",
      body: {
        inviteCode: "dl8811alfa",
        deviceId: "dev_switcher",
        currentGroupId: "OTHERGRP"
      }
    });
    expect(await preflightSwitch.json()).toEqual({
      ok: true,
      requiresSwitchConfirm: true,
      groupId: g1.groupId
    });

    // dev_seat_1 gets the 1 allowed seat because preflight did not record dev_switcher
    const seat1Res = await callApi(env, "/api/crew/unlock", {
      method: "POST",
      body: { inviteCode: "DL-8811-ALFA", deviceId: "dev_seat_1" }
    });
    expect(seat1Res.status).toBe(200);
    const seat1Tok = ((await seat1Res.json()) as { crewToken: string }).crewToken;

    const seat2Blocked = await callApi(env, "/api/crew/unlock", {
      method: "POST",
      body: { inviteCode: "DL-8811-ALFA", deviceId: "dev_seat_2" }
    });
    expect(seat2Blocked.status).toBe(403);
    expect(await seat2Blocked.json()).toMatchObject({ code: "GROUP_OVER_LIMIT" });

    // 3. 30s group-policy cache serves 4 requests from 1 DO fetch, then invalidates on mutation
    stats.policyMapFetches = 0;
    for (let i = 0; i < 4; i++) {
      expect(
        (await callApi(env, "/api/room/status?station=KDAL", { crewToken: seat1Tok })).status
      ).toBe(200);
    }
    expect(stats.policyMapFetches).toBe(1);

    await callApi(env, `/api/admin/crew-groups/${g1.groupId}`, {
      method: "PUT",
      adminToken,
      body: { blockOverLimit: false }
    });
    await callApi(env, "/api/room/status?station=KDAL", { crewToken: seat1Tok });
    expect(stats.policyMapFetches).toBe(2);

    const seat2Allowed = await callApi(env, "/api/crew/unlock", {
      method: "POST",
      ip: "198.51.100.77",
      body: { inviteCode: "DL-8811-ALFA", deviceId: "dev_seat_2" }
    });
    expect(seat2Allowed.status).toBe(200);
    const seat2Tok = ((await seat2Allowed.json()) as { crewToken: string }).crewToken;

    // 4. Corporate Airport NAT-safe rate limiting across shared IP
    for (let i = 0; i < 15; i++) {
      await callApi(env, "/api/lobbies/create", {
        method: "POST",
        ip: "198.51.100.77",
        crewToken: seat1Tok,
        body: { station: "KDAL", lobbyName: `BAY ${i + 1}` }
      });
    }
    expect(
      (
        await callApi(env, "/api/lobbies/create", {
          method: "POST",
          ip: "198.51.100.77",
          crewToken: seat1Tok,
          body: { station: "KDAL", lobbyName: "BAY OVER" }
        })
      ).status
    ).toBe(429);

    expect(
      (
        await callApi(env, "/api/lobbies/create", {
          method: "POST",
          ip: "198.51.100.77",
          crewToken: seat2Tok,
          body: { station: "KDAL", lobbyName: "HANGAR WEST" }
        })
      ).status
    ).toBe(200);

    // 5. 24h /api/crew/checkin throttle + SEND TEMPLATE persistence
    const checkin1 = await callApi(env, "/api/crew/checkin", {
      method: "POST",
      crewToken: seat1Tok,
      body: { deviceId: "dev_seat_1" }
    });
    expect(await checkin1.json()).toMatchObject({ ok: true, throttled: true });

    expect(
      (
        await callApi(env, "/api/admin/send-template", {
          method: "PUT",
          adminToken,
          body: {
            subject: "CREW QR REV {{REV}}",
            body: "BACKUP {{BACKUP_CODE}} ({{GRACE_DAYS}}D)"
          }
        })
      ).status
    ).toBe(200);
  });
});
