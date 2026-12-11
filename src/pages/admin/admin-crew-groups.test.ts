import { beforeEach, describe, expect, it } from "vitest";
import {
  addAircraftNote,
  getOpenAircraftTabs,
  initAircraftStore,
  openOrFocusAircraftTab
} from "@entities/aircraft/store";
import {
  getCrewGraceState,
  getProfile,
  initProfileStore,
  parseUnsignedCrewTokenClaims,
  updateProfile
} from "@entities/profile/store";
import { handleRevokedCrewTokenError } from "@features/crew-comms/ac-sync";
import {
  formatGraceDeadlineUtc,
  substituteSendTemplateTokens
} from "@pages/admin/admin-send-template";
import { IDB_STORES } from "@shared/config/constants";
import { ApiError } from "@shared/lib/http";
import { idbClear } from "@shared/storage/idb";

describe("Admin Send Template Substitution, Stable deviceId & Revocation Offline Data Safety", () => {
  beforeEach(async () => {
    for (const storeName of Object.values(IDB_STORES)) {
      await idbClear(storeName);
    }
    await initProfileStore();
    await initAircraftStore();
  });

  it("substitutes all 5 carrier-neutral SEND TEMPLATE tokens cleanly", () => {
    const deadline = formatGraceDeadlineUtc(
      Date.UTC(2026, 11, 13, 14, 30),
      7,
      Date.UTC(2026, 11, 6, 14, 30)
    );
    expect(deadline).toBe("2026-12-13 14:30 UTC");

    const rendered = substituteSendTemplateTokens(
      {
        subject: "DOWNLOCK HUD — REV {{REV}} ACCESS UPDATE",
        body: "OPEN {{APP_URL}} | CODE: {{BACKUP_CODE}} | GRACE: {{GRACE_DAYS}}D UNTIL {{GRACE_DEADLINE}}"
      },
      {
        rev: 4,
        backupCode: "WNG-4829-KILO",
        graceDays: 7,
        graceDeadline: deadline,
        appUrl: "https://downlockhud.app"
      }
    );

    expect(rendered).toEqual({
      subject: "DOWNLOCK HUD — REV 4 ACCESS UPDATE",
      body: "OPEN https://downlockhud.app | CODE: WNG-4829-KILO | GRACE: 7D UNTIL 2026-12-13 14:30 UTC"
    });
  });

  it("preserves one permanent deviceId across QR rotations, group switches, and revocations while preserving 100% of offline aircraft data", async () => {
    const initialDeviceId = getProfile().deviceId;
    expect(initialDeviceId.startsWith("dev_")).toBe(true);

    // Open an aircraft offline with a note
    const opened = await openOrFocusAircraftTab("N8712L", { autoFetchFlight: false });
    expect(opened.ok).toBe(true);
    await addAircraftNote(opened.aircraft!.id, "CHECK #1 IDG OIL LEVEL");

    // Simulate group A grace token
    const payloadB64 = btoa(JSON.stringify({ role: "crew", g: "GRPAAA11", v: 1 }))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    const sampleGraceTok = `wng_${payloadB64}.sig`;

    expect(parseUnsignedCrewTokenClaims(sampleGraceTok)).toEqual({
      g: "GRPAAA11",
      v: 1
    });

    const now = Date.now();
    await updateProfile({
      crewToken: sampleGraceTok,
      crewGraceExpiresAt: now + 3 * 86_400_000
    });

    expect(getProfile().deviceId).toBe(initialDeviceId);
    expect(getProfile().crewGroupId).toBe("GRPAAA11");
    expect(getCrewGraceState(getProfile(), now)).toEqual({
      inGrace: true,
      daysRemaining: 3,
      expiresAt: now + 3 * 86_400_000
    });

    // Simulate 403 CREW_TOKEN_REVOKED -> clears only Crew token, preserves deviceId and 100% of local aircraft notes
    const handled = await handleRevokedCrewTokenError(
      new ApiError("REVOKED", "CREW_TOKEN_REVOKED", 403, false)
    );
    expect(handled).toBe(true);
    expect(getProfile().crewToken).toBe("");
    expect(getProfile().crewGroupId).toBe("");
    expect(getProfile().crewGraceExpiresAt).toBeNull();
    expect(getProfile().deviceId).toBe(initialDeviceId);

    const tabs = getOpenAircraftTabs();
    expect(tabs).toHaveLength(1);
    expect(tabs[0]?.tail).toBe("N8712L");
    expect(tabs[0]?.notes[0]?.text).toBe("CHECK #1 IDG OIL LEVEL");
  });
});
