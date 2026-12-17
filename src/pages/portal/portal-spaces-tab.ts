import { renderQrToCanvas } from "@features/qr-sync/qr-encoder";
import { openCrewInviteQrModal } from "@features/qr-sync/qr-modals";
import { encodeCrewInviteQrPayload } from "@features/qr-sync/qr-payloads";
import {
  formatPortalUtcCompact,
  portalBtn,
  portalEl,
  portalField,
  portalInput,
  type PortalBootstrapResponse,
  type PortalSpaceDto
} from "@pages/portal/portal-types";
import { apiFetchJson } from "@shared/lib/http";
import { handlePortalAuthFailure } from "@shared/lib/portal-session";
import { downloadBlobWithTtl } from "@shared/ui/file-share";
import { openConfirmModal, showToast } from "@shared/ui/toast-modal";

function buildSpaceQrPayload(space: PortalSpaceDto): string {
  return space.crewToken
    ? encodeCrewInviteQrPayload(space.crewToken, "", space.groupId)
    : "";
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => {
    if (typeof canvas.toBlob !== "function") {
      resolve(null);
      return;
    }
    canvas.toBlob((b) => resolve(b), "image/png");
  });
}

async function exportHighResSpaceQrPng(
  space: PortalSpaceDto,
  mode: "download" | "clipboard"
): Promise<void> {
  const payload = buildSpaceQrPayload(space);
  if (!payload) {
    showToast("QR TOKEN UNAVAILABLE", "error");
    return;
  }
  const hiCanvas = document.createElement("canvas");
  renderQrToCanvas(payload, hiCanvas, 512);
  const blob = await canvasToPngBlob(hiCanvas);
  if (!blob) {
    showToast("QR PNG RENDER UNAVAILABLE", "error");
    return;
  }
  if (mode === "download") {
    const slug = space.label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    downloadBlobWithTtl(
      blob,
      `downlock-crew-qr-${slug || space.groupId.toLowerCase()}-rev${space.activeVersion}.png`
    );
    showToast("SAVED CREW QR PNG", "success");
    return;
  }
  if (
    typeof navigator !== "undefined" &&
    navigator.clipboard?.write &&
    typeof ClipboardItem !== "undefined"
  ) {
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      showToast("COPIED CREW QR IMAGE", "success");
      return;
    } catch {
      // Fallback below
    }
  }
  showToast("IMAGE CLIPBOARD BLOCKED — USE SAVE QR PNG", "info");
}

function printBwWallFlyer(
  flyerSheet: HTMLElement,
  orgName: string,
  space: PortalSpaceDto
): void {
  const payload = buildSpaceQrPayload(space);
  if (!payload) {
    showToast("QR TOKEN UNAVAILABLE", "error");
    return;
  }
  flyerSheet.textContent = "";
  const heading = portalEl("h1", undefined, `${orgName} — DOWNLOCK HUD CREW ACCESS`);
  const sub = portalEl(
    "h2",
    "slashed-nums",
    `${space.label} • REV #${space.activeVersion}`
  );
  const qrCanvas = document.createElement("canvas");
  renderQrToCanvas(payload, qrCanvas, 320);
  const steps = portalEl(
    "div",
    undefined,
    "1. OPEN DOWNLOCKHUD.APP  •  2. TAP CREW LOBBIES -> SCAN CREW QR"
  );
  const codeLine = portalEl(
    "div",
    "slashed-nums",
    `MANUAL BACKUP CODE: ${space.backupCode}`
  );
  flyerSheet.append(heading, sub, qrCanvas, steps, codeLine);

  document.body.classList.add("portal-printing-flyer");
  const cleanup = (): void => {
    document.body.classList.remove("portal-printing-flyer");
    window.removeEventListener("afterprint", cleanup);
  };
  window.addEventListener("afterprint", cleanup);
  try {
    if (typeof window.print === "function") {
      window.print();
    }
  } finally {
    setTimeout(cleanup, 600);
  }
}

