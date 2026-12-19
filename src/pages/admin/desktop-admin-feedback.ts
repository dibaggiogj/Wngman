import type { TechnicalDiagnosticsSnapshot } from "@features/feedback/diagnostics-report";
import { handleAdminAuthFailure } from "@pages/admin/admin-auth";
import type { AdminFeedbackFilterState } from "@pages/admin/desktop-admin-panels";
import { APP_VERSION } from "@shared/config/constants";
import { apiFetchJson } from "@shared/lib/http";
import { TOAST_CUE_MS, openConfirmModal, openCustomModal, showToast } from "@shared/ui/toast-modal";

export interface AdminFeedbackItem {
  readonly id: string;
  readonly reportCode?: string;
  readonly type?: "bug" | "suggestion";
  readonly area?: string;
  readonly flags?: { readonly offline?: boolean; readonly always?: boolean };
  readonly category?: string;
  readonly status?: string;
  readonly appVersion?: string;
  readonly title?: string;
  readonly description?: string;
  readonly message?: string;
  readonly diagnostics?: TechnicalDiagnosticsSnapshot | string;
  readonly createdAt: number;
}

interface AdminFeedbackResponse {
  readonly items: readonly AdminFeedbackItem[];
  readonly nextCursor?: string | null;
  readonly summary: { readonly total: number; readonly openCount: number };
}

function formatUtcTimestamp(ms: number): string {
  const safeMs = Number.isFinite(ms) && ms > 0 ? ms : Date.now();
  return new Date(safeMs).toISOString().replace("T", " ").slice(0, 19) + " UTC";
}

function resolveFeedbackTypeLabel(item: AdminFeedbackItem): "BUG" | "SUGGESTION" {
  return item.type === "bug" || (item.category ?? "").toUpperCase() === "BUG"
    ? "BUG"
    : "SUGGESTION";
}

function resolveFeedbackBuildLabel(item: AdminFeedbackItem): string {
  if (item.diagnostics && typeof item.diagnostics === "object" && item.diagnostics.build) {
    return item.diagnostics.build;
  }
  return item.appVersion || APP_VERSION;
}

function resolveFeedbackDescription(item: AdminFeedbackItem): string {
  const desc = (item.description ?? item.message ?? "").trim();
  const title = (item.title ?? "").trim();
  if (title && desc && !desc.startsWith(title)) return `${title} — ${desc}`;
  return desc || title || "(NO DESCRIPTION)";
}

function formatStructuredDiagnosticsSummaryText(diag: TechnicalDiagnosticsSnapshot): string {
  const persisted =
    diag.storagePersisted === null ? "UNKNOWN" : diag.storagePersisted ? "YES" : "NO";
  const quota = diag.quotaPct !== null ? `${diag.quotaPct}%` : "UNKNOWN";
  const backup = diag.lastBackupDaysAgo !== null ? `${diag.lastBackupDaysAgo}d` : "NEVER";
  const pack = diag.companyPackInstalled ? `YES (v${diag.companyPackSchemaVersion ?? 1})` : "NO";
  const corr = diag.apiCorrelation
    ? `${diag.apiCorrelation.path} (${diag.apiCorrelation.status}) | cf-ray=${diag.apiCorrelation.cfRay ?? "none"} | X-Request-Id=${diag.apiCorrelation.requestId ?? "none"} @${diag.apiCorrelation.atUtc}`
    : "NONE";
  const crumbs =
    diag.breadcrumbs.length === 0
      ? "NONE"
      : diag.breadcrumbs.map((b) => `${b.atUtc} ${b.event}`).join("\n  ");
  const errs =
    diag.errors.length === 0
      ? "NONE"
      : diag.errors
          .map(
            (e) =>
              `${e.atUtc} ${e.scope}:${e.code}${e.status ? `(${e.status})` : ""}${e.detail ? ` [${e.detail}]` : ""}`
          )
          .join("\n  ");

  return [
    `RUNTIME: ${diag.build} (${diag.env}) | ${diag.platform} | ${diag.viewport} | Scale=${diag.uiScale}% | Theme=${diag.theme.toUpperCase()} | Online=${diag.online ? "YES" : "NO"} | SW=${diag.swState} (${diag.swCacheVersion})`,
    `STORAGE: ${diag.storageBackend} | Persisted=${persisted} | Quota=${quota} | Private=${diag.privateMode ? "YES" : "NO"} | LastBackup=${backup}`,
    `COUNTS: Page=${diag.activePage} | Modal=${diag.activeModal ?? "none"} | Tails=${diag.openTailsCount} | Docs=${diag.libraryDocsCount} | Tasks=${diag.tasksCount} | Outbox=${diag.pendingOutboxCount} | Comms=${diag.commsState} | Voice=${diag.voiceMode} | Pack=${pack} | ETOPS=${diag.etopsEnabled ? "YES" : "NO"}`,
    `API CORRELATION: ${corr}`,
    `BREADCRUMBS (${diag.breadcrumbs.length}):\n  ${crumbs}`,
    `ERRORS (${diag.errors.length}):\n  ${errs}`
  ].join("\n");
}

