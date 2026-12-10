import {
  getAdminSessionEmail,
  handleAdminAuthFailure,
  isAdminSessionUnlocked,
  logoutAdminSession,
  openOwnerUnlockModal
} from "@pages/admin/admin-auth";
import {
  renderAdminCostsTab,
  renderAdminCrewSecurityTab,
  renderAdminFlightQuotaTab
} from "@pages/admin/admin-tabs";
import { FEEDBACK_RATING_CATEGORIES } from "@shared/config/constants";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import { formatDateTime24 } from "@shared/lib/format";
import { apiFetchJson } from "@shared/lib/http";
import { createUiIcon } from "@shared/ui/icons";
import { openConfirmModal, showToast } from "@shared/ui/toast-modal";
import {
  setNonDanglingText,
  setTwoDisplayHeading
} from "@shared/ui/two-display-text";

type AdminTabId = "feedback" | "flight" | "costs" | "crew";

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

export function mountAdminPage(container: HTMLElement): void {
  container.innerHTML = "";
  let activeTab: AdminTabId = "feedback";
  let fbCategoryFilter = "ALL";
  let fbStatusFilter = "ALL";
  let viewRenderSeq = 0;
  let summarySeq = 0;

  const header = document.createElement("div");
  header.className = "page-header";

  const titleCol = document.createElement("div");
  const titleEl = document.createElement("h1");
  titleEl.textContent = "OWNER ADMIN PANEL";
  const emailSub = document.createElement("div");
  emailSub.className = "muted";
  emailSub.style.fontSize = "0.74rem";
  emailSub.style.fontWeight = "800";
  titleCol.append(titleEl, emailSub);

  const headerActions = document.createElement("div");
  headerActions.className = "page-header-actions";

  const lockBtn = document.createElement("button");
  lockBtn.type = "button";
  lockBtn.className = "btn-danger-sm";
  lockBtn.textContent = "LOCK ADMIN";
  lockBtn.addEventListener("click", () => {
    void logoutAdminSession().finally(() => {
      showToast("ADMIN SESSION LOCKED", "info");
      emitAppEvent("navigate", { page: "profile", pushHistory: false });
    });
  });

  const backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.className = "btn-secondary";
  backBtn.textContent = "← PROFILE";
  backBtn.addEventListener("click", () =>
    emitAppEvent("navigate", { page: "profile" })
  );

  headerActions.append(lockBtn, backBtn);
  header.append(titleCol, headerActions);

  const tabBar = document.createElement("div");
  tabBar.className = "admin-tab-bar";

  const fbTabBtn = document.createElement("button");
  fbTabBtn.type = "button";
  fbTabBtn.id = "admin-tab-feedback";
  fbTabBtn.className = "admin-tab-btn active";
  const fbTabLbl = document.createElement("span");
  fbTabLbl.textContent = "FEEDBACK INBOX";
  const fbBadge = document.createElement("span");
  fbBadge.className = "admin-badge hidden";
  fbTabBtn.append(fbTabLbl, fbBadge);

  const flightTabBtn = document.createElement("button");
  flightTabBtn.type = "button";
  flightTabBtn.id = "admin-tab-flight";
  flightTabBtn.className = "admin-tab-btn";
  setTwoDisplayHeading(flightTabBtn, "FLIGHT API", "QUOTA", " & ");

  const costsTabBtn = document.createElement("button");
  costsTabBtn.type = "button";
  costsTabBtn.id = "admin-tab-costs";
  costsTabBtn.className = "admin-tab-btn";
  const costsTabLbl = document.createElement("span");
  costsTabLbl.textContent = "COSTS LEDGER";
  const costsBadge = document.createElement("span");
  costsBadge.className = "admin-badge hidden";
  costsTabBtn.append(costsTabLbl, costsBadge);

  const crewTabBtn = document.createElement("button");
  crewTabBtn.type = "button";
  crewTabBtn.id = "admin-tab-crew";
  crewTabBtn.className = "admin-tab-btn";
  setTwoDisplayHeading(crewTabBtn, "CREW QR", "SECURITY", " & ");

  tabBar.append(fbTabBtn, flightTabBtn, costsTabBtn, crewTabBtn);

  const bodyHost = document.createElement("div");
  bodyHost.style.display = "flex";
  bodyHost.style.flexDirection = "column";
  bodyHost.style.gap = "12px";

  container.append(header, tabBar, bodyHost);

  const refreshSummaryBadges = (): void => {
    if (!isAdminSessionUnlocked()) return;
    summarySeq += 1;
    const reqSeq = summarySeq;
    void apiFetchJson<AdminSummaryResponse>("/api/admin/summary", {
      auth: "admin",
      diagnosticScope: "ADMIN_SUMMARY"
    })
      .then((sum) => {
        if (reqSeq !== summarySeq) return;
        fbBadge.textContent = String(sum.openFeedback);
        fbBadge.classList.toggle("hidden", !(sum.openFeedback > 0));
        costsBadge.textContent = String(sum.unsubmittedCosts);
        costsBadge.classList.toggle("hidden", !(sum.unsubmittedCosts > 0));
      })
      .catch((err: unknown) => {
        handleAdminAuthFailure(err);
      });
  };

  const buildFeedbackQueryPath = (cursor?: string | null): string => {
    const qs = new URLSearchParams({ limit: "50" });
    if (fbStatusFilter !== "ALL") qs.set("status", fbStatusFilter);
    if (fbCategoryFilter !== "ALL") qs.set("category", fbCategoryFilter);
    if (cursor) qs.set("cursor", cursor);
    return `/api/admin/feedback?${qs.toString()}`;
  };

  const renderFeedbackInbox = async (expectedSeq: number): Promise<void> => {
    bodyHost.innerHTML = `<div class="empty-note">LOADING FEEDBACK INBOX...</div>`;
    try {
      const data = await apiFetchJson<AdminFeedbackResponse>(
        buildFeedbackQueryPath(),
        { auth: "admin", diagnosticScope: "ADMIN_FEEDBACK" }
      );
      if (expectedSeq !== viewRenderSeq || activeTab !== "feedback") return;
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
      catSelect.value = fbCategoryFilter;

      const stSelect = document.createElement("select");
      for (const s of ["ALL", "OPEN", "REVIEWING", "PLANNED", "RESOLVED", "ARCHIVED"]) {
        const opt = document.createElement("option");
        opt.value = s;
        opt.textContent = `STATUS: ${s}`;
        stSelect.appendChild(opt);
      }
      stSelect.value = fbStatusFilter;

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
            fbCategoryFilter === "ALL" ||
            it.category.toUpperCase() === fbCategoryFilter;
          const stOk =
            fbStatusFilter === "ALL" ||
            it.status.toUpperCase() === fbStatusFilter;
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
          for (const s of ["OPEN", "REVIEWING", "PLANNED", "RESOLVED", "ARCHIVED"]) {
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
                refreshSummaryBadges();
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
                  { method: "DELETE", auth: "admin", diagnosticScope: "ADMIN_FEEDBACK" }
                );
                refreshSummaryBadges();
                viewRenderSeq += 1;
                void renderFeedbackInbox(viewRenderSeq);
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
              buildFeedbackQueryPath(nextCursor),
              { auth: "admin", diagnosticScope: "ADMIN_FEEDBACK" }
            )
              .then((page) => {
                if (expectedSeq !== viewRenderSeq || activeTab !== "feedback") return;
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
        fbCategoryFilter = catSelect.value;
        viewRenderSeq += 1;
        void renderFeedbackInbox(viewRenderSeq);
      });
      stSelect.addEventListener("change", () => {
        fbStatusFilter = stSelect.value;
        viewRenderSeq += 1;
        void renderFeedbackInbox(viewRenderSeq);
      });

      renderFilteredItems();
    } catch (err: unknown) {
      if (expectedSeq !== viewRenderSeq || activeTab !== "feedback") return;
      if (handleAdminAuthFailure(err)) return;
      bodyHost.innerHTML = `<div class="admin-error">UNABLE TO LOAD FEEDBACK INBOX</div>`;
    }
  };

  const renderAdminView = (): void => {
    const unlocked = isAdminSessionUnlocked();
    lockBtn.classList.toggle("hidden", !unlocked);
    tabBar.classList.toggle("hidden", !unlocked);
    if (unlocked) {
      emailSub.textContent = `AUTHENTICATED OWNER: ${getAdminSessionEmail().toUpperCase()}`;
    } else {
      setTwoDisplayHeading(
        emailSub,
        "LOCKED",
        "3-FACTOR VERIFICATION REQUIRED",
        " — "
      );
    }

    if (!unlocked) {
      bodyHost.innerHTML = "";
      const lockedCard = document.createElement("div");
      lockedCard.className = "admin-card";
      const msg = document.createElement("div");
      msg.textContent =
        "UNLOCK WITH YOUR OWNER EMAIL, LASTPASS PASSWORD, AND GOOGLE AUTHENTICATOR 6-DIGIT TOTP CODE.";
      msg.style.fontWeight = "800";
      const unlockBtn = document.createElement("button");
      unlockBtn.type = "button";
      unlockBtn.className = "btn-primary";
      unlockBtn.textContent = "UNLOCK OWNER ADMIN";
      unlockBtn.addEventListener("click", () => {
        openOwnerUnlockModal(() => renderAdminView());
      });
      lockedCard.append(msg, unlockBtn);
      bodyHost.appendChild(lockedCard);
      return;
    }

    fbTabBtn.classList.toggle("active", activeTab === "feedback");
    flightTabBtn.classList.toggle("active", activeTab === "flight");
    costsTabBtn.classList.toggle("active", activeTab === "costs");
    crewTabBtn.classList.toggle("active", activeTab === "crew");

    refreshSummaryBadges();
    viewRenderSeq += 1;
    const seq = viewRenderSeq;
    const isStillActive = (): boolean => seq === viewRenderSeq;

    if (activeTab === "feedback") {
      void renderFeedbackInbox(seq);
    } else if (activeTab === "flight") {
      void renderAdminFlightQuotaTab(bodyHost, isStillActive);
    } else if (activeTab === "costs") {
      void renderAdminCostsTab(bodyHost, refreshSummaryBadges, isStillActive);
    } else {
      void renderAdminCrewSecurityTab(bodyHost, isStillActive);
    }
  };

  fbTabBtn.addEventListener("click", () => {
    activeTab = "feedback";
    renderAdminView();
  });
  flightTabBtn.addEventListener("click", () => {
    activeTab = "flight";
    renderAdminView();
  });
  costsTabBtn.addEventListener("click", () => {
    activeTab = "costs";
    renderAdminView();
  });
  crewTabBtn.addEventListener("click", () => {
    activeTab = "crew";
    renderAdminView();
  });

  onAppEvent("admin_session_changed", () => {
    if (!container.classList.contains("hidden")) {
      renderAdminView();
    }
  });

  onAppEvent("navigate", ({ page }) => {
    if (page === "admin") {
      renderAdminView();
    }
  });

  if (!container.classList.contains("hidden")) {
    renderAdminView();
  }
}
