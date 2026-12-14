import { handleAdminAuthFailure } from "@pages/admin/admin-auth";
import { renderAdminCrewGroupsSubTab } from "@pages/admin/admin-crew-groups";
import { renderAdminSendTemplateSubTab } from "@pages/admin/admin-send-template";
import { apiFetchJson } from "@shared/lib/http";
import { showToast } from "@shared/ui/toast-modal";
import {
  setNonDanglingText,
  setTwoDisplayHeading
} from "@shared/ui/two-display-text";

interface AdminApiSettingsPayload {
  readonly settings: {
    readonly provider: string;
    readonly monthlyUnitCap: number;
    readonly fidsCacheMinutes: number;
    readonly tailCacheMinutes: number;
  };
  readonly usage: {
    readonly month: string;
    readonly units: number;
    readonly lookups: number;
    readonly boards: number;
  };
}

interface CostLedgerEntry {
  readonly id: string;
  readonly billing_month: string;
  readonly vendor: string;
  readonly billing_date: string;
  readonly invoice_ref: string;
  readonly amount: number;
  readonly status: string;
  readonly notes: string;
}

interface AdminCostsPayload {
  readonly entries: readonly CostLedgerEntry[];
}

function makeStatBox(label: string, value: string): HTMLElement {
  const box = document.createElement("div");
  box.className = "admin-stat-box";
  const l = document.createElement("div");
  l.className = "admin-stat-label";
  l.textContent = label;
  const v = document.createElement("div");
  v.className = "admin-stat-val";
  v.textContent = value;
  box.append(l, v);
  return box;
}

let adminSubViewSeq = 0;

export async function renderAdminFlightQuotaTab(
  host: HTMLElement,
  isParentActive: () => boolean = () => true
): Promise<void> {
  adminSubViewSeq += 1;
  const seq = adminSubViewSeq;
  host.innerHTML = `<div class="empty-note">LOADING FLIGHT API QUOTA...</div>`;
  try {
    const data = await apiFetchJson<AdminApiSettingsPayload>(
      "/api/admin/api-settings",
      { auth: "admin", diagnosticScope: "ADMIN_QUOTA" }
    );
    if (seq !== adminSubViewSeq || !isParentActive()) return;
    host.innerHTML = "";

    const quotaCard = document.createElement("div");
    quotaCard.className = "admin-card";

    const head = document.createElement("h2");
    setTwoDisplayHeading(
      head,
      "FLIGHT API MONTHLY QUOTA",
      `(${data.usage.month})`,
      " "
    );

    const cap = Math.max(1, data.settings.monthlyUnitCap || 4800);
    const pct = Math.min(100, Math.round((data.usage.units / cap) * 100));

    const statGrid = document.createElement("div");
    statGrid.className = "admin-stat-grid";
    statGrid.append(
      makeStatBox("UNITS CONSUMED", `${data.usage.units} / ${cap} (${pct}%)`),
      makeStatBox("STATION FIDS BOARDS", String(data.usage.boards)),
      makeStatBox("SINGLE-TAIL FALLBACKS", String(data.usage.lookups))
    );

    const barTrack = document.createElement("div");
    barTrack.className = "quota-bar-track";
    const barFill = document.createElement("div");
    barFill.className =
      pct >= 90
        ? "quota-bar-fill danger"
        : pct >= 75
          ? "quota-bar-fill warn"
          : "quota-bar-fill";
    barFill.style.width = `${pct}%`;
    barTrack.appendChild(barFill);

    quotaCard.append(head, statGrid, barTrack);

    const cfgCard = document.createElement("div");
    cfgCard.className = "admin-card";
    const cfgHead = document.createElement("h2");
    setTwoDisplayHeading(
      cfgHead,
      "UPSTREAM PROVIDER",
      "EDGE CACHE TUNING",
      " & "
    );

    const formGrid = document.createElement("div");
    formGrid.className = "admin-form-grid";

    const provSelect = document.createElement("select");
    for (const p of ["APIMARKET", "RAPIDAPI", "DIRECT"]) {
      const opt = document.createElement("option");
      opt.value = p;
      opt.textContent = `PROVIDER: ${p}`;
      provSelect.appendChild(opt);
    }
    provSelect.value = (data.settings.provider || "APIMARKET").toUpperCase();

    const makeAdminNumInput = (
      val: string,
      placeholder: string,
      mode: "numeric" | "decimal" = "numeric"
    ): HTMLInputElement => {
      const inp = document.createElement("input");
      inp.type = "text";
      inp.inputMode = mode;
      inp.autocomplete = "off";
      inp.setAttribute("autocorrect", "off");
      inp.spellcheck = false;
      if (val) inp.value = val;
      inp.placeholder = placeholder;
      return inp;
    };

    const capInput = makeAdminNumInput(String(cap), "MONTHLY UNIT CAP (4800)");
    const fidsInput = makeAdminNumInput(
      String(data.settings.fidsCacheMinutes || 15),
      "FIDS CACHE MINUTES (15)"
    );
    const tailInput = makeAdminNumInput(
      String(data.settings.tailCacheMinutes || 5),
      "TAIL CACHE MINUTES (5)"
    );

    formGrid.append(provSelect, capInput, fidsInput, tailInput);

    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "btn-primary";
    saveBtn.textContent = "SAVE FLIGHT API SETTINGS";
    saveBtn.addEventListener("click", () => {
      void (async () => {
        try {
          await apiFetchJson("/api/admin/api-settings", {
            method: "PUT",
            auth: "admin",
            body: {
              provider: provSelect.value,
              monthlyUnitCap: Math.max(
                100,
                Math.min(5_000_000, Number(capInput.value) || 4800)
              ),
              fidsCacheMinutes: Number(fidsInput.value) || 15,
              tailCacheMinutes: Number(tailInput.value) || 5
            },
            diagnosticScope: "ADMIN_QUOTA"
          });
          showToast("FLIGHT API SETTINGS UPDATED", "success");
          void renderAdminFlightQuotaTab(host, isParentActive);
        } catch (err: unknown) {
          if (!handleAdminAuthFailure(err)) {
            showToast("FAILED TO SAVE SETTINGS", "error");
          }
        }
      })();
    });

    cfgCard.append(cfgHead, formGrid, saveBtn);
    host.append(quotaCard, cfgCard);
  } catch (err: unknown) {
    if (seq !== adminSubViewSeq || !isParentActive()) return;
    if (handleAdminAuthFailure(err)) return;
    host.innerHTML = `<div class="admin-error">UNABLE TO LOAD FLIGHT API QUOTA</div>`;
  }
}

