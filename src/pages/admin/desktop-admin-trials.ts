import { handleAdminAuthFailure } from "@pages/admin/admin-auth";
import { apiFetchJson } from "@shared/lib/http";
import {
  createDomBtn,
  createDomEl,
  setNonLoginAutofillOff
} from "@shared/ui/dom";
import { showToast } from "@shared/ui/toast-modal";
import { setTwoDisplayHeading } from "@shared/ui/two-display-text";

export type AdminTrialDurationOption = 90 | 60 | 30 | 14 | 0;

export interface AdminTrialSettingsPayload {
  readonly settings: {
    readonly durationDays: AdminTrialDurationOption;
    readonly spaceJoinVelocityCap30d: number;
    readonly paidFirstThresholdPct: number;
    readonly updatedAt: number;
  };
  readonly passCounts: {
    readonly AUTO_TRIAL: number;
    readonly INDIVIDUAL: number;
    readonly SPONSORED: number;
  };
}

const DURATION_OPTIONS: ReadonlyArray<{
  readonly days: AdminTrialDurationOption;
  readonly label: string;
}> = [
  { days: 90, label: "90D" },
  { days: 60, label: "60D" },
  { days: 30, label: "30D" },
  { days: 14, label: "14D" },
  { days: 0, label: "PAUSED" }
];

function makeNonPiiStatBox(
  id: string,
  label: string,
  value: number
): HTMLElement {
  const box = createDomEl("div", "admin-stat-box");
  box.id = id;
  const lbl = createDomEl("div", "admin-stat-label", label);
  const val = createDomEl("div", "admin-stat-val", String(Math.max(0, value)));
  box.append(lbl, val);
  return box;
}

function makeNumericField(
  id: string,
  labelText: string,
  initialValue: number,
  placeholder: string
): { readonly wrap: HTMLElement; readonly input: HTMLInputElement } {
  const wrap = createDomEl("div", "field-group");
  const lbl = createDomEl("label", undefined, labelText);
  lbl.htmlFor = id;
  const input = createDomEl("input");
  input.id = id;
  input.type = "text";
  input.inputMode = "numeric";
  setNonLoginAutofillOff(input);
  input.value = String(initialValue);
  input.placeholder = placeholder;
  wrap.append(lbl, input);
  return { wrap, input };
}

let trialsViewSeq = 0;

