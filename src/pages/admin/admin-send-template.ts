import { renderQrToCanvas } from "@features/qr-sync/qr-encoder";
import {
  canCopyQrImageToClipboard,
  copyQrCanvasImage,
  downloadQrCanvasPng,
  qrCanvasToPngFile
} from "@features/qr-sync/qr-modals";
import { encodeCrewInviteQrPayload } from "@features/qr-sync/qr-payloads";
import { handleAdminAuthFailure } from "@pages/admin/admin-auth";
import { apiFetchJson } from "@shared/lib/http";
import { shareOrDownloadGeneratedFile } from "@shared/ui/file-share";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";
import {
  appendAtomicCommaList,
  setTwoDisplayHeading
} from "@shared/ui/two-display-text";

export type AdminCrewGroupStatus = "ACTIVE" | "SUSPENDED" | "ARCHIVED";

export interface AdminCrewGroupItem {
  readonly groupId: string;
  readonly isDefault: boolean;
  readonly label: string;
  readonly notes: string;
  readonly contacts: readonly string[];
  readonly activeVersion: number;
  readonly graceVersion: number | null;
  readonly graceExpiresAt: number | null;
  readonly graceDays: number;
  readonly rotatedAt: number;
  readonly backupCode: string;
  readonly headcountLimit: number;
  readonly blockOverLimit: boolean;
  readonly activeDevices30d: number;
  readonly status: AdminCrewGroupStatus;
  readonly crewToken: string;
}

export interface AdminSendTemplateDto {
  readonly subject: string;
  readonly body: string;
  readonly updatedAt?: number;
}

const FALLBACK_TEMPLATE: AdminSendTemplateDto = {
  subject: "DOWNLOCK HUD — CREW ACCESS QR UPDATE (REV {{REV}})",
  body: [
    "CREW ACCESS HAS BEEN UPDATED TO REV {{REV}}.",
    "",
    "1. OPEN {{APP_URL}} -> CREW LOBBIES",
    "2. TAP SCAN CREW QR TO SCAN THE ATTACHED QR CODE (OR ENTER BACKUP CODE: {{BACKUP_CODE}})",
    "3. PREVIOUS QR ACCESS REMAINS ACTIVE FOR {{GRACE_DAYS}} DAYS (UNTIL {{GRACE_DEADLINE}})."
  ].join("\n")
};

export function resolveCurrentAppOrigin(): string {
  if (typeof window !== "undefined") {
    const host = window.location.hostname.toLowerCase();
    if (host === "staging.downlockhud.app") return "https://staging.downlockhud.app";
    if (host === "downlockhud.app" || host === "www.downlockhud.app") {
      return "https://downlockhud.app";
    }
    if (host === "staging.wngman.app") return "https://staging.wngman.app";
    if (host === "wngman.app" || host === "www.wngman.app") return "https://wngman.app";
  }
  return "https://downlockhud.app";
}