export function formatFeedbackItemForBugTriageMarkdown(item: AdminFeedbackItem): string {
  const code = item.reportCode || item.id;
  const utc = formatUtcTimestamp(item.createdAt);
  const typeLabel = resolveFeedbackTypeLabel(item);
  const typeArea = item.area ? `${typeLabel} • ${item.area}` : typeLabel;
  const flagParts: string[] = [];
  if (item.flags?.offline) flagParts.push("OFFLINE");
  if (item.flags?.always) flagParts.push("ALWAYS");
  const flagsLabel = flagParts.length > 0 ? flagParts.join(", ") : "NONE";
  const buildLabel = resolveFeedbackBuildLabel(item);
  const envSuffix =
    item.diagnostics && typeof item.diagnostics === "object" ? ` (${item.diagnostics.env})` : "";

  const lines: string[] = [
    `## DownLock HUD Bug Triage — ${code}`,
    `- **Report ID:** ${code}`,
    `- **Timestamp (UTC):** ${utc}`,
    `- **Type / Area:** ${typeArea}`,
    `- **Context Flags:** ${flagsLabel}`,
    `- **Build:** ${buildLabel}${envSuffix}`,
    "",
    "### User Description",
    resolveFeedbackDescription(item),
    ""
  ];

  if (!item.diagnostics) {
    lines.push("### Technical Diagnostics", "_No technical diagnostics attached._");
    return lines.join("\n");
  }
  if (typeof item.diagnostics === "string") {
    lines.push("### Technical Diagnostics (Legacy Text)", "```text", item.diagnostics, "```");
    return lines.join("\n");
  }

  const d = item.diagnostics;
  const persisted = d.storagePersisted === null ? "UNKNOWN" : d.storagePersisted ? "YES" : "NO";
  const quota = d.quotaPct !== null ? `${d.quotaPct}%` : "UNKNOWN";
  const backup = d.lastBackupDaysAgo !== null ? `${d.lastBackupDaysAgo}` : "NEVER";
  const pack = d.companyPackInstalled ? `YES (Schema v${d.companyPackSchemaVersion ?? 1})` : "NO";

  lines.push(
    "### Runtime & Storage Snapshot",
    `- **Platform / Viewport:** ${d.platform} | ${d.viewport} (UI Scale ${d.uiScale}%, Theme ${d.theme.toUpperCase()}, Online: ${d.online ? "YES" : "NO"})`,
    `- **Service Worker:** ${d.swState} (Cache: ${d.swCacheVersion})`,
    `- **Storage:** ${d.storageBackend} | Persisted: ${persisted} | Quota: ${quota} | Private Mode: ${d.privateMode ? "YES" : "NO"} | Last Backup Days Ago: ${backup}`,
    `- **App State Counts:** Page=${d.activePage} | Modal=${d.activeModal ?? "none"} | Open Tails=${d.openTailsCount} | Library Docs=${d.libraryDocsCount} | Tasks=${d.tasksCount} | Pending Outbox=${d.pendingOutboxCount} | Comms=${d.commsState} | Voice=${d.voiceMode} | Company Pack=${pack} | ETOPS=${d.etopsEnabled ? "YES" : "NO"}`,
    "",
    `### Recent Breadcrumbs (${d.breadcrumbs.length})`
  );

  if (d.breadcrumbs.length === 0) lines.push("- _None_");
  else for (const b of d.breadcrumbs) lines.push(`- \`${b.atUtc}\` ${b.event}`);

  lines.push("", `### Recent Errors & API Correlation (${d.errors.length})`);
  if (d.apiCorrelation) {
    lines.push(
      `- **API Correlation:** ${d.apiCorrelation.path} (${d.apiCorrelation.status}) | cf-ray: \`${d.apiCorrelation.cfRay ?? "none"}\` | X-Request-Id: \`${d.apiCorrelation.requestId ?? "none"}\` @ \`${d.apiCorrelation.atUtc}\``
    );
  } else {
    lines.push("- **API Correlation:** NONE");
  }

  if (d.errors.length === 0) {
    lines.push("- _No errors captured_");
  } else {
    for (const e of d.errors) {
      const st = e.status ? ` (${e.status})` : "";
      const dt = e.detail ? ` — ${e.detail}` : "";
      lines.push(`- \`${e.atUtc}\` ${e.scope}:${e.code}${st}${dt}`);
    }
  }
  return lines.join("\n");
}

