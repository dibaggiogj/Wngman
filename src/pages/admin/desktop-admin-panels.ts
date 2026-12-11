import {
  handleAdminAuthFailure,
  isAdminSessionUnlocked,
  storeUnlockedAdminSession
} from "@pages/admin/admin-auth";
import {
  renderAdminCostsTab,
  renderAdminCrewSecurityTab,
  renderAdminFlightQuotaTab
} from "@pages/admin/admin-tabs";
import { FEEDBACK_RATING_CATEGORIES } from "@shared/config/constants";
import { formatDateTime24 } from "@shared/lib/format";
import { apiFetchJson } from "@shared/lib/http";
import { createUiIcon } from "@shared/ui/icons";
import {
  openConfirmModal,
  openCustomModal,
  showToast
} from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

interface AdminLoginResponse {
  readonly ok: boolean;
  readonly adminToken: string;
  readonly email: string;
}

export type AdminTabId = "feedback" | "flight" | "costs" | "crew";

interface AdminSummaryResponse {
  readonly openFeedback: number;
  readonly unsubmittedCosts: number;
}

interface AdminFeedbackItem {
  readonly id: string;
  readonly category: string;
  readonly status: string;
  readonly station?: string;
  readonly appVersion?: string;
  readonly title?: string;
  readonly message?: string;
  readonly severity?: string;
  readonly diagnostics?: string;
  readonly ratings?: Readonly<Record<string, number>>;
  readonly createdAt: number;
}

interface AdminFeedbackResponse {
  readonly items: readonly AdminFeedbackItem[];
  readonly nextCursor?: string | null;
  readonly summary: {
    readonly total: number;
    readonly openCount: number;
    readonly averages: Readonly<Record<string, number>>;
  };
}

export interface AdminFeedbackFilterState {
  category: string;
  status: string;
}

export function fetchAndApplyAdminSummaryBadges(options: {
  readonly fbBadge: HTMLElement;
  readonly costsBadge: HTMLElement;
  readonly isCurrentSummaryReq: () => boolean;
}): void {
  if (!isAdminSessionUnlocked()) return;
  void apiFetchJson<AdminSummaryResponse>("/api/admin/summary", {
    auth: "admin",
    diagnosticScope: "ADMIN_SUMMARY"
  })
    .then((sum) => {
      if (!options.isCurrentSummaryReq()) return;
      options.fbBadge.textContent = String(sum.openFeedback);
      options.fbBadge.classList.toggle("hidden", !(sum.openFeedback > 0));
      options.costsBadge.textContent = String(sum.unsubmittedCosts);
      options.costsBadge.classList.toggle(
        "hidden",
        !(sum.unsubmittedCosts > 0)
      );
    })
    .catch((err: unknown) => {
      handleAdminAuthFailure(err);
    });
}

function buildFeedbackQueryPath(
  filters: AdminFeedbackFilterState,
  cursor?: string | null
): string {
  const qs = new URLSearchParams({ limit: "50" });
  if (filters.status !== "ALL") qs.set("status", filters.status);
  if (filters.category !== "ALL") qs.set("category", filters.category);
  if (cursor) qs.set("cursor", cursor);
  return `/api/admin/feedback?${qs.toString()}`;
}

