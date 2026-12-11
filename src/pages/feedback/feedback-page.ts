import { getHomeStation3 } from "@entities/profile/store";
import {
  APP_VERSION,
  FEEDBACK_RATING_CATEGORIES
} from "@shared/config/constants";
import { buildDiagnosticsReport } from "@shared/lib/diagnostics";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import { apiFetchJson } from "@shared/lib/http";
import { createUiIcon } from "@shared/ui/icons";
import { showToast } from "@shared/ui/toast-modal";
import {
  setNonDanglingText,
  setTwoDisplayHeading
} from "@shared/ui/two-display-text";

type FeedbackTabKind = "FEEDBACK" | "BUG" | "FEATURE";
type BugSeverity = "LOW" | "MEDIUM" | "HIGH";

interface FeedbackSubmitResponse {
  readonly ok: boolean;
  readonly id?: string;
}

export function mountFeedbackPage(container: HTMLElement): void {
  container.innerHTML = "";

  let activeTab: FeedbackTabKind = "FEEDBACK";
  let bugSeverity: BugSeverity = "MEDIUM";
  let attachDiagnostics = true;
  let submitting = false;

  const ratings: Record<string, number> = {};
  for (const cat of FEEDBACK_RATING_CATEGORIES) {
    ratings[cat.id] = 0;
  }

  // Unified Sub-Page Top Bar: Far-Left Crisp White `[ ← PROFILE ] | FEEDBACK & SUPPORT` (WP-4 / G-6)
  const header = document.createElement("div");
  header.className = "lib-subview-bar fb-top-bar";
  header.dataset.singleRow = "true";

  const backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.id = "btn-feedback-back-profile";
  backBtn.className = "btn-secondary lib-subview-back-btn";
  const backLabel = document.createElement("span");
  backLabel.textContent = "PROFILE";
  backBtn.append(createUiIcon("arrowLeft"), backLabel);
  backBtn.addEventListener("click", () =>
    emitAppEvent("navigate", { page: "profile" })
  );

  const titleEl = document.createElement("h1");
  titleEl.className = "lib-subview-title fb-page-title";
  titleEl.textContent = "FEEDBACK & SUPPORT";

  header.append(backBtn, titleEl);

  // Calm Offline Notice
  const offlineBanner = document.createElement("div");
  offlineBanner.className = "wx-offline-badge is-offline hidden";
  setTwoDisplayHeading(
    offlineBanner,
    "DEVICE OFFLINE",
    "RECONNECT TO WI-FI OR CELLULAR BEFORE SENDING",
    " — "
  );

  // 3-Tab Selector Bar (G-1 Flat Vertical-Divider Tabs)
  const tabsBar = document.createElement("div");
  tabsBar.className = "fb-tabs-bar";
  tabsBar.dataset.singleRow = "true";

  const fbTabBtn = document.createElement("button");
  fbTabBtn.type = "button";
  fbTabBtn.className = "fb-tab-btn active";
  fbTabBtn.textContent = "FEEDBACK";

  const bugTabBtn = document.createElement("button");
  bugTabBtn.type = "button";
  bugTabBtn.className = "fb-tab-btn";
  bugTabBtn.textContent = "REPORT BUG";

  const featTabBtn = document.createElement("button");
  featTabBtn.type = "button";
  featTabBtn.className = "fb-tab-btn";
  featTabBtn.textContent = "FEATURE REQUEST";

  tabsBar.append(fbTabBtn, bugTabBtn, featTabBtn);

  // Form Section (G-5 Unboxed Canvas Section)
  const formCard = document.createElement("div");
  formCard.className = "fb-form-stack";

  const dynamicSection = document.createElement("div");
  dynamicSection.className = "fb-dynamic-section";

  const subjectGroup = document.createElement("div");
  subjectGroup.className = "field-group hidden";
  const subjectLbl = document.createElement("label");
  subjectLbl.textContent = "SUMMARY TITLE";
  const subjectInput = document.createElement("input");
  subjectInput.type = "text";
  subjectInput.maxLength = 100;
  subjectInput.placeholder = "SHORT SUMMARY...";
  subjectGroup.append(subjectLbl, subjectInput);

  const msgGroup = document.createElement("div");
  msgGroup.className = "field-group";
  const msgLbl = document.createElement("label");
  msgLbl.textContent = "DETAILS / COMMENTS";
  const msgTextarea = document.createElement("textarea");
  msgTextarea.rows = 5;
  msgTextarea.maxLength = 2_000;
  msgTextarea.placeholder = "SHARE WHAT WORKS WELL OR WHAT NEEDS IMPROVEMENT...";
  msgGroup.append(msgLbl, msgTextarea);

  // Left-aligned Diagnostics Checkbox (WP-4)
  const diagLabel = document.createElement("label");
  diagLabel.className = "backup-cert-toggle-row fb-diag-checkbox hidden";
  const diagCheckbox = document.createElement("input");
  diagCheckbox.type = "checkbox";
  diagCheckbox.id = "chk-feedback-attach-diagnostics";
  diagCheckbox.checked = attachDiagnostics;
  const diagText = document.createElement("span");
  diagText.textContent = "INCLUDE SANITIZED DIAGNOSTICS";
  diagLabel.append(diagCheckbox, diagText);

  const submitBtn = document.createElement("button");
  submitBtn.type = "button";
  submitBtn.id = "btn-feedback-send";
  submitBtn.className = "btn-primary btn-full";
  submitBtn.textContent = "SEND FEEDBACK";

  formCard.append(
    dynamicSection,
    subjectGroup,
    msgGroup,
    diagLabel,
    submitBtn
  );

  container.append(header, offlineBanner, tabsBar, formCard);

  const getSendVerb = (): string => {
    if (activeTab === "BUG") return "SEND BUG REPORT";
    if (activeTab === "FEATURE") return "SEND REQUEST";
    return "SEND FEEDBACK";
  };

  const updateOfflineBanner = (): void => {
    const offline = typeof navigator !== "undefined" && !navigator.onLine;
    offlineBanner.classList.toggle("hidden", !offline);
  };

  const renderFormMode = (): void => {
    updateOfflineBanner();
    fbTabBtn.classList.toggle("active", activeTab === "FEEDBACK");
    bugTabBtn.classList.toggle("active", activeTab === "BUG");
    featTabBtn.classList.toggle("active", activeTab === "FEATURE");
    if (!submitting) {
      submitBtn.textContent = getSendVerb();
    }

    dynamicSection.innerHTML = "";

    if (activeTab === "FEEDBACK") {
      subjectGroup.classList.add("hidden");
      diagLabel.classList.add("hidden");
      setTwoDisplayHeading(
        msgLbl,
        "COMMENTS / SUGGESTIONS",
        "(OPTIONAL IF RATING STARS)",
        " "
      );
      msgTextarea.placeholder =
        "SHARE HOW DOWNLOCK HUD PERFORMS ON THE LINE OR IN THE HANGAR...";

      const ratingsList = document.createElement("div");
      ratingsList.className = "fb-star-list";

      for (const cat of FEEDBACK_RATING_CATEGORIES) {
        const row = document.createElement("div");
        row.className = "star-row";

        const lbl = document.createElement("span");
        lbl.className = "star-row-label";
        setNonDanglingText(lbl, cat.label);

        const starsWrap = document.createElement("div");
        starsWrap.className = "star-buttons";
        starsWrap.dataset.singleRow = "true";
        const currentScore = ratings[cat.id] ?? 0;

        for (let star = 1; star <= 5; star++) {
          const isLit = star <= currentScore;
          const sBtn = document.createElement("button");
          sBtn.type = "button";
          sBtn.className = isLit ? "star-btn lit" : "star-btn";
          sBtn.appendChild(createUiIcon("star", { filled: isLit }));
          sBtn.setAttribute("aria-label", `${cat.label} ${star} STARS`);
          sBtn.addEventListener("click", () => {
            ratings[cat.id] = ratings[cat.id] === star ? 0 : star;
            renderFormMode();
          });
          starsWrap.appendChild(sBtn);
        }

        row.append(lbl, starsWrap);
        ratingsList.appendChild(row);
      }
      dynamicSection.appendChild(ratingsList);
      return;
    }

    if (activeTab === "BUG") {
      subjectGroup.classList.remove("hidden");
      subjectLbl.textContent = "BUG SUMMARY";
      subjectInput.placeholder = "E.G., CAMERA BUTTON CLIPPED";
      msgLbl.textContent = "STEPS TO REPRODUCE";
      msgTextarea.placeholder =
        "DESCRIBE WHAT PAGE / BUTTON YOU TAPPED AND WHAT HAPPENED...";

      const sevGroup = document.createElement("div");
      sevGroup.className = "field-group";
      const sevLbl = document.createElement("label");
      sevLbl.textContent = "SEVERITY";

      const sevRow = document.createElement("div");
      sevRow.className = "severity-row";
      for (const level of ["LOW", "MEDIUM", "HIGH"] as const) {
        const pill = document.createElement("button");
        pill.type = "button";
        pill.className =
          bugSeverity === level ? "sev-pill active" : "sev-pill";
        pill.textContent = level;
        pill.addEventListener("click", () => {
          bugSeverity = level;
          renderFormMode();
        });
        sevRow.appendChild(pill);
      }
      sevGroup.append(sevLbl, sevRow);
      dynamicSection.appendChild(sevGroup);

      diagCheckbox.checked = attachDiagnostics;
      diagLabel.classList.remove("hidden");
      return;
    }

    // FEATURE REQUEST
    subjectGroup.classList.remove("hidden");
    diagLabel.classList.add("hidden");
    subjectLbl.textContent = "FEATURE IDEA TITLE";
    subjectInput.placeholder = "E.G., NEW CALCULATOR OR WORKFLOW ENHANCEMENT";
    msgLbl.textContent = "HOW IT HELPS MECHANICS";
    msgTextarea.placeholder =
      "DESCRIBE HOW THIS FEATURE WOULD SAVE TIME OR IMPROVE SAFETY...";
  };

  diagCheckbox.addEventListener("change", () => {
    attachDiagnostics = diagCheckbox.checked;
  });

  fbTabBtn.addEventListener("click", () => {
    activeTab = "FEEDBACK";
    renderFormMode();
  });
  bugTabBtn.addEventListener("click", () => {
    activeTab = "BUG";
    renderFormMode();
  });
  featTabBtn.addEventListener("click", () => {
    activeTab = "FEATURE";
    renderFormMode();
  });

  submitBtn.addEventListener("click", () => {
    if (submitting) return;
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      showToast("OFFLINE — CONNECT TO SEND FEEDBACK", "info");
      updateOfflineBanner();
      return;
    }

    const titleText = subjectInput.value.trim();
    const messageText = msgTextarea.value.trim();
    const ratedCount = Object.values(ratings).filter((v) => v > 0).length;

    if (activeTab === "FEEDBACK" && !messageText && ratedCount === 0) {
      showToast("SELECT AT LEAST ONE STAR RATING OR ENTER A COMMENT", "error");
      return;
    }
    if (activeTab !== "FEEDBACK" && (!titleText || !messageText)) {
      showToast("ENTER BOTH A SUMMARY TITLE AND DETAILS", "error");
      return;
    }

    submitting = true;
    submitBtn.disabled = true;
    submitBtn.textContent = "SENDING...";

    void (async () => {
      try {
        const diagnostics =
          activeTab === "BUG" && attachDiagnostics
            ? await buildDiagnosticsReport()
            : "";

        await apiFetchJson<FeedbackSubmitResponse>("/api/feedback", {
          method: "POST",
          auth: "public",
          body: {
            category: activeTab,
            station: getHomeStation3() || "---",
            appVersion: APP_VERSION,
            title: titleText.toUpperCase(),
            message: messageText,
            ...(activeTab === "FEEDBACK" ? { ratings } : {}),
            ...(activeTab === "BUG" ? { severity: bugSeverity, diagnostics } : {})
          },
          diagnosticScope: "FEEDBACK"
        });

        subjectInput.value = "";
        msgTextarea.value = "";
        for (const cat of FEEDBACK_RATING_CATEGORIES) {
          ratings[cat.id] = 0;
        }
        showToast("THANK YOU — SUBMISSION RECEIVED", "success");
        renderFormMode();
      } catch (err: unknown) {
        showToast(
          err instanceof Error ? err.message : "COULD NOT SEND WHILE OFFLINE",
          "error"
        );
      } finally {
        submitting = false;
        submitBtn.disabled = false;
        submitBtn.textContent = getSendVerb();
      }
    })();
  });

  onAppEvent("navigate", ({ page }) => {
    if (page === "feedback") {
      renderFormMode();
    }
  });

  if (typeof window !== "undefined") {
    window.addEventListener("online", updateOfflineBanner);
    window.addEventListener("offline", updateOfflineBanner);
  }

  renderFormMode();
}