export async function renderAdminCostsTab(
  host: HTMLElement,
  onSummaryChanged: () => void,
  isParentActive: () => boolean = () => true
): Promise<void> {
  adminSubViewSeq += 1;
  const seq = adminSubViewSeq;
  host.innerHTML = `<div class="empty-note">LOADING COSTS LEDGER...</div>`;
  try {
    const data = await apiFetchJson<AdminCostsPayload>("/api/admin/costs", {
      auth: "admin",
      diagnosticScope: "ADMIN_COSTS"
    });
    if (seq !== adminSubViewSeq || !isParentActive()) return;
    host.innerHTML = "";

    const addCard = document.createElement("div");
    addCard.className = "admin-card";
    const addHead = document.createElement("h2");
    setNonDanglingText(addHead, "LOG INFRASTRUCTURE INVOICE / EXPENSE");

    const formGrid = document.createElement("div");
    formGrid.className = "admin-form-grid";

    const vendorIn = document.createElement("input");
    vendorIn.type = "text";
    vendorIn.placeholder = "VENDOR (CLOUDFLARE, FLIGHT API...)";

    const dateIn = document.createElement("input");
    dateIn.type = "date";
    dateIn.value = new Date().toISOString().slice(0, 10);

    const amtIn = document.createElement("input");
    amtIn.type = "text";
    amtIn.inputMode = "decimal";
    amtIn.autocomplete = "off";
    amtIn.setAttribute("autocorrect", "off");
    amtIn.spellcheck = false;
    amtIn.placeholder = "AMOUNT USD (E.G., 5.00)";

    const refIn = document.createElement("input");
    refIn.type = "text";
    refIn.placeholder = "INVOICE # / NOTES";

    formGrid.append(vendorIn, dateIn, amtIn, refIn);

    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "btn-primary";
    addBtn.textContent = "+ ADD EXPENSE ENTRY";
    addBtn.addEventListener("click", () => {
      if (!vendorIn.value.trim()) {
        showToast("ENTER VENDOR NAME", "error");
        return;
      }
      void (async () => {
        try {
          await apiFetchJson("/api/admin/costs/entry", {
            method: "POST",
            auth: "admin",
            body: {
              billing_month: dateIn.value.slice(0, 7),
              vendor: vendorIn.value.trim().toUpperCase(),
              billing_date: dateIn.value,
              invoice_ref: refIn.value.trim().toUpperCase(),
              amount: Number(amtIn.value) || 0,
              status: "UNSUBMITTED",
              notes: refIn.value.trim()
            },
            diagnosticScope: "ADMIN_COSTS"
          });
          showToast("EXPENSE LOGGED", "success");
          onSummaryChanged();
          void renderAdminCostsTab(host, onSummaryChanged, isParentActive);
        } catch (err: unknown) {
          if (!handleAdminAuthFailure(err)) showToast("SAVE FAILED", "error");
        }
      })();
    });

    addCard.append(addHead, formGrid, addBtn);
    host.appendChild(addCard);

    const listWrap = document.createElement("div");
    listWrap.className = "admin-list";

    for (const entry of data.entries) {
      const row = document.createElement("div");
      row.className = "admin-list-item";

      const top = document.createElement("div");
      top.className = "admin-item-head";
      const title = document.createElement("span");
      title.className = "admin-item-title";
      setTwoDisplayHeading(
        title,
        entry.vendor,
        `$${Number(entry.amount).toFixed(2)}`,
        " — "
      );
      const dateSpan = document.createElement("span");
      dateSpan.className = "muted";
      dateSpan.textContent = `${entry.billing_date} ${entry.invoice_ref ? `• ${entry.invoice_ref}` : ""}`;
      top.append(title, dateSpan);

      const actions = document.createElement("div");
      actions.className = "admin-item-actions";

      const stSelect = document.createElement("select");
      stSelect.className = "admin-inline-select";
      for (const st of ["UNSUBMITTED", "SUBMITTED", "REIMBURSED"]) {
        const opt = document.createElement("option");
        opt.value = st;
        opt.textContent = st;
        stSelect.appendChild(opt);
      }
      stSelect.value = entry.status || "UNSUBMITTED";
      stSelect.addEventListener("change", () => {
        void apiFetchJson("/api/admin/costs/entry", {
          method: "POST",
          auth: "admin",
          body: { ...entry, status: stSelect.value },
          diagnosticScope: "ADMIN_COSTS"
        })
          .then(() => onSummaryChanged())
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
        void apiFetchJson(
          `/api/admin/costs/entry?id=${encodeURIComponent(entry.id)}`,
          { method: "DELETE", auth: "admin", diagnosticScope: "ADMIN_COSTS" }
        )
          .then(() => {
            onSummaryChanged();
            void renderAdminCostsTab(host, onSummaryChanged, isParentActive);
          })
          .catch((err: unknown) => {
            if (!handleAdminAuthFailure(err)) {
              showToast("DELETE FAILED", "error");
            }
          });
      });

      actions.append(stSelect, delBtn);
      row.append(top, actions);
      listWrap.appendChild(row);
    }

    host.appendChild(listWrap);
  } catch (err: unknown) {
    if (seq !== adminSubViewSeq || !isParentActive()) return;
    if (handleAdminAuthFailure(err)) return;
    host.innerHTML = `<div class="admin-error">UNABLE TO LOAD COSTS LEDGER</div>`;
  }
}

