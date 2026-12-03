import { getHomeStation3, updateProfile } from "@entities/profile/store";
import { openCrewInviteQrModal } from "@features/qr-sync/qr-modals";
import { handleAdminAuthFailure } from "@pages/admin/admin-auth";
import { apiFetchJson } from "@shared/lib/http";
import { openConfirmModal, showToast } from "@shared/ui/toast-modal";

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

interface CrewQrAdminPayload {
  readonly inviteVersion: number;
  readonly crewToken: string;
  readonly rotatedAt: string;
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

export async function renderAdminFlightQuotaTab(
  host: HTMLElement
): Promise<void> {
  host.innerHTML = `<div class="empty-note">LOADING FLIGHT API QUOTA...</div>`;
  try {
    const data = await apiFetchJson<AdminApiSettingsPayload>(
      "/api/admin/api-settings",
      { auth: "admin", diagnosticScope: "ADMIN_QUOTA" }
    );
    host.innerHTML = "";

    const quotaCard = document.createElement("div");
    quotaCard.className = "admin-card";

    const head = document.createElement("h2");
    head.textContent = `FLIGHT API MONTHLY QUOTA (${data.usage.month})`;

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
    cfgHead.textContent = "UPSTREAM PROVIDER & EDGE CACHE TUNING";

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

    const capInput = document.createElement("input");
    capInput.type = "number";
    capInput.value = String(cap);
    capInput.placeholder = "MONTHLY UNIT CAP (4800)";

    const fidsInput = document.createElement("input");
    fidsInput.type = "number";
    fidsInput.value = String(data.settings.fidsCacheMinutes || 15);
    fidsInput.placeholder = "FIDS CACHE MINUTES (15)";

    const tailInput = document.createElement("input");
    tailInput.type = "number";
    tailInput.value = String(data.settings.tailCacheMinutes || 5);
    tailInput.placeholder = "TAIL CACHE MINUTES (5)";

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
              monthlyUnitCap: Number(capInput.value) || 4800,
              fidsCacheMinutes: Number(fidsInput.value) || 15,
              tailCacheMinutes: Number(tailInput.value) || 5
            },
            diagnosticScope: "ADMIN_QUOTA"
          });
          showToast("FLIGHT API SETTINGS UPDATED", "success");
          void renderAdminFlightQuotaTab(host);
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
    if (handleAdminAuthFailure(err)) return;
    host.innerHTML = `<div class="admin-error">UNABLE TO LOAD FLIGHT API QUOTA</div>`;
  }
}

export async function renderAdminCostsTab(
  host: HTMLElement,
  onSummaryChanged: () => void
): Promise<void> {
  host.innerHTML = `<div class="empty-note">LOADING COSTS LEDGER...</div>`;
  try {
    const data = await apiFetchJson<AdminCostsPayload>("/api/admin/costs", {
      auth: "admin",
      diagnosticScope: "ADMIN_COSTS"
    });
    host.innerHTML = "";

    const addCard = document.createElement("div");
    addCard.className = "admin-card";
    const addHead = document.createElement("h2");
    addHead.textContent = "LOG INFRASTRUCTURE INVOICE / EXPENSE";

    const formGrid = document.createElement("div");
    formGrid.className = "admin-form-grid";

    const vendorIn = document.createElement("input");
    vendorIn.type = "text";
    vendorIn.placeholder = "VENDOR (CLOUDFLARE, FLIGHT API...)";

    const dateIn = document.createElement("input");
    dateIn.type = "date";
    dateIn.value = new Date().toISOString().slice(0, 10);

    const amtIn = document.createElement("input");
    amtIn.type = "number";
    amtIn.step = "0.01";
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
          void renderAdminCostsTab(host, onSummaryChanged);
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
      title.textContent = `${entry.vendor} — $${Number(entry.amount).toFixed(2)}`;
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
        }).then(() => onSummaryChanged());
      });

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "btn-danger-sm";
      delBtn.textContent = "DELETE";
      delBtn.addEventListener("click", () => {
        void apiFetchJson(
          `/api/admin/costs/entry?id=${encodeURIComponent(entry.id)}`,
          { method: "DELETE", auth: "admin", diagnosticScope: "ADMIN_COSTS" }
        ).then(() => {
          onSummaryChanged();
          void renderAdminCostsTab(host, onSummaryChanged);
        });
      });

      actions.append(stSelect, delBtn);
      row.append(top, actions);
      listWrap.appendChild(row);
    }

    host.appendChild(listWrap);
  } catch (err: unknown) {
    if (handleAdminAuthFailure(err)) return;
    host.innerHTML = `<div class="admin-error">UNABLE TO LOAD COSTS LEDGER</div>`;
  }
}