export async function renderAdminTrialsPanel(
  host: HTMLElement,
  isParentActive: () => boolean = () => true
): Promise<void> {
  trialsViewSeq += 1;
  const seq = trialsViewSeq;
  host.innerHTML = "";
  host.appendChild(
    createDomEl("div", "empty-note", "LOADING PASS & TRIAL SHIELD...")
  );

  try {
    const data = await apiFetchJson<AdminTrialSettingsPayload>(
      "/api/admin/trial-settings",
      {
        auth: "admin",
        diagnosticScope: "ADMIN_TRIALS"
      }
    );
    if (seq !== trialsViewSeq || !isParentActive()) return;
    host.innerHTML = "";

    // 1. Aggregate Non-PII Pass Counts Card (Zero Names, Zero Device IDs)
    const countsCard = createDomEl("div", "admin-card");
    const countsHead = createDomEl("h2");
    setTwoDisplayHeading(
      countsHead,
      "ACTIVE PASS COUNTS",
      "(NON-PII AGGREGATE)",
      " "
    );
    const statGrid = createDomEl("div", "admin-stat-grid");
    statGrid.append(
      makeNonPiiStatBox(
        "stat-admin-pass-trial",
        "AUTO TRIAL PASSES",
        data.passCounts.AUTO_TRIAL
      ),
      makeNonPiiStatBox(
        "stat-admin-pass-individual",
        "INDIVIDUAL PASSES",
        data.passCounts.INDIVIDUAL
      ),
      makeNonPiiStatBox(
        "stat-admin-pass-sponsored",
        "SPONSORED PASSES",
        data.passCounts.SPONSORED
      )
    );
    countsCard.append(countsHead, statGrid);

    // 2. Live Trial Duration, 30D Space Velocity & Paid-First Flight Guard Card
    const policyCard = createDomEl("div", "admin-card");
    const policyHead = createDomEl("h2");
    setTwoDisplayHeading(
      policyHead,
      "TRIAL ABUSE SHIELD",
      "PAID-FIRST FLIGHT GUARD",
      " & "
    );

    let selectedDuration: AdminTrialDurationOption =
      DURATION_OPTIONS.some((o) => o.days === data.settings.durationDays)
        ? data.settings.durationDays
        : 90;

    const durSection = createDomEl("div", "field-group");
    const durLabel = createDomEl(
      "label",
      undefined,
      "AUTO-TRIAL DURATION / ENROLLMENT POLICY"
    );
    const durGrid = createDomEl("div");
    durGrid.id = "admin-trial-duration-grid";
    durGrid.style.display = "grid";
    durGrid.style.gridTemplateColumns = "repeat(auto-fit, minmax(78px, 1fr))";
    durGrid.style.gap = "8px";

    const durBtns = new Map<AdminTrialDurationOption, HTMLButtonElement>();
    const syncDurationActive = (): void => {
      for (const [days, btn] of durBtns.entries()) {
        const isAct = days === selectedDuration;
        btn.classList.toggle("active", isAct);
        btn.setAttribute("aria-pressed", isAct ? "true" : "false");
      }
    };

    for (const opt of DURATION_OPTIONS) {
      const btn = createDomBtn(
        "fb-chip-btn",
        opt.label,
        () => {
          selectedDuration = opt.days;
          syncDurationActive();
        },
        `btn-trial-dur-${opt.days}`
      );
      durBtns.set(opt.days, btn);
      durGrid.appendChild(btn);
    }
    syncDurationActive();
    durSection.append(durLabel, durGrid);

    const formGrid = createDomEl("div", "admin-form-grid");
    const velocityField = makeNumericField(
      "inp-admin-trial-velocity",
      "30D SPACE JOIN VELOCITY CAP (2-500)",
      data.settings.spaceJoinVelocityCap30d,
      "E.G., 25"
    );
    const paidFirstField = makeNumericField(
      "inp-admin-trial-paid-pct",
      "PAID-FIRST FLIGHT QUOTA THRESHOLD % (10-100)",
      data.settings.paidFirstThresholdPct,
      "E.G., 80"
    );
    formGrid.append(velocityField.wrap, paidFirstField.wrap);

    const callout = createDomEl(
      "div",
      "admin-helper-callout",
      "AUTO-TRIAL LIVE FLIGHT LOOKUPS DEGRADE CLEANLY TO MANUAL ENTRY ABOVE THIS MONTHLY QUOTA % WHILE INDIVIDUAL & SPONSORED PASSES REMAIN LIVE."
    );

    const saveBtn = createDomBtn(
      "btn-primary",
      "SAVE TRIAL & SHIELD SETTINGS",
      () => {
        const rawVel = Number(velocityField.input.value.trim());
        const rawPct = Number(paidFirstField.input.value.trim());
        if (
          !Number.isInteger(rawVel) ||
          rawVel < 2 ||
          rawVel > 500
        ) {
          showToast("VELOCITY CAP MUST BE AN INTEGER FROM 2 TO 500", "error");
          return;
        }
        if (
          !Number.isInteger(rawPct) ||
          rawPct < 10 ||
          rawPct > 100
        ) {
          showToast("PAID-FIRST THRESHOLD MUST BE 10% TO 100%", "error");
          return;
        }

        saveBtn.disabled = true;
        void (async () => {
          try {
            await apiFetchJson("/api/admin/trial-settings", {
              method: "POST",
              auth: "admin",
              body: {
                durationDays: selectedDuration,
                spaceJoinVelocityCap30d: rawVel,
                paidFirstThresholdPct: rawPct
              },
              diagnosticScope: "ADMIN_TRIALS"
            });
            showToast("TRIAL & SHIELD SETTINGS UPDATED", "success");
            await renderAdminTrialsPanel(host, isParentActive);
          } catch (err: unknown) {
            saveBtn.disabled = false;
            if (!handleAdminAuthFailure(err)) {
              showToast("FAILED TO SAVE TRIAL SETTINGS", "error");
            }
          }
        })();
      },
      "btn-admin-save-trial-settings"
    );

    policyCard.append(policyHead, durSection, formGrid, callout, saveBtn);
    host.append(countsCard, policyCard);
  } catch (err: unknown) {
    if (seq !== trialsViewSeq || !isParentActive()) return;
    if (handleAdminAuthFailure(err)) return;
    host.innerHTML = "";
    host.appendChild(
      createDomEl(
        "div",
        "admin-error",
        "UNABLE TO LOAD PASS & TRIAL SHIELD SETTINGS"
      )
    );
  }
}