export async function renderAdminCrewSecurityTab(
  host: HTMLElement,
  isParentActive: () => boolean = () => true
): Promise<void> {
  if (!isParentActive()) return;
  host.innerHTML = "";
  let activeSubTab: "groups" | "template" = "groups";
  let subSeq = 0;

  const subTabBar = document.createElement("div");
  subTabBar.className = "admin-subtab-bar";

  const groupsBtn = document.createElement("button");
  groupsBtn.type = "button";
  groupsBtn.className = "mode-tab-btn active";
  groupsBtn.id = "btn-admin-subtab-groups";
  groupsBtn.textContent = "CREW GROUPS";

  const templateBtn = document.createElement("button");
  templateBtn.type = "button";
  templateBtn.className = "mode-tab-btn";
  templateBtn.id = "btn-admin-subtab-template";
  templateBtn.textContent = "SEND TEMPLATE";

  subTabBar.append(groupsBtn, templateBtn);

  const subHost = document.createElement("div");
  subHost.style.display = "flex";
  subHost.style.flexDirection = "column";
  subHost.style.gap = "12px";

  host.append(subTabBar, subHost);

  const syncSubTab = (): void => {
    subSeq += 1;
    const expectedSub = subSeq;
    const isActiveSub = (): boolean => isParentActive() && expectedSub === subSeq;
    groupsBtn.classList.toggle("active", activeSubTab === "groups");
    templateBtn.classList.toggle("active", activeSubTab === "template");
    if (activeSubTab === "groups") {
      void renderAdminCrewGroupsSubTab(subHost, isActiveSub);
    } else {
      void renderAdminSendTemplateSubTab(subHost);
    }
  };

  groupsBtn.addEventListener("click", () => {
    if (activeSubTab === "groups") return;
    activeSubTab = "groups";
    syncSubTab();
  });

  templateBtn.addEventListener("click", () => {
    if (activeSubTab === "template") return;
    activeSubTab = "template";
    syncSubTab();
  });

  syncSubTab();
}