export function renderPortalSpacesTab(params: {
  readonly host: HTMLElement;
  readonly flyerSheet: HTMLElement;
  readonly boot: PortalBootstrapResponse;
  readonly onReload: () => void;
  readonly onSessionExpired: () => void;
}): void {
  const { host, flyerSheet, boot, onReload, onSessionExpired } = params;
  host.textContent = "";
  const isLockedHold = boot.org.billingHold;

  if (boot.spaces.length === 0) {
    host.appendChild(
      portalEl(
        "div",
        "portal-card",
        "NO STATION CREW SPACES ASSIGNED TO YOUR PORTAL ACCOUNT."
      )
    );
  } else {
    const grid = portalEl("div", "portal-grid-cards", undefined, "portal-spaces-grid");
    for (const sp of boot.spaces) {
      const card = portalEl("div", "portal-card");
      card.dataset.spaceId = sp.groupId;

      const head = portalEl("div", "portal-card-head");
      head.appendChild(
        portalEl("h3", "portal-card-title", `${sp.label} (${sp.groupId})`)
      );

      const pillWrap = portalEl("div", "portal-actions-row");
      if (sp.freezeNewScans) {
        pillWrap.appendChild(portalEl("span", "portal-pill-frozen", "NEW SCANS BLOCKED"));
      } else if (sp.graceVersion && sp.graceExpiresAt && sp.graceExpiresAt > Date.now()) {
        pillWrap.appendChild(
          portalEl(
            "span",
            "portal-pill-grace slashed-nums",
            `7D GRACE (REV #${sp.graceVersion})`
          )
        );
      } else {
        pillWrap.appendChild(portalEl("span", "portal-pill-nominal", sp.status));
      }
      head.appendChild(pillWrap);

      const topRow = portalEl("div", "portal-space-top");
      const qrBox = portalEl("div", "portal-qr-frame");
      const canvas = document.createElement("canvas");
      const qrPayload = buildSpaceQrPayload(sp);
      if (qrPayload) {
        renderQrToCanvas(qrPayload, canvas, 140);
        canvas.style.cursor = "pointer";
        canvas.addEventListener("click", () => {
          if (sp.crewToken) {
            openCrewInviteQrModal(sp.crewToken, "", {
              revNumber: sp.activeVersion,
              backupCode: sp.backupCode,
              groupId: sp.groupId
            });
          }
        });
      }
      qrBox.appendChild(canvas);

      const stats = portalEl("div", "portal-stat-row slashed-nums");
      const mkCell = (lbl: string, val: string): HTMLElement => {
        const c = portalEl("div", "portal-stat-cell");
        c.append(
          portalEl("div", "portal-stat-label", lbl),
          portalEl("div", "portal-stat-val", val)
        );
        return c;
      };
      stats.append(
        mkCell("ACTIVE REV", `REV #${sp.activeVersion}`),
        mkCell(
          "ACTIVE (30D)",
          sp.headcountLimit > 0
            ? `${sp.activeDevices30d} / ${sp.headcountLimit}`
            : `${sp.activeDevices30d} / UNLIMITED`
        ),
        mkCell("ROTATIONS (24H)", `${sp.rotationsLast24h} / 3`),
        mkCell("LAST ROTATED", formatPortalUtcCompact(sp.rotatedAt))
      );
      topRow.append(qrBox, stats);

      const codeRow = portalEl("div", "portal-list-row slashed-nums");
      codeRow.append(
        portalEl("span", undefined, `BACKUP CODE: ${sp.backupCode}`),
        portalBtn("COPY CODE", "btn-secondary btn-xs", () => {
          if (navigator.clipboard?.writeText) {
            void navigator.clipboard
              .writeText(sp.backupCode)
              .then(() => showToast("BACKUP CODE COPIED", "success"))
              .catch(() => showToast("CLIPBOARD UNAVAILABLE", "error"));
          }
        })
      );

      const shareActions = portalEl("div", "portal-actions-row");
      const printBtn = portalBtn("PRINT WALL FLYER", "btn-secondary btn-xs", () =>
        printBwWallFlyer(flyerSheet, boot.org.name, sp)
      );
      printBtn.dataset.action = "print-flyer";
      const copyQrBtn = portalBtn("COPY QR IMAGE", "btn-secondary btn-xs", () => {
        void exportHighResSpaceQrPng(sp, "clipboard");
      });
      copyQrBtn.dataset.action = "copy-qr";
      const savePngBtn = portalBtn("SAVE QR PNG", "btn-secondary btn-xs", () => {
        void exportHighResSpaceQrPng(sp, "download");
      });
      savePngBtn.dataset.action = "save-png";
      shareActions.append(printBtn, copyQrBtn, savePngBtn);

      const secActions = portalEl("div", "portal-actions-row");
      const rotateGraceBtn = portalBtn("ROTATE (7-DAY GRACE)", "btn-primary", () => {
        rotateGraceBtn.disabled = true;
        void apiFetchJson(`/api/portal/spaces/${sp.groupId}/rotate`, {
          method: "POST",
          auth: "portal",
          body: { graceDays: 7 },
          diagnosticScope: "PORTAL_SPACE_ROTATE"
        })
          .then(() => {
            showToast(`ROTATED ${sp.label} WITH 7-DAY GRACE`, "success");
            onReload();
          })
          .catch((err: unknown) => {
            rotateGraceBtn.disabled = false;
            if (handlePortalAuthFailure(err)) {
              onSessionExpired();
              return;
            }
            showToast(err instanceof Error ? err.message : "ROTATION FAILED", "error");
          });
      });
      rotateGraceBtn.dataset.action = "rotate-grace";
      rotateGraceBtn.disabled = isLockedHold;

      const freezeBtn = portalBtn(
        sp.freezeNewScans ? "UNBLOCK NEW SCANS" : "BLOCK NEW SCANS",
        "btn-secondary",
        () => {
          freezeBtn.disabled = true;
          const nextFrozen = !sp.freezeNewScans;
          void apiFetchJson(`/api/portal/spaces/${sp.groupId}/freeze`, {
            method: "PUT",
            auth: "portal",
            body: { frozen: nextFrozen },
            diagnosticScope: "PORTAL_SPACE_FREEZE"
          })
            .then(() => {
              showToast(
                nextFrozen ? "NEW QR SCANS BLOCKED" : "NEW QR SCANS ENABLED",
                "success"
              );
              onReload();
            })
            .catch((err: unknown) => {
              freezeBtn.disabled = false;
              if (handlePortalAuthFailure(err)) {
                onSessionExpired();
                return;
              }
              showToast(err instanceof Error ? err.message : "FREEZE UPDATE FAILED", "error");
            });
        }
      );
      freezeBtn.dataset.action = "toggle-freeze";
      freezeBtn.disabled = isLockedHold;

      const kill0dBtn = portalBtn("EMERGENCY 0-DAY KILL", "btn-danger-sm", () => {
        void openConfirmModal({
          message: `IMMEDIATELY REVOKE ALL PREVIOUS WALL QRs FOR ${sp.label}? ACTIVE MECHANICS ON OLD REVISIONS MUST SCAN THE NEW QR.`,
          confirmLabel: "0-DAY KILL QR",
          cancelLabel: "CANCEL",
          tone: "danger"
        }).then((confirmed) => {
          if (!confirmed) return;
          kill0dBtn.disabled = true;
          void apiFetchJson(`/api/portal/spaces/${sp.groupId}/rotate`, {
            method: "POST",
            auth: "portal",
            body: { graceDays: 0 },
            diagnosticScope: "PORTAL_SPACE_KILL_0D"
          })
            .then(() => {
              showToast(`0-DAY KILL EXECUTED FOR ${sp.label}`, "success");
              onReload();
            })
            .catch((err: unknown) => {
              kill0dBtn.disabled = false;
              if (handlePortalAuthFailure(err)) {
                onSessionExpired();
                return;
              }
              showToast(err instanceof Error ? err.message : "0-DAY KILL FAILED", "error");
            });
        });
      });
      kill0dBtn.dataset.action = "kill-0day";
      kill0dBtn.disabled = isLockedHold;

      secActions.append(rotateGraceBtn, freezeBtn, kill0dBtn);
      card.append(head, topRow, codeRow, shareActions, secActions);
      grid.appendChild(card);
    }
    host.appendChild(grid);
  }

  // ORG_ADMIN-only SEND TEMPLATE editor
  if (boot.user.role === "ORG_ADMIN") {
    const tplCard = portalEl("div", "portal-card", undefined, "portal-send-template-card");
    tplCard.append(
      portalEl("h3", "portal-card-title", "ROTATION ROLLOUT SEND TEMPLATE"),
      portalEl(
        "div",
        "portal-meta-note",
        "TOKENS: {{REV}}, {{APP_URL}}, {{BACKUP_CODE}}, {{GRACE_DAYS}}, {{GRACE_DEADLINE}}"
      )
    );
    const subjIn = portalInput("inp-portal-tpl-subject", 200, "SUBJECT");
    subjIn.value = boot.org.sendTemplate.subject;
    const bodyArea = portalEl("textarea", undefined, undefined, "inp-portal-tpl-body");
    bodyArea.rows = 4;
    bodyArea.maxLength = 4000;
    bodyArea.value = boot.org.sendTemplate.body;

    const saveTplBtn = portalBtn(
      "SAVE SEND TEMPLATE",
      "btn-primary",
      () => {
        saveTplBtn.disabled = true;
        void apiFetchJson("/api/portal/send-template", {
          method: "PUT",
          auth: "portal",
          body: {
            subject: subjIn.value.trim(),
            body: bodyArea.value.trim()
          },
          diagnosticScope: "PORTAL_SEND_TEMPLATE"
        })
          .then(() => {
            showToast("SEND TEMPLATE SAVED", "success");
            onReload();
          })
          .catch((err: unknown) => {
            saveTplBtn.disabled = false;
            if (handlePortalAuthFailure(err)) {
              onSessionExpired();
              return;
            }
            showToast(err instanceof Error ? err.message : "SAVE FAILED", "error");
          });
      },
      "btn-portal-save-template"
    );
    saveTplBtn.disabled = isLockedHold;

    tplCard.append(
      portalField("TEMPLATE SUBJECT", subjIn),
      portalField("TEMPLATE BODY", bodyArea),
      saveTplBtn
    );
    host.appendChild(tplCard);
  }
}