async function renderAdminFeedbackInboxPanel(options: {
  readonly bodyHost: HTMLElement;
  readonly filters: AdminFeedbackFilterState;
  readonly isStillActive: () => boolean;
  readonly onRefreshSummary: () => void;
  readonly onReloadFeedback: () => void;
}): Promise<void> {
  const { bodyHost, filters, isStillActive, onRefreshSummary, onReloadFeedback } =
    options;
  bodyHost.innerHTML = `<div class="empty-note">LOADING FEEDBACK INBOX...</div>`;
  try {
    const data = await apiFetchJson<AdminFeedbackResponse>(
      buildFeedbackQueryPath(filters),
      { auth: "admin", diagnosticScope: "ADMIN_FEEDBACK" }
    );
    if (!isStillActive()) return;
    bodyHost.innerHTML = "";
    let loadedItems: AdminFeedbackItem[] = [...data.items];
    let nextCursor: string | null = data.nextCursor ?? null;

    const summaryCard = document.createElement("div");
    summaryCard.className = "admin-card";
    const sumGrid = document.createElement("div");
    sumGrid.className = "admin-stat-grid";

    const openStat = document.createElement("div");
    openStat.className = "admin-stat-box";
    openStat.innerHTML = `<div class="admin-stat-label">OPEN / TOTAL</div>`;
    const openVal = document.createElement("div");
    openVal.className = "admin-stat-val";
    openVal.textContent = `${data.summary.openCount} / ${data.summary.total}`;
    openStat.appendChild(openVal);
    sumGrid.appendChild(openStat);

    for (const cat of FEEDBACK_RATING_CATEGORIES) {
      const avg = data.summary.averages?.[cat.id] ?? 0;
      const box = document.createElement("div");
      box.className = "admin-stat-box";
      const l = document.createElement("div");
      l.className = "admin-stat-label";
      setNonDanglingText(l, cat.label);
      const v = document.createElement("div");
      v.className = "admin-stat-val";
      if (avg > 0) {
        v.append(
          document.createTextNode(avg.toFixed(1)),
          createUiIcon("star", { filled: true })
        );
      } else {
        v.textContent = "--";
      }
      box.append(l, v);
      sumGrid.appendChild(box);
    }

    const filterRow = document.createElement("div");
    filterRow.className = "admin-filter-row";

    const catSelect = document.createElement("select");
    for (const c of ["ALL", "FEEDBACK", "BUG", "FEATURE"]) {
      const opt = document.createElement("option");
      opt.value = c;
      opt.textContent = `CATEGORY: ${c}`;
      catSelect.appendChild(opt);
    }
    catSelect.value = filters.category;

    const stSelect = document.createElement("select");
    for (const s of [
      "ALL",
      "OPEN",
      "REVIEWING",
      "PLANNED",
      "RESOLVED",
      "ARCHIVED"
    ]) {
      const opt = document.createElement("option");
      opt.value = s;
      opt.textContent = `STATUS: ${s}`;
      stSelect.appendChild(opt);
    }
    stSelect.value = filters.status;

    filterRow.append(catSelect, stSelect);
    summaryCard.append(sumGrid, filterRow);
    bodyHost.appendChild(summaryCard);

    const listWrap = document.createElement("div");
    listWrap.className = "admin-list";
    bodyHost.appendChild(listWrap);

    const renderFilteredItems = (): void => {
      listWrap.innerHTML = "";
      const filtered = loadedItems.filter((it) => {
        const catOk =
          filters.category === "ALL" ||
          it.category.toUpperCase() === filters.category;
        const stOk =
          filters.status === "ALL" ||
          it.status.toUpperCase() === filters.status;
        return catOk && stOk;
      });

      if (filtered.length === 0) {
        const empty = document.createElement("div");
        empty.className = "empty-note";
        empty.textContent = "NO SUBMISSIONS MATCH CURRENT FILTERS";
        listWrap.appendChild(empty);
        return;
      }

      for (const item of filtered) {
        const card = document.createElement("div");
        card.className = "admin-list-item";

        const head = document.createElement("div");
        head.className = "admin-item-head";
        const leftMeta = document.createElement("div");
        leftMeta.style.fontWeight = "900";
        const sevPart = item.severity ? ` • ${item.severity}` : "";
        leftMeta.textContent = `[${item.category}${sevPart}] STA: ${item.station || "---"} • V${item.appVersion || "2.0.0"}`;

        const rightTime = document.createElement("span");
        rightTime.className = "muted";
        rightTime.textContent = formatDateTime24(item.createdAt);
        head.append(leftMeta, rightTime);
        card.appendChild(head);

        if (item.title) {
          const t = document.createElement("div");
          t.className = "admin-item-title";
          t.textContent = item.title;
          card.appendChild(t);
        }

        if (item.ratings && Object.values(item.ratings).some((n) => n > 0)) {
          const starsLine = document.createElement("div");
          starsLine.className = "admin-item-stars";
          starsLine.textContent = Object.entries(item.ratings)
            .filter(([, v]) => v > 0)
            .map(([k, v]) => `${k.toUpperCase()}: ${v}/5`)
            .join(" | ");
          card.appendChild(starsLine);
        }

        if (item.message) {
          const body = document.createElement("div");
          body.className = "admin-item-body";
          body.textContent = item.message;
          card.appendChild(body);
        }

        if (item.diagnostics) {
          const pre = document.createElement("pre");
          pre.className = "doc-card-pre";
          pre.style.fontSize = "0.72rem";
          pre.textContent = item.diagnostics;
          card.appendChild(pre);
        }

        const actions = document.createElement("div");
        actions.className = "admin-item-actions";

        const statusSel = document.createElement("select");
        statusSel.className = "admin-inline-select";
        for (const s of [
          "OPEN",
          "REVIEWING",
          "PLANNED",
          "RESOLVED",
          "ARCHIVED"
        ]) {
          const opt = document.createElement("option");
          opt.value = s;
          opt.textContent = s;
          statusSel.appendChild(opt);
        }
        statusSel.value = item.status.toUpperCase();
        statusSel.addEventListener("change", () => {
          void apiFetchJson("/api/admin/feedback", {
            method: "PUT",
            auth: "admin",
            body: { id: item.id, status: statusSel.value },
            diagnosticScope: "ADMIN_FEEDBACK"
          })
            .then(() => {
              showToast("STATUS UPDATED", "info");
              onRefreshSummary();
            })
            .catch((err: unknown) => {
              if (!handleAdminAuthFailure(err)) {
                showToast("STATUS UPDATE FAILED", "error");
              }
            });
        });

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "btn-danger-sm";
        delBtn.textContent = "DELETE";
        delBtn.addEventListener("click", () => {
          void (async () => {
            const ok = await openConfirmModal({
              message: "PERMANENTLY DELETE THIS SUBMISSION?",
              confirmLabel: "DELETE",
              cancelLabel: "CANCEL",
              tone: "danger"
            });
            if (!ok) return;
            try {
              await apiFetchJson(
                `/api/admin/feedback?id=${encodeURIComponent(item.id)}`,
                {
                  method: "DELETE",
                  auth: "admin",
                  diagnosticScope: "ADMIN_FEEDBACK"
                }
              );
              onRefreshSummary();
              onReloadFeedback();
            } catch (err: unknown) {
              if (!handleAdminAuthFailure(err)) {
                showToast("DELETE FAILED", "error");
              }
            }
          })();
        });

        actions.append(statusSel, delBtn);
        card.appendChild(actions);
        listWrap.appendChild(card);
      }

      if (nextCursor) {
        const moreBtn = document.createElement("button");
        moreBtn.type = "button";
        moreBtn.className = "btn-secondary btn-full";
        moreBtn.id = "btn-admin-feedback-more";
        moreBtn.textContent = "LOAD MORE SUBMISSIONS";
        moreBtn.addEventListener("click", () => {
          if (!nextCursor) return;
          moreBtn.disabled = true;
          void apiFetchJson<AdminFeedbackResponse>(
            buildFeedbackQueryPath(filters, nextCursor),
            { auth: "admin", diagnosticScope: "ADMIN_FEEDBACK" }
          )
            .then((page) => {
              if (!isStillActive()) return;
              const seen = new Set(loadedItems.map((i) => i.id));
              loadedItems = [
                ...loadedItems,
                ...page.items.filter((i) => !seen.has(i.id))
              ];
              nextCursor = page.nextCursor ?? null;
              renderFilteredItems();
            })
            .catch((err: unknown) => {
              moreBtn.disabled = false;
              if (!handleAdminAuthFailure(err)) {
                showToast("UNABLE TO LOAD MORE", "error");
              }
            });
        });
        listWrap.appendChild(moreBtn);
      }
    };

    catSelect.addEventListener("change", () => {
      filters.category = catSelect.value;
      onReloadFeedback();
    });
    stSelect.addEventListener("change", () => {
      filters.status = stSelect.value;
      onReloadFeedback();
    });

    renderFilteredItems();
  } catch (err: unknown) {
    if (!isStillActive()) return;
    if (handleAdminAuthFailure(err)) return;
    bodyHost.innerHTML = `<div class="admin-error">UNABLE TO LOAD FEEDBACK INBOX</div>`;
  }
}