export async function renderAdminCrewSecurityTab(
  host: HTMLElement
): Promise<void> {
  host.innerHTML = `<div class="empty-note">LOADING CREW ACCESS STATE...</div>`;
  try {
    const info = await apiFetchJson<CrewQrAdminPayload>("/api/admin/crew-qr", {
      auth: "admin",
      diagnosticScope: "ADMIN_CREW_QR"
    });
    host.innerHTML = "";

    const card = document.createElement("div");
    card.className = "admin-card";

    const head = document.createElement("h2");
    head.textContent = "CREW INVITE QR & LEAK RECOVERY";

    const stats = document.createElement("div");
    stats.className = "admin-stat-grid";
    stats.append(
      makeStatBox("ACTIVE INVITE VERSION", `V${info.inviteVersion}`),
      makeStatBox("LAST ROTATED", info.rotatedAt || "INITIAL")
    );

    const callout = document.createElement("div");
    callout.className = "admin-helper-callout";
    callout.textContent =
      "CREW QR TOKENS REMAIN VALID INDEFINITELY SO MECHANICS NEVER HAVE TO RE-SCAN MONTHLY. ROTATING INCREMENTS THE REQUIRED VERSION AT THE CLOUDFLARE EDGE, IMMEDIATELY REVOKING ALL PREVIOUSLY SCANNED DEVICES AND OLD PRINTED WALL STICKERS.";

    const btnRow = document.createElement("div");
    btnRow.className = "admin-btn-row";

    const showQrBtn = document.createElement("button");
    showQrBtn.type = "button";
    showQrBtn.className = "btn-primary";
    showQrBtn.textContent = "SHOW / SAVE PRINTABLE CREW QR";
    showQrBtn.addEventListener("click", () => {
      void updateProfile({ crewToken: info.crewToken });
      openCrewInviteQrModal(info.crewToken, getHomeStation3());
    });

    const rotateBtn = document.createElement("button");
    rotateBtn.type = "button";
    rotateBtn.className = "btn-danger";
    rotateBtn.textContent = "ROTATE CREW INVITE QR";
    rotateBtn.addEventListener("click", () => {
      void (async () => {
        const ok = await openConfirmModal({
          title: "ROTATE CREW INVITE QR",
          message:
            "INVALIDATE ALL EXISTING CREW DEVICES & OLD WALL QR CODES IMMEDIATELY AND GENERATE A NEW CREW QR?",
          confirmLabel: "ROTATE NOW",
          cancelLabel: "CANCEL",
          tone: "danger"
        });
        if (!ok) return;
        const rotated = await apiFetchJson<CrewQrAdminPayload>(
          "/api/admin/rotate-crew",
          { method: "POST", auth: "admin", diagnosticScope: "ADMIN_CREW_QR" }
        );
        await updateProfile({ crewToken: rotated.crewToken });
        showToast(`ROTATED TO CREW QR V${rotated.inviteVersion}`, "success");
        openCrewInviteQrModal(rotated.crewToken, getHomeStation3());
        void renderAdminCrewSecurityTab(host);
      })();
    });

    btnRow.append(showQrBtn, rotateBtn);
    card.append(head, stats, callout, btnRow);
    host.appendChild(card);
  } catch (err: unknown) {
    if (handleAdminAuthFailure(err)) return;
    host.innerHTML = `<div class="admin-error">UNABLE TO LOAD CREW QR SECURITY SETTINGS</div>`;
  }
}