function buildFeedbackQueryPath(filters: AdminFeedbackFilterState, cursor?: string | null): string {
  const qs = new URLSearchParams({ limit: "50" });
  if (filters.category === "BUG" || filters.category === "FEATURE") {
    qs.set("category", filters.category);
  }
  if (cursor) qs.set("cursor", cursor);
  return `/api/admin/feedback?${qs.toString()}`;
}

async function copyTriageMarkdownToClipboard(markdown: string): Promise<void> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(markdown);
      showToast("COPIED FOR BUG TRIAGE", "success", TOAST_CUE_MS);
      return;
    } catch {
      // Fall through to modal copy view if browser denies clipboard write
    }
  }
  openCustomModal({
    id: "modal_admin_triage_markdown",
    title: "BUG TRIAGE MARKDOWN",
    size: "lg",
    render: (bodyEl, handle) => {
      const pre = document.createElement("pre");
      pre.className = "doc-card-pre";
      pre.textContent = markdown;
      const actions = document.createElement("div");
      actions.className = "modal-actions";
      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "btn-secondary btn-full";
      closeBtn.textContent = "CLOSE";
      closeBtn.addEventListener("click", handle.close);
      actions.appendChild(closeBtn);
      bodyEl.append(pre, actions);
    }
  });
}

export async function renderAdminFeedbackInboxPanel(options: {
  readonly bodyHost: HTMLElement;
  readonly filters: AdminFeedbackFilterState;
  readonly isStillActive: () => boolean;
  readonly onRefreshSummary: () => void;
  readonly onReloadFeedback: () => void;
}): Promise<void> {
  const { bodyHost, filters, isStillActive, onRefreshSummary, onReloadFeedback } = options;
  const loadingNote = document.createElement("div");
  loadingNote.className = "empty-note";
  loadingNote.textContent = "LOADING FEEDBACK INBOX...";
  bodyHost.replaceChildren(loadingNote);

  try {
    const data = await apiFetchJson<AdminFeedbackResponse>(buildFeedbackQueryPath(filters), {
      auth: "admin",
      diagnosticScope: "ADMIN_FEEDBACK"
    });
    if (!isStillActive()) return;
    bodyHost.replaceChildren();
    let loadedItems: AdminFeedbackItem[] = [...data.items];
    let nextCursor: string | null = data.nextCursor ?? null;

    const topBar = document.createElement("div");
    topBar.className = "admin-card admin-triage-toolbar";
    const metaHead = document.createElement("div");
    metaHead.className = "admin-card-head";
    const totalStat = document.createElement("div");
    totalStat.className = "admin-triage-count slashed-nums";
    totalStat.textContent = `REPORTS STORED: ${data.summary.total} (NEWEST 150 CAP)`;

    const filterPills = document.createElement("div");
    filterPills.className = "admin-btn-row";
    for (const opt of [
      { value: "ALL", label: "ALL" },
      { value: "BUG", label: "BUGS" },
      { value: "FEATURE", label: "SUGGESTIONS" }
    ] as const) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = filters.category === opt.value ? "fb-chip-btn active" : "fb-chip-btn";
      btn.dataset.adminFbFilter = opt.value;
      btn.textContent = opt.label;
      btn.addEventListener("click", () => {
        filters.category = opt.value;
        onReloadFeedback();
      });
      filterPills.appendChild(btn);
    }

    metaHead.append(totalStat, filterPills);
    topBar.appendChild(metaHead);
    bodyHost.appendChild(topBar);

    const listWrap = document.createElement("div");
    listWrap.className = "admin-list";
    bodyHost.appendChild(listWrap);

    const renderItems = (): void => {
      listWrap.replaceChildren();
      const filtered = loadedItems.filter((it) => {
        if (filters.category === "ALL") return true;
        const typeLbl = resolveFeedbackTypeLabel(it);
        return filters.category === "BUG" ? typeLbl === "BUG" : typeLbl === "SUGGESTION";
      });

      if (filtered.length === 0) {
        const empty = document.createElement("div");
        empty.className = "empty-note";
        empty.textContent = "NO REPORTS IN INBOX";
        listWrap.appendChild(empty);
        return;
      }

      for (const item of filtered) {
        const card = document.createElement("div");
        card.className = "admin-list-item admin-triage-card";
        const code = item.reportCode || item.id;
        card.dataset.reportCode = code;

        const head = document.createElement("div");
        head.className = "admin-item-head";
        const badgeRow = document.createElement("div");
        badgeRow.className = "admin-group-badges";

        const codeEl = document.createElement("span");
        codeEl.className = "admin-triage-code slashed-nums";
        codeEl.textContent = code;

        const typeLbl = resolveFeedbackTypeLabel(item);
        const typeMeta = document.createElement("span");
        typeMeta.className = typeLbl === "BUG" ? "admin-triage-pill is-bug" : "admin-triage-pill";
        typeMeta.textContent = item.area ? `${typeLbl} • ${item.area}` : typeLbl;

        const buildEl = document.createElement("span");
        buildEl.className = "admin-triage-build slashed-nums";
        buildEl.textContent = `V${resolveFeedbackBuildLabel(item)}`;
        badgeRow.append(codeEl, typeMeta, buildEl);

        if (item.flags?.offline) {
          const offPill = document.createElement("span");
          offPill.className = "admin-triage-flag";
          offPill.textContent = "OFFLINE";
          badgeRow.appendChild(offPill);
        }
        if (item.flags?.always) {
          const alwPill = document.createElement("span");
          alwPill.className = "admin-triage-flag";
          alwPill.textContent = "ALWAYS";
          badgeRow.appendChild(alwPill);
        }

        const rightTime = document.createElement("span");
        rightTime.className = "muted slashed-nums";
        rightTime.textContent = formatUtcTimestamp(item.createdAt);
        head.append(badgeRow, rightTime);
        card.appendChild(head);

        const body = document.createElement("div");
        body.className = "admin-item-body";
        body.textContent = resolveFeedbackDescription(item);
        card.appendChild(body);

        if (item.diagnostics) {
          const details = document.createElement("details");
          details.className = "pack-changelog-details admin-triage-diag";
          const summary = document.createElement("summary");
          summary.className = "pack-changelog-summary";
          summary.textContent = "TECHNICAL DIAGNOSTICS";
          const pre = document.createElement("pre");
          pre.className = "doc-card-pre admin-triage-pre";
          pre.textContent =
            typeof item.diagnostics === "string"
              ? item.diagnostics
              : formatStructuredDiagnosticsSummaryText(item.diagnostics);
          details.append(summary, pre);
          card.appendChild(details);
        }

        const actions = document.createElement("div");
        actions.className = "admin-item-actions admin-triage-actions";

        const copyTriageBtn = document.createElement("button");
        copyTriageBtn.type = "button";
        copyTriageBtn.className = "btn-primary admin-copy-triage-btn";
        copyTriageBtn.textContent = "COPY FOR BUG TRIAGE";
        copyTriageBtn.addEventListener("click", () => {
          void copyTriageMarkdownToClipboard(formatFeedbackItemForBugTriageMarkdown(item));
        });

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "btn-danger-sm";
        delBtn.textContent = "DELETE";
        delBtn.addEventListener("click", () => {
          void (async () => {
            const ok = await openConfirmModal({
              message: `PERMANENTLY DELETE REPORT ${code}?`,
              confirmLabel: "DELETE",
              cancelLabel: "CANCEL",
              tone: "danger"
            });
            if (!ok) return;
            try {
              await apiFetchJson(`/api/admin/feedback?id=${encodeURIComponent(item.id)}`, {
                method: "DELETE",
                auth: "admin",
                diagnosticScope: "ADMIN_FEEDBACK"
              });
              onRefreshSummary();
              onReloadFeedback();
            } catch (err: unknown) {
              if (!handleAdminAuthFailure(err)) showToast("DELETE FAILED", "error");
            }
          })();
        });

        actions.append(copyTriageBtn, delBtn);
        card.appendChild(actions);
        listWrap.appendChild(card);
      }

      if (nextCursor) {
        const moreBtn = document.createElement("button");
        moreBtn.type = "button";
        moreBtn.className = "btn-secondary btn-full";
        moreBtn.id = "btn-admin-feedback-more";
        moreBtn.textContent = "LOAD MORE REPORTS";
        moreBtn.addEventListener("click", () => {
          if (!nextCursor) return;
          moreBtn.disabled = true;
          void apiFetchJson<AdminFeedbackResponse>(buildFeedbackQueryPath(filters, nextCursor), {
            auth: "admin",
            diagnosticScope: "ADMIN_FEEDBACK"
          })
            .then((page) => {
              if (!isStillActive()) return;
              const seen = new Set(loadedItems.map((i) => i.id));
              loadedItems = [...loadedItems, ...page.items.filter((i) => !seen.has(i.id))];
              nextCursor = page.nextCursor ?? null;
              renderItems();
            })
            .catch((err: unknown) => {
              moreBtn.disabled = false;
              if (!handleAdminAuthFailure(err)) showToast("UNABLE TO LOAD MORE", "error");
            });
        });
        listWrap.appendChild(moreBtn);
      }
    };

    renderItems();
  } catch (err: unknown) {
    if (!isStillActive() || handleAdminAuthFailure(err)) return;
    const errDiv = document.createElement("div");
    errDiv.className = "admin-error";
    errDiv.textContent = "UNABLE TO LOAD FEEDBACK INBOX";
    bodyHost.replaceChildren(errDiv);
  }
}
