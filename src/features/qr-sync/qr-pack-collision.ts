import { buildDetachedPersonalLabel } from "@entities/docs/pack-detach";
import {
  applyPlannedLotoConfig,
  getLotoConfig,
  planMergedLotoConfig,
  type LotoActionTypeDef,
  type LotoConfigRecord,
  type LotoCustomFieldDef
} from "@entities/loto-config/store";
import type { DoorCardDefinition } from "@shared/config/fleets";
import { makeId } from "@shared/lib/format";
import { hasCompanyPackOwnership } from "@shared/lib/pack-ownership";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";
import { setNonDanglingText, setTwoDisplayHeading } from "@shared/ui/two-display-text";

function detachCollidingLotoEntry(
  id: string,
  rawLabel: unknown,
  maxLen: number,
  existing: readonly { readonly id: string; readonly label: string; readonly packId?: string }[],
  usedLabels: Set<string>,
  idPrefix: string
): { readonly id: string; readonly label: string } | null {
  const raw = String(rawLabel ?? "").trim().toUpperCase().slice(0, maxLen);
  if (!raw) return null;
  const collides = existing.some(
    (ex) => hasCompanyPackOwnership(ex) && (ex.id === id || ex.label === raw)
  );
  const label = collides ? buildDetachedPersonalLabel(raw, usedLabels, maxLen) : raw;
  usedLabels.add(label);
  return { id: collides ? makeId(idPrefix) : id, label };
}

export async function saveQrLotoConfigAsPersonalCopy(
  incoming: Partial<LotoConfigRecord>
): Promise<LotoConfigRecord> {
  const cur = getLotoConfig();
  const typeLabels = new Set(cur.lotoTypes.map((t) => t.label));
  const fieldLabels = new Set(cur.customFields.map((f) => f.label));
  const doorLabels = new Set(cur.doorDefinitions.map((d) => d.label));

  const detachedTypes: LotoActionTypeDef[] = [];
  for (const t of incoming.lotoTypes ?? []) {
    if (!t || t.isBuiltIn) continue;
    const hit = detachCollidingLotoEntry(t.id, t.label, 36, cur.lotoTypes, typeLabels, "ltype");
    if (hit) {
      detachedTypes.push({
        ...hit,
        category: t.category === "cb" ? "cb" : "device",
        isBuiltIn: false
      });
    }
  }

  const detachedFields: LotoCustomFieldDef[] = [];
  for (const f of incoming.customFields ?? []) {
    if (!f) continue;
    const hit = detachCollidingLotoEntry(f.id, f.label, 28, cur.customFields, fieldLabels, "lfield");
    if (hit) {
      detachedFields.push({
        ...hit,
        placeholder: f.placeholder ?? hit.label,
        appliesToTypes: f.appliesToTypes ?? []
      });
    }
  }

  const detachedDoors: DoorCardDefinition[] = [];
  for (const d of incoming.doorDefinitions ?? []) {
    if (!d || d.isBuiltIn) continue;
    const hit = detachCollidingLotoEntry(d.id, d.label, 36, cur.doorDefinitions, doorLabels, "door");
    if (hit) {
      detachedDoors.push({
        ...hit,
        allFleets: Boolean(d.allFleets),
        fleets: d.fleets ?? [],
        isBuiltIn: false
      });
    }
  }

  return applyPlannedLotoConfig(
    planMergedLotoConfig(
      cur,
      {
        ...(incoming.cbDisplayFormat !== undefined
          ? { cbDisplayFormat: incoming.cbDisplayFormat }
          : {}),
        lotoTypes: detachedTypes,
        customFields: detachedFields,
        doorDefinitions: detachedDoors
      },
      Date.now()
    )
  );
}

export function buildBlindReachAsyncActions(
  cancelId: string,
  confirmId: string,
  confirmText: string,
  onClose: () => void,
  runAsync: () => Promise<void>,
  fallbackErr: string
): HTMLDivElement {
  const actions = document.createElement("div");
  actions.className = "modal-actions lib-blind-reach-actions";
  const mk = (id: string, cls: string, txt: string): HTMLButtonElement => {
    const b = document.createElement("button");
    b.type = "button";
    b.id = id;
    b.className = cls;
    b.textContent = txt;
    return b;
  };
  const cancelBtn = mk(cancelId, "btn-secondary", "CANCEL");
  cancelBtn.addEventListener("click", onClose);
  const confirmBtn = mk(confirmId, "btn-primary", confirmText);
  confirmBtn.addEventListener("click", () => {
    confirmBtn.disabled = true;
    cancelBtn.disabled = true;
    void runAsync().catch((err: unknown) => {
      confirmBtn.disabled = false;
      cancelBtn.disabled = false;
      showToast(err instanceof Error ? err.message : fallbackErr, "error");
    });
  });
  actions.append(cancelBtn, confirmBtn);
  return actions;
}

export function openQrCompanyCollisionModal(params: {
  readonly kindLabel: string;
  readonly itemSummary: string;
  readonly onSavePersonalCopy: () => Promise<void>;
}): void {
  openCustomModal({
    id: "modal_qr_company_collision",
    title: "COMPANY PACK ITEM LOCKED",
    size: "sm",
    closeOnBackdrop: false,
    render: (bodyEl, handle) => {
      const summaryEl = document.createElement("div");
      summaryEl.id = "qr-company-collision-summary";
      summaryEl.className = "backup-preview-summary slashed-nums";
      setTwoDisplayHeading(summaryEl, params.kindLabel, params.itemSummary || "COMPANY RECORD", " — ");

      const copyEl = document.createElement("p");
      copyEl.className = "confirm-modal-msg";
      setNonDanglingText(
        copyEl,
        "COMPANY MASTER PACK ITEMS ARE READ-ONLY AND CANNOT BE REPLACED. SAVE AN EDITABLE COPY TO YOUR PERSONAL LIBRARY INSTEAD?"
      );

      bodyEl.append(
        summaryEl,
        copyEl,
        buildBlindReachAsyncActions(
          "btn-qr-collision-cancel",
          "btn-qr-collision-save-personal",
          "SAVE AS PERSONAL COPY",
          handle.close,
          async () => {
            await params.onSavePersonalCopy();
            handle.close();
          },
          "PERSONAL COPY SAVE FAILED"
        )
      );
    }
  });
}

export function openDecodedQrCollisionModal(params: {
  readonly kindLabel?: string;
  readonly itemSummary?: string;
  readonly applyPersonalCopy: () => Promise<{ readonly ok: boolean; readonly title?: string; readonly error?: string }>;
  readonly onSavedTitle?: (title: string) => void;
}): void {
  openQrCompanyCollisionModal({
    kindLabel: params.kindLabel ?? "COMPANY ITEM",
    itemSummary: params.itemSummary ?? "COMPANY RECORD",
    onSavePersonalCopy: async () => {
      const res = await params.applyPersonalCopy();
      if (!res.ok) throw new Error(res.error ?? "PERSONAL COPY SAVE FAILED");
      const savedTitle = res.title ?? "PERSONAL COPY";
      showToast(`SAVED PERSONAL COPY: ${savedTitle}`, "success");
      params.onSavedTitle?.(savedTitle);
    }
  });
}
