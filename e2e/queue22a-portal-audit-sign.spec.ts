import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import {
  expect,
  installTypedWorkerApiMocks,
  test,
  waitForServiceWorkerController
} from "./helpers/q24-api-mocks";

function toBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function buildMinimalPdfBuffer(text: string): Buffer {
  const stream = `BT /F1 18 Tf 48 520 Td (${text}) Tj ET`;
  const objs = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [4 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    "4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 540 660] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>\nendobj\n",
    `5 0 obj\n<< /Length ${Buffer.byteLength(stream, "utf8")} >>\nstream\n${stream}\nendstream\nendobj\n`
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const o of objs) {
    offsets.push(Buffer.byteLength(pdf, "utf8"));
    pdf += o;
  }
  const xref = Buffer.byteLength(pdf, "utf8");
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++)
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  return Buffer.from(
    `${pdf}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`,
    "utf8"
  );
}

test.describe("Queue #22A — Delegated Airline Admin Portal (/#portal), Hash-Only ECDSA P-256 Signing & Airplane-Mode iPad Verification", () => {
  test("verifies 0 portal-*/desktop-* SW precache leaks, Owner org provisioning, /#portal invite+TOTP & RBAC across DARK|LIGHT|STEALTH, same-tab /#studio hash-only ECDSA signing, and 100% offline iPad Airplane-Mode verification", async ({
    browser
  }) => {
    const keyPair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
      "sign",
      "verify"
    ])) as CryptoKeyPair;
    const spkiB64 = toBase64Url(
      new Uint8Array(await crypto.subtle.exportKey("spki", keyPair.publicKey))
    );
    const keyId = "KEY_SWA22A01";
    const orgId = "ORG_SWA22A01";
    const createdAt = Date.UTC(2026, 11, 17, 10, 0, 0);

    let spaceRev = 1;
    let spaceFrozen = false;
    let rotations24h = 0;
    const packReleasePolicy = "STRICT_QA_AUDIT" as const;
    let orgProvisioned = false;
    const singleUseInviteToken = "inv_q22a_single_use_88412_swa_techops";
    let inviteBurned = false;
    const auditSignBodies: Array<Record<string, unknown>> = [];
    const auditEvents: Array<Record<string, unknown>> = [];

    const buildOrgDto = () => ({
      orgId,
      name: "SOUTHWEST TECHOPS",
      status: "ACTIVE" as const,
      packReleasePolicy,
      billingHold: false,
      sendTemplate: {
        subject: "DOWNLOCK HUD — CREW ACCESS QR UPDATE (REV {{REV}})",
        body: "SCAN ATTACHED WALL QR OR ENTER {{BACKUP_CODE}}",
        updatedAt: createdAt
      },
      spaceIds: ["GRP_KDAL_LINE"],
      trust: {
        orgId,
        orgName: "SOUTHWEST TECHOPS",
        packReleasePolicy,
        activeKey: { keyId, publicKeySpkiB64: spkiB64, createdAt },
        retiredKeys: []
      },
      createdAt,
      updatedAt: createdAt
    });

    const portalUser = {
      userId: "USR_MVANCE01",
      orgId,
      email: "qa.lead@wnco.com",
      role: "ORG_ADMIN" as const,
      status: "ACTIVE" as const,
      displayName: "M. VANCE",
      employeeNumber: "88412",
      authProvider: "password_totp" as const,
      assignedSpaceIds: [] as string[],
      sessionVersion: 1
    };

    const attachBackendRoutes = async (targetPage: Page) => {
      await installTypedWorkerApiMocks(targetPage);
      const jsonOk = (data: unknown, status = 200) => ({
        status,
        contentType: "application/json",
        body: JSON.stringify(data)
      });

      await targetPage.route("**/api/admin/**", async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        if (url.pathname === "/api/admin/login") {
          await route.fulfill(
            jsonOk({ ok: true, adminToken: "dl_owner_admin_22a", email: "swamechwn@gmail.com" })
          );
          return;
        }
        if (url.pathname === "/api/admin/summary") {
          await route.fulfill(jsonOk({ openFeedback: 0, unsubmittedCosts: 0 }));
          return;
        }
        if (url.pathname === "/api/admin/orgs" && req.method() === "GET") {
          await route.fulfill(
            jsonOk({
              orgs: orgProvisioned ? [{ org: buildOrgDto(), users: [portalUser] }] : [],
              groups: [
                {
                  groupId: "GRP_KDAL_LINE",
                  isDefault: false,
                  label: "SWA KDAL LINE",
                  notes: "",
                  contacts: [],
                  activeVersion: spaceRev,
                  graceVersion: null,
                  graceExpiresAt: null,
                  graceDays: 7,
                  rotatedAt: createdAt,
                  backupCode: "DL-8841K-7370X",
                  headcountLimit: 250,
                  blockOverLimit: true,
                  activeDevices30d: 42,
                  status: "ACTIVE",
                  crewToken: "dl_eyJyb2xlIjoiY3JldyIsImciOiJHUlBfS0RBTF9MSU5FIn0.sig"
                }
              ]
            })
          );
          return;
        }
        if (url.pathname === "/api/admin/orgs" && req.method() === "POST") {
          orgProvisioned = true;
          auditEvents.unshift({
            eventId: "AUD_01",
            orgId,
            actorId: "OWNER",
            actorEmail: "swamechwn@gmail.com",
            actorRole: "OWNER",
            action: "ORG_PROVISIONED",
            targetId: orgId,
            meta: { name: "SOUTHWEST TECHOPS" },
            createdAt: Date.now()
          });
          const origin = new URL(req.url()).origin;
          await route.fulfill(
            jsonOk({
              ok: true,
              org: buildOrgDto(),
              users: [portalUser],
              inviteToken: singleUseInviteToken,
              inviteUrl: `${origin}/#portal?invite=${singleUseInviteToken}`,
              emailDelivered: true
            })
          );
          return;
        }
        if (url.pathname === "/api/admin/crew-groups" && req.method() === "GET") {
          await route.fulfill(jsonOk({ groups: [] }));
          return;
        }
        await route.fulfill(
          jsonOk({ items: [], nextCursor: null, summary: { total: 0, openCount: 0 } })
        );
      });

      await targetPage.route("**/api/portal/**", async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        const path = url.pathname;

        if (path === "/api/portal/invite/inspect" && req.method() === "POST") {
          const body = (req.postDataJSON() ?? {}) as { inviteToken?: string };
          if (inviteBurned || body.inviteToken !== singleUseInviteToken) {
            await route.fulfill(jsonOk({ error: "INVITE BURNED", code: "INVITE_INVALID" }, 403));
            return;
          }
          await route.fulfill(
            jsonOk({
              ok: true,
              user: { ...portalUser, status: "INVITED" },
              orgName: "SOUTHWEST TECHOPS",
              totpSecretBase32: "JBSWY3DPEHPK3PXP",
              otpauthUri:
                "otpauth://totp/DownLock%20HUD:qa.lead%40wnco.com?secret=JBSWY3DPEHPK3PXP&issuer=DownLock%20HUD%20Portal"
            })
          );
          return;
        }

        if (path === "/api/portal/invite/accept" && req.method() === "POST") {
          inviteBurned = true;
          auditEvents.unshift({
            eventId: "AUD_02",
            orgId,
            actorId: portalUser.userId,
            actorEmail: portalUser.email,
            actorRole: portalUser.role,
            action: "INVITE_ACCEPTED",
            targetId: portalUser.userId,
            meta: {},
            createdAt: Date.now()
          });
          await route.fulfill(
            jsonOk({
              ok: true,
              portalToken: "dl_portal_volatile_jwt_22a",
              expiresAt: Date.now() + 4 * 3_600_000,
              user: portalUser,
              org: buildOrgDto()
            })
          );
          return;
        }

        if (req.headers()["x-downlock-portal-token"] !== "dl_portal_volatile_jwt_22a") {
          await route.fulfill(jsonOk({ error: "UNAUTHORIZED", code: "PORTAL_TOKEN_MISSING" }, 401));
          return;
        }

        if (path === "/api/portal/bootstrap" && req.method() === "GET") {
          await route.fulfill(
            jsonOk({
              ok: true,
              org: buildOrgDto(),
              user: portalUser,
              spaces: [
                {
                  groupId: "GRP_KDAL_LINE",
                  label: "SWA KDAL LINE",
                  notes: "",
                  activeVersion: spaceRev,
                  graceVersion: spaceRev > 1 ? spaceRev - 1 : null,
                  graceExpiresAt: spaceRev > 1 ? Date.now() + 7 * 86_400_000 : null,
                  graceDays: 7,
                  rotatedAt: Date.now(),
                  backupCode: "DL-8841K-7370X",
                  headcountLimit: 250,
                  activeDevices30d: 42,
                  status: "ACTIVE",
                  freezeNewScans: spaceFrozen,
                  rotationsLast24h: rotations24h,
                  crewToken: "dl_eyJyb2xlIjoiY3JldyIsImciOiJHUlBfS0RBTF9MSU5FIn0.sig"
                }
              ],
              team: [portalUser]
            })
          );
          return;
        }

        if (path === "/api/portal/spaces/GRP_KDAL_LINE/rotate" && req.method() === "POST") {
          spaceRev += 1;
          rotations24h += 1;
          auditEvents.unshift({
            eventId: `AUD_ROT_${spaceRev}`,
            orgId,
            actorId: portalUser.userId,
            actorEmail: portalUser.email,
            actorRole: portalUser.role,
            action: "SPACE_ROTATED_GRACE",
            targetId: "GRP_KDAL_LINE",
            meta: { activeVersion: spaceRev },
            createdAt: Date.now()
          });
          await route.fulfill(jsonOk({ ok: true, emailDelivered: false }));
          return;
        }

        if (path === "/api/portal/spaces/GRP_KDAL_LINE/freeze" && req.method() === "PUT") {
          const b = (req.postDataJSON() ?? {}) as { frozen?: boolean };
          spaceFrozen = Boolean(b.frozen);
          await route.fulfill(jsonOk({ ok: true, emailDelivered: true }));
          return;
        }

        if (path === "/api/portal/audit-log" && req.method() === "GET") {
          const isCsv = url.searchParams.get("format") === "csv";
          await route.fulfill(
            jsonOk({
              ok: true,
              events: auditEvents,
              ...(isCsv
                ? {
                    csv: `EVENT_ID,ACTOR_EMAIL,ACTION\r\nAUD_01,${portalUser.email},PACK_AUDIT_SIGNED`
                  }
                : {})
            })
          );
          return;
        }

        if (path === "/api/portal/audit-sign" && req.method() === "POST") {
          const body = (req.postDataJSON() ?? {}) as {
            packId: string;
            version: string;
            canonicalSha256: string;
            verdict: string;
            findingsSummary?: string;
          };
          auditSignBodies.push(body);
          const msgBytes = new TextEncoder().encode(
            JSON.stringify({
              domain: "downlock_pack_org_sig_v1",
              orgId,
              keyId,
              packId: body.packId.trim(),
              version: body.version.trim(),
              canonicalSha256: body.canonicalSha256.trim().toLowerCase()
            })
          );
          const sigBuf = await crypto.subtle.sign(
            { name: "ECDSA", hash: "SHA-256" },
            keyPair.privateKey,
            msgBytes
          );
          await route.fulfill(
            jsonOk({
              ok: true,
              orgId,
              orgName: "SOUTHWEST TECHOPS",
              keyId,
              algorithm: "ECDSA-P256-SHA256",
              signature: toBase64Url(new Uint8Array(sigBuf)),
              signedAt: new Date().toISOString(),
              auditedBy: "M. VANCE • EMP #88412",
              employeeNumber: "88412"
            })
          );
          return;
        }

        await route.fulfill(jsonOk({ ok: true }));
      });
    };

    // 1. Desktop Fine-Pointer Context: Verify SW precache isolation, Owner /#admin org creation, /#portal invite+TOTP, RBAC/QR ops, and same-tab /#studio hash-only signing
    const desktopCtx = await browser.newContext({
      viewport: { width: 1280, height: 760 },
      hasTouch: false,
      isMobile: false
    });
    const page = await desktopCtx.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    await attachBackendRoutes(page);

    await page.goto("/");
    await waitForServiceWorkerController(page);

    // Prove 0 portal-* and 0 desktop-* URLs in /sw.js and index.html
    const isolationReport = await page.evaluate(async () => {
      const swText = await (await fetch("/sw.js")).text();
      const htmlText = await (await fetch("/")).text();
      return {
        swHasPortal: swText.includes("/assets/portal-"),
        swHasDesktop: swText.includes("/assets/desktop-"),
        htmlHasPortal: htmlText.includes("portal-"),
        htmlHasDesktop: htmlText.includes("desktop-")
      };
    });
    expect(isolationReport).toEqual({
      swHasPortal: false,
      swHasDesktop: false,
      htmlHasPortal: false,
      htmlHasDesktop: false
    });

    // Unlock mechanic profile briefly to open Owner /#admin via 5-tap version footer and provision Org
    await page.fill("#prof-last-name", "kowalski");
    await page.fill("#prof-first-initial", "m");
    await page.fill("#prof-station", "kdal");
    await page.getByRole("button", { name: "737-800", exact: true }).click();

    const footerBtn = page.locator(".profile-version-footer");
    await footerBtn.scrollIntoViewIfNeeded();
    for (let i = 0; i < 5; i++) await footerBtn.click();
    const unlockModal = page.locator(".modal-box", { hasText: "OWNER ADMIN UNLOCK (3FA)" });
    await expect(unlockModal).toBeVisible();
    await unlockModal.locator('input[type="email"]').fill("swamechwn@gmail.com");
    await unlockModal.locator('input[type="password"]').fill("StrongLastPass!2026");
    await unlockModal.locator('input[placeholder="000000"]').fill("123456");
    await unlockModal.getByRole("button", { name: "VERIFY & UNLOCK" }).click();

    await page.click("#admin-tab-crew");
    await page.click("#btn-admin-mode-orgs");
    await page.click("#btn-admin-create-org");
    await page.fill("#inp-admin-org-name", "Southwest TechOps");
    await page.click('#admin-org-space-checkboxes [data-space-id="GRP_KDAL_LINE"]');
    await page.fill("#inp-admin-org-init-email", "qa.lead@wnco.com");
    await page.fill("#inp-admin-org-init-name", "M. Vance");
    await page.fill("#inp-admin-org-init-emp", "88412");
    await page.click("#btn-admin-org-submit");

    await expect(page.locator("#admin-org-invite-url")).toBeVisible();
    const inviteUrl = await page.locator("#admin-org-invite-url").inputValue();
    expect(inviteUrl).toContain(`/#portal?invite=${singleUseInviteToken}`);
    await page.click("#btn-close-admin-org-invite");

    // 2. Open fresh clean context (NO mechanic PROFILE unlocked!) directly at /#portal?invite=...
    const portalCtx = await browser.newContext({
      viewport: { width: 1280, height: 760 },
      hasTouch: false,
      isMobile: false
    });
    const portalPage = await portalCtx.newPage();
    portalPage.on("pageerror", (e) => pageErrors.push(e.message));
    await attachBackendRoutes(portalPage);

    await portalPage.goto(inviteUrl);
    await expect(portalPage.locator("#portal-root")).toBeVisible();
    await expect(portalPage.locator("#portal-invite-summary")).toContainText(
      "SOUTHWEST TECHOPS • QA.LEAD@WNCO.COM • ROLE: ORG_ADMIN"
    );
    await expect(portalPage.locator("#portal-invite-totp-qr")).toBeVisible();
    await expect(portalPage.locator("#portal-invite-totp-secret")).toHaveValue("JBSWY3DPEHPK3PXP");

    await portalPage.fill("#inp-portal-accept-password", "AirlineAdminPass!2026");
    await portalPage.fill("#inp-portal-accept-totp", "654321");
    await portalPage.click("#btn-portal-accept-submit");

    // Activated: hash scrubbed to #portal, volatile-RAM session only (0 storage tokens!)
    await expect(portalPage.locator("#portal-session-badge")).toContainText(
      "SOUTHWEST TECHOPS • ORG_ADMIN"
    );
    expect(new URL(portalPage.url()).hash).toBe("#portal");
    const storageDump = await portalPage.evaluate(() => ({
      ls: JSON.stringify(localStorage),
      ss: JSON.stringify(sessionStorage)
    }));
    expect(storageDump.ls).not.toContain("dl_portal");
    expect(storageDump.ss).not.toContain("dl_portal");

    // Verify DARK | LIGHT | STEALTH theme switching & 0 horizontal overflow across all 4 Viewport Matrix Tiers on /#portal
    for (const vp of [
      { width: 384, height: 744 },
      { width: 598, height: 603 },
      { width: 747, height: 384 },
      { width: 1191, height: 607 },
      { width: 1280, height: 760 }
    ]) {
      await portalPage.setViewportSize(vp);
      for (const theme of ["light", "stealth", "dark"] as const) {
        await portalPage.click(`#btn-portal-theme-${theme}`);
        await expect(portalPage.locator("html")).toHaveAttribute("data-theme", theme);
        const overflow = await portalPage.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth
        );
        expect(
          overflow,
          `/#portal overflow at ${vp.width}x${vp.height} ${theme}`
        ).toBeLessThanOrEqual(1);
      }
    }

    const spaceCard = portalPage.locator('[data-space-id="GRP_KDAL_LINE"]');
    await expect(spaceCard).toContainText("REV #1");
    await expect(spaceCard).toContainText("42 / 250");
    await spaceCard.locator('[data-action="rotate-grace"]').click();
    await expect(spaceCard).toContainText("REV #2");
    await spaceCard.locator('[data-action="toggle-freeze"]').click();
    await expect(spaceCard).toContainText("NEW SCANS BLOCKED");

    await portalPage.click("#btn-portal-tab-team");
    await expect(portalPage.locator("#portal-two-admin-banner")).toBeVisible();
    await portalPage.click("#btn-portal-tab-audit");
    await expect(portalPage.locator("#portal-audit-events-list")).toContainText(
      "SPACE_ROTATED_GRACE"
    );
    await portalPage.click("#btn-portal-tab-governance");
    await expect(portalPage.locator("#portal-active-key-id")).toContainText(keyId);
    await portalPage.click("#btn-portal-open-studio");

    // 3. Inside /#studio in same tab: compile Master Pack + COMPLETE AUDIT with hash-only ECDSA P-256 signing!
    await expect(portalPage.locator("#studio-root")).toBeVisible();
    await portalPage.click("#btn-studio-start-new");
    await portalPage.fill("#inp-studio-profile-pack-name", "swa techops 737");
    await portalPage.fill("#inp-studio-profile-pack-id", "swa-techops-737");
    await portalPage.locator("#inp-studio-profile-pack-id").dispatchEvent("change");
    await portalPage
      .locator("#studio-company-fleets-section")
      .getByRole("button", { name: "737-800", exact: true })
      .click();

    await portalPage.click("#btn-studio-tab-documents");
    const pdfFc = portalPage.waitForEvent("filechooser");
    await portalPage.click("#btn-studio-add-doc-file");
    await (
      await pdfFc
    ).setFiles({
      name: "swa-hyd-29.pdf",
      mimeType: "application/pdf",
      buffer: buildMinimalPdfBuffer("SWA B737 HYD ISOLATION CARD")
    });
    await portalPage.fill("#inp-studio-doc-title", "SWA B737 HYD ISOLATION");
    await portalPage.selectOption("#sel-studio-doc-ata", "29 HYD");

    await portalPage.click("#btn-studio-tab-package");
    await portalPage.fill("#inp-studio-pack-version", "1.0");
    await portalPage.fill("#inp-studio-release-notes", "Signed Q22A airline release.");
    const unsignedDl = portalPage.waitForEvent("download");
    await portalPage.click("#btn-studio-download-zip");
    const unsignedZipBuffer = await readFile((await (await unsignedDl).path())!);

    await portalPage.click("#btn-studio-proceed-to-audit");
    const queueCount = await portalPage
      .locator("#studio-review-queue-list .studio-review-queue-row")
      .count();
    for (let i = 0; i < queueCount; i++) {
      await portalPage.locator("#studio-review-queue-list .studio-review-queue-row").nth(i).click();
      const markBtn = portalPage.locator("#btn-studio-review-inspector-mark");
      if ((await markBtn.textContent()) === "MARK REVIEWED") {
        await markBtn.click();
      }
    }

    await portalPage.click("#btn-studio-complete-audit");
    await expect(portalPage.locator("#studio-audit-portal-status")).toContainText(
      `ORG ECDSA SIGNING ACTIVE • SOUTHWEST TECHOPS (${keyId}) • HASH-ONLY`
    );
    await expect(portalPage.locator("#inp-studio-audit-by")).toHaveValue("M. VANCE • EMP #88412");
    await portalPage.click("#btn-studio-audit-result-pass");
    await portalPage.fill("#inp-studio-audit-findings", "QA verified ATA 29 PDF.");

    const signedDl = portalPage.waitForEvent("download");
    await portalPage.click("#btn-studio-audit-submit");
    const signedZipBuffer = await readFile((await (await signedDl).path())!);

    // Prove hash-only /api/portal/audit-sign transmitted STRICTLY metadata + 64-hex SHA-256 (0 .ZIP bytes!)
    expect(auditSignBodies.length).toBe(1);
    expect(Object.keys(auditSignBodies[0]!).sort()).toEqual([
      "canonicalSha256",
      "findingsSummary",
      "packId",
      "verdict",
      "version"
    ]);
    expect(String(auditSignBodies[0]!.canonicalSha256)).toMatch(/^[0-9a-f]{64}$/);
    await portalCtx.close();
    await desktopCtx.close();

    // 4. Mechanic iPad (834x1194 coarse touch): Unlock Org Crew Comms online -> Airplane Mode -> 100% Offline ECDSA Verification!
    const ipadCtx = await browser.newContext({
      viewport: { width: 834, height: 1194 },
      hasTouch: true,
      isMobile: true
    });
    const ipadPage = await ipadCtx.newPage();
    ipadPage.on("pageerror", (e) => pageErrors.push(e.message));
    await installTypedWorkerApiMocks(ipadPage);
    await ipadPage.route("**/api/crew/unlock", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          crewToken: "dl_crew_session_ipad_01",
          inviteToken: "dl_crew_invite_ipad_01",
          groupId: "GRP_KDAL_LINE",
          version: 2,
          isGrace: false,
          graceExpiresAt: null,
          orgTrust: buildOrgDto().trust
        })
      });
    });

    await ipadPage.goto("/");
    await waitForServiceWorkerController(ipadPage);
    await ipadPage.fill("#prof-last-name", "ramirez");
    await ipadPage.fill("#prof-first-initial", "c");
    await ipadPage.fill("#prof-station", "kdal");
    await ipadPage.getByRole("button", { name: "737-800", exact: true }).click();

    await ipadPage.click("#rail-btn-lobbies");
    await ipadPage.fill("#inp-lobbies-backup-code", "DL-8841K-7370X");
    await ipadPage.click("#btn-lobbies-unlock-code");
    await expect(ipadPage.locator("#inp-lobbies-backup-code")).toBeHidden();

    // Pre-open LIBRARY once online/SW-controlled, then switch iPad into AIRPLANE MODE (100% offline!)
    await ipadCtx.setOffline(true);
    await ipadPage.click("#rail-btn-library");
    await expect(ipadPage.locator("#btn-lib-zip-backup")).toBeVisible();

    const importZipViaLibrary = async (name: string, buffer: Buffer) => {
      await ipadPage.click("#btn-lib-zip-backup");
      const fc = ipadPage.waitForEvent("filechooser");
      await ipadPage.click("#btn-lib-import-zip");
      await (await fc).setFiles({ name, mimeType: "application/zip", buffer });
    };

    // (a) Unsigned draft .ZIP is HARD-BLOCKED offline under STRICT_QA_AUDIT
    await importZipViaLibrary("unsigned-draft.zip", unsignedZipBuffer);
    await expect(ipadPage.locator("#downlock-toast")).toContainText(
      "ORG POLICY REQUIRES SIGNED QA AUDIT APPROVAL"
    );

    // (b) Tampered signed .ZIP is HARD-BLOCKED offline
    const entries = unzipSync(new Uint8Array(signedZipBuffer));
    const badManifest = JSON.parse(strFromU8(entries["manifest.json"]!)) as Record<string, unknown>;
    badManifest.packName = "TAMPERED RAMP PACK";
    const tamperedSignedBuf = Buffer.from(
      zipSync({ ...entries, "manifest.json": strToU8(JSON.stringify(badManifest)) })
    );
    await importZipViaLibrary("tampered-signed.zip", tamperedSignedBuf);
    await expect(ipadPage.locator("#downlock-toast")).toContainText("MODIFIED AFTER QA AUDIT");

    // (c) Valid Org-signed .ZIP verifies 100% offline via Web Crypto ECDSA P-256 and installs cleanly!
    await importZipViaLibrary("swa-techops-737-v1.0.zip", signedZipBuffer);
    const previewModal = ipadPage.locator('[data-modal-id="company-pack-preview-modal"]');
    await expect(previewModal).toBeVisible();
    await expect(ipadPage.locator("#company-pack-preview-org-trust")).toHaveText(
      `ORG QA SIGNATURE VERIFIED • SOUTHWEST TECHOPS (${keyId})`
    );
    await expect(previewModal).not.toContainText("VANCE");
    for (const sel of ["#btn-company-pack-cancel", "#btn-company-pack-install"]) {
      const box = await ipadPage.locator(sel).boundingBox();
      expect(box!.width).toBeGreaterThanOrEqual(43.5);
      expect(box!.height).toBeGreaterThanOrEqual(43.5);
    }
    await ipadPage.click("#btn-company-pack-install");
    await expect(ipadPage.locator("#company-pack-complete-banner")).toBeVisible();
    await ipadPage.click("#btn-company-pack-done");

    expect(pageErrors).toEqual([]);
    await ipadCtx.close();
  });
});