export function formatUtcTimestampCompact(epochMs: number): string {
  const d = new Date(epochMs);
  if (Number.isNaN(d.getTime())) return "N/A";
  return `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

export function formatGraceDeadlineUtc(
  graceExpiresAt: number | null,
  graceDays: number,
  nowMs = Date.now()
): string {
  if (typeof graceExpiresAt === "number" && graceExpiresAt > nowMs) {
    return formatUtcTimestampCompact(graceExpiresAt);
  }
  if (graceDays <= 0) {
    return "IMMEDIATE (0 DAYS)";
  }
  return formatUtcTimestampCompact(nowMs + graceDays * 86_400_000);
}

export function substituteSendTemplateTokens(
  template: { readonly subject: string; readonly body: string },
  vars: {
    readonly rev: number;
    readonly backupCode: string;
    readonly graceDays: number;
    readonly graceDeadline: string;
    readonly appUrl: string;
  }
): { readonly subject: string; readonly body: string } {
  const replaceAllTokens = (raw: string): string =>
    raw
      .replace(/\{\{REV\}\}/g, String(vars.rev))
      .replace(/\{\{BACKUP_CODE\}\}/g, vars.backupCode)
      .replace(/\{\{GRACE_DAYS\}\}/g, String(vars.graceDays))
      .replace(/\{\{GRACE_DEADLINE\}\}/g, vars.graceDeadline)
      .replace(/\{\{APP_URL\}\}/g, vars.appUrl);

  return {
    subject: replaceAllTokens(template.subject),
    body: replaceAllTokens(template.body)
  };
}

export async function renderAdminSendTemplateSubTab(
  host: HTMLElement
): Promise<void> {
  host.innerHTML = `<div class="empty-note">LOADING SEND TEMPLATE...</div>`;
  try {
    const res = await apiFetchJson<{ template: AdminSendTemplateDto }>(
      "/api/admin/send-template",
      { auth: "admin", diagnosticScope: "ADMIN_SEND_TPL" }
    );
    const tpl = res.template ?? FALLBACK_TEMPLATE;
    host.innerHTML = "";

    const editorCard = document.createElement("div");
    editorCard.className = "admin-card";

    const head = document.createElement("h2");
    head.textContent = "SHARED CARRIER-NEUTRAL SEND TEMPLATE";

    const helper = document.createElement("div");
    helper.className = "admin-helper-callout";
    helper.textContent =
      "TOKENS: {{REV}} • {{BACKUP_CODE}} • {{GRACE_DAYS}} • {{GRACE_DEADLINE}} • {{APP_URL}}. KEEP COPY CARRIER-NEUTRAL (NEVER INCLUDE PRIVATE GROUP NAMES).";

    const subjGroup = document.createElement("div");
    subjGroup.className = "field-group";
    const subjLbl = document.createElement("label");
    subjLbl.textContent = "SUBJECT";
    const subjInput = document.createElement("input");
    subjInput.type = "text";
    subjInput.maxLength = 200;
    subjInput.value = tpl.subject;
    subjGroup.append(subjLbl, subjInput);

    const bodyGroup = document.createElement("div");
    bodyGroup.className = "field-group";
    const bodyLbl = document.createElement("label");
    bodyLbl.textContent = "BODY";
    const bodyInput = document.createElement("textarea");
    bodyInput.rows = 6;
    bodyInput.maxLength = 4000;
    bodyInput.value = tpl.body;
    bodyGroup.append(bodyLbl, bodyInput);

    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "btn-primary";
    saveBtn.textContent = "SAVE TEMPLATE";

    editorCard.append(head, helper, subjGroup, bodyGroup, saveBtn);

    const previewCard = document.createElement("div");
    previewCard.className = "admin-card";
    const prevHead = document.createElement("h2");
    prevHead.textContent = "LIVE PREVIEW (SAMPLE VALUES)";
    const prevSubj = document.createElement("div");
    prevSubj.className = "admin-item-title";
    const prevBody = document.createElement("pre");
    prevBody.className = "doc-card-pre";
    previewCard.append(prevHead, prevSubj, prevBody);

    const updatePreview = (): void => {
      const rendered = substituteSendTemplateTokens(
        { subject: subjInput.value, body: bodyInput.value },
        {
          rev: 2,
          backupCode: "WNG-4829-KILO",
          graceDays: 7,
          graceDeadline: formatGraceDeadlineUtc(null, 7),
          appUrl: resolveCurrentAppOrigin()
        }
      );
      prevSubj.textContent = `SUBJECT: ${rendered.subject}`;
      prevBody.textContent = rendered.body;
    };

    subjInput.addEventListener("input", updatePreview);
    bodyInput.addEventListener("input", updatePreview);
    updatePreview();

    saveBtn.addEventListener("click", () => {
      const subject = subjInput.value.trim();
      const body = bodyInput.value.trim();
      if (!subject || !body) {
        showToast("SUBJECT AND BODY ARE REQUIRED", "error");
        return;
      }
      void (async () => {
        try {
          saveBtn.disabled = true;
          await apiFetchJson("/api/admin/send-template", {
            method: "PUT",
            auth: "admin",
            body: { subject, body },
            diagnosticScope: "ADMIN_SEND_TPL"
          });
          showToast("SEND TEMPLATE SAVED", "success");
        } catch (err: unknown) {
          if (!handleAdminAuthFailure(err)) {
            showToast("FAILED TO SAVE TEMPLATE", "error");
          }
        } finally {
          saveBtn.disabled = false;
        }
      })();
    });

    host.append(editorCard, previewCard);
  } catch (err: unknown) {
    if (handleAdminAuthFailure(err)) return;
    host.innerHTML = `<div class="admin-error">UNABLE TO LOAD SEND TEMPLATE</div>`;
  }
}

export async function openSendGroupToContactsModal(
  group: AdminCrewGroupItem
): Promise<void> {
  let tpl = FALLBACK_TEMPLATE;
  try {
    const res = await apiFetchJson<{ template: AdminSendTemplateDto }>(
      "/api/admin/send-template",
      { auth: "admin", diagnosticScope: "ADMIN_SEND_TPL" }
    );
    if (res.template) tpl = res.template;
  } catch {
    // Fall back to default carrier-neutral template
  }

  const substituted = substituteSendTemplateTokens(tpl, {
    rev: group.activeVersion,
    backupCode: group.backupCode,
    graceDays: group.graceDays,
    graceDeadline: formatGraceDeadlineUtc(group.graceExpiresAt, group.graceDays),
    appUrl: resolveCurrentAppOrigin()
  });

  const qrPayload = encodeCrewInviteQrPayload(
    group.crewToken,
    "",
    group.groupId
  );

  openCustomModal({
    title: `SEND TO CONTACTS — REV #${group.activeVersion}`,
    titlePrimary: "SEND TO CONTACTS",
    titleSecondary: `REV #${group.activeVersion}`,
    titleConnector: " — ",
    size: "md",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const canvasWrap = document.createElement("div");
      canvasWrap.className = "qr-canvas-wrap";
      const canvas = document.createElement("canvas");
      renderQrToCanvas(qrPayload, canvas, 220);
      canvasWrap.appendChild(canvas);

      const recipsNote = document.createElement("div");
      recipsNote.className = "admin-helper-callout";
      if (group.contacts.length > 0) {
        recipsNote.appendChild(
          document.createTextNode(`RECIPIENTS (${group.contacts.length}): `)
        );
        appendAtomicCommaList(recipsNote, group.contacts);
      } else {
        setTwoDisplayHeading(
          recipsNote,
          "NO SAVED CONTACTS ON THIS GROUP",
          "EMAIL OPENS UNADDRESSED DRAFT",
          " — "
        );
      }

      const msgPreview = document.createElement("pre");
      msgPreview.className = "doc-card-pre";
      msgPreview.textContent = `SUBJECT: ${substituted.subject}\n\n${substituted.body}`;

      const btnGrid = document.createElement("div");
      btnGrid.className = "admin-send-actions-grid";

      const emailBtn = document.createElement("button");
      emailBtn.type = "button";
      emailBtn.className = "btn-primary";
      emailBtn.textContent = "EMAIL CONTACTS";
      emailBtn.addEventListener("click", () => {
        const toPart = group.contacts.join(",");
        const mailto = `mailto:${toPart}?subject=${encodeURIComponent(substituted.subject)}&body=${encodeURIComponent(substituted.body)}`;
        const link = document.createElement("a");
        link.href = mailto;
        link.click();
      });

      const copyMsgBtn = document.createElement("button");
      copyMsgBtn.type = "button";
      copyMsgBtn.className = "btn-secondary";
      copyMsgBtn.textContent = "COPY MESSAGE";
      copyMsgBtn.addEventListener("click", () => {
        if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
          showToast("CLIPBOARD COPY UNAVAILABLE", "error");
          return;
        }
        void navigator.clipboard
          .writeText(`${substituted.subject}\n\n${substituted.body}`)
          .then(() => showToast("COPIED MESSAGE TO CLIPBOARD", "success"))
          .catch(() => showToast("CLIPBOARD COPY UNAVAILABLE", "error"));
      });

      const shareNativeBtn = document.createElement("button");
      shareNativeBtn.type = "button";
      shareNativeBtn.className = "btn-secondary";
      setTwoDisplayHeading(shareNativeBtn, "SHARE QR", "CODE", " & ");
      shareNativeBtn.addEventListener("click", () => {
        const gestureStartedAtMs = Date.now();
        void (async () => {
          const pngFile = await qrCanvasToPngFile(
            canvas,
            `downlock-crew-rev-${group.activeVersion}`
          );
          if (pngFile) {
            await shareOrDownloadGeneratedFile({
              blob: pngFile,
              fileName: pngFile.name,
              shareTitle: substituted.subject,
              shareText: substituted.body,
              gestureStartedAtMs,
              preferSaveFilePicker: false
            });
            return;
          }
          downloadQrCanvasPng(canvas, `downlock-crew-rev-${group.activeVersion}`);
        })();
      });

      btnGrid.append(emailBtn, copyMsgBtn, shareNativeBtn);

      if (canCopyQrImageToClipboard()) {
        const copyQrBtn = document.createElement("button");
        copyQrBtn.type = "button";
        copyQrBtn.className = "btn-secondary";
        copyQrBtn.textContent = "COPY QR IMAGE";
        copyQrBtn.addEventListener("click", () => {
          void copyQrCanvasImage(canvas);
        });
        btnGrid.appendChild(copyQrBtn);
      }

      const savePngBtn = document.createElement("button");
      savePngBtn.type = "button";
      savePngBtn.className = "btn-secondary";
      savePngBtn.textContent = "SAVE QR PNG";
      savePngBtn.addEventListener("click", () => {
        downloadQrCanvasPng(canvas, `downlock-crew-rev-${group.activeVersion}`);
      });

      btnGrid.appendChild(savePngBtn);

      const closeFooter = document.createElement("div");
      closeFooter.className = "modal-actions";
      closeFooter.style.justifyContent = "flex-start";
      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "btn-secondary";
      closeBtn.textContent = "CLOSE";
      closeBtn.addEventListener("click", handle.close);
      closeFooter.appendChild(closeBtn);

      bodyEl.append(canvasWrap, recipsNote, msgPreview, btnGrid, closeFooter);
    }
  });
}