export async function renderAdminActiveTabPanel(options: {
  readonly activeTab: AdminTabId;
  readonly bodyHost: HTMLElement;
  readonly filters: AdminFeedbackFilterState;
  readonly isStillActive: () => boolean;
  readonly onRefreshSummary: () => void;
  readonly onReloadFeedback: () => void;
}): Promise<void> {
  if (options.activeTab === "feedback") {
    await renderAdminFeedbackInboxPanel(options);
    return;
  }
  if (options.activeTab === "flight") {
    await renderAdminFlightQuotaTab(options.bodyHost, options.isStillActive);
    return;
  }
  if (options.activeTab === "costs") {
    await renderAdminCostsTab(
      options.bodyHost,
      options.onRefreshSummary,
      options.isStillActive
    );
    return;
  }
  await renderAdminCrewSecurityTab(options.bodyHost, options.isStillActive);
}

export function openOwnerUnlockModalImpl(onUnlocked?: () => void): void {
  openCustomModal({
    title: "OWNER ADMIN UNLOCK (3FA)",
    size: "sm",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const form = document.createElement("form");
      form.style.display = "flex";
      form.style.flexDirection = "column";
      form.style.gap = "10px";

      const emailGroup = document.createElement("div");
      emailGroup.className = "field-group";
      const emailLbl = document.createElement("label");
      emailLbl.textContent = "OWNER EMAIL";
      const emailInput = document.createElement("input");
      emailInput.type = "email";
      emailInput.required = true;
      emailInput.autocomplete = "username";
      emailInput.placeholder = "OWNER EMAIL...";
      emailGroup.append(emailLbl, emailInput);

      const passGroup = document.createElement("div");
      passGroup.className = "field-group";
      const passLbl = document.createElement("label");
      passLbl.textContent = "ADMIN PASSWORD (LASTPASS)";
      const passInput = document.createElement("input");
      passInput.type = "password";
      passInput.required = true;
      passInput.autocomplete = "current-password";
      passInput.placeholder = "PASSWORD...";
      passGroup.append(passLbl, passInput);

      const totpGroup = document.createElement("div");
      totpGroup.className = "field-group";
      const totpLbl = document.createElement("label");
      totpLbl.textContent = "GOOGLE AUTHENTICATOR (6-DIGIT CODE)";
      const totpInput = document.createElement("input");
      totpInput.type = "text";
      totpInput.inputMode = "numeric";
      totpInput.pattern = "[0-9]*";
      totpInput.maxLength = 6;
      totpInput.required = true;
      totpInput.autocomplete = "one-time-code";
      totpInput.placeholder = "000000";
      totpGroup.append(totpLbl, totpInput);

      const errBox = document.createElement("div");
      errBox.className = "admin-error hidden";

      const actions = document.createElement("div");
      actions.className = "modal-actions";

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-secondary";
      cancelBtn.textContent = "CANCEL";
      cancelBtn.addEventListener("click", handle.close);

      const submitBtn = document.createElement("button");
      submitBtn.type = "submit";
      submitBtn.className = "btn-primary";
      submitBtn.textContent = "VERIFY & UNLOCK";

      actions.append(cancelBtn, submitBtn);
      form.append(emailGroup, passGroup, totpGroup, errBox, actions);
      bodyEl.appendChild(form);

      form.addEventListener("submit", (ev: SubmitEvent) => {
        ev.preventDefault();
        const email = emailInput.value.trim().toLowerCase();
        const password = passInput.value;
        const totpCode = totpInput.value.trim().replace(/\s+/g, "");

        if (!email || !password || !/^\d{6}$/.test(totpCode)) {
          errBox.textContent = "ENTER EMAIL, PASSWORD, AND 6-DIGIT TOTP CODE";
          errBox.classList.remove("hidden");
          return;
        }

        submitBtn.disabled = true;
        submitBtn.textContent = "VERIFYING...";
        errBox.classList.add("hidden");

        void (async () => {
          try {
            const res = await apiFetchJson<AdminLoginResponse>(
              "/api/admin/login",
              {
                method: "POST",
                auth: "public",
                body: { email, password, totpCode },
                diagnosticScope: "ADMIN_AUTH"
              }
            );
            if (!res.ok || !res.adminToken) {
              throw new Error("ADMIN VERIFICATION REJECTED");
            }
            storeUnlockedAdminSession(res.adminToken, res.email || email);
            handle.close();
            showToast("OWNER ADMIN UNLOCKED", "success");
            onUnlocked?.();
          } catch (err: unknown) {
            submitBtn.disabled = false;
            submitBtn.textContent = "VERIFY & UNLOCK";
            errBox.textContent =
              err instanceof Error
                ? err.message
                : "INVALID CREDENTIALS OR TOTP";
            errBox.classList.remove("hidden");
          }
        })();
      });
    }
  });
}
