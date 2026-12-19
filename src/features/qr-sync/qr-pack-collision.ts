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

function detachList<
  TIn extends { readonly id: string; readonly label: string; readonly isBuiltIn?: boolean },
  TOut
>(
  incoming: readonly TIn[] | undefined,
  existing: readonly { readonly id: string; readonly label: string; readonly packId?: string }[],
  maxLen: number,
  prefix: string,
  skipBuiltIn: boolean,
  build: (hit: { readonly id: string; readonly label: string }, raw: TIn) => TOut
): TOut[] {
  const used = new Set(existing.map((e) => e.label));
  const out: TOut[] = [];
  for (const raw of incoming ?? []) {
    if (!raw || (skipBuiltIn && raw.isBuiltIn)) continue;
    const clean = String(raw.label ?? "")
      .trim()
      .toUpperCase()
      .slice(0, maxLen);
    if (!clean) continue;
    const collides = existing.some(
      (ex) => hasCompanyPackOwnership(ex) && (ex.id === raw.id || ex.label === clean)
    );
    const label = collides ? buildDetachedPersonalLabel(clean, used, maxLen) : clean;
    used.add(label);
    out.push(build({ id: collides ? makeId(prefix) : raw.id, label }, raw));
  }
  return out;
}

export async function saveQrLotoConfigAsPersonalCopy(
  incoming: Partial<LotoConfigRecord>
): Promise<LotoConfigRecord> {
  const cur = getLotoConfig();
  return applyPlannedLotoConfig(
    planMergedLotoConfig(
      cur,
      {
        ...(incoming.cbDisplayFormat !== undefined
          ? { cbDisplayFormat: incoming.cbDisplayFormat }
          : {}),
        lotoTypes: detachList<LotoActionTypeDef, LotoActionTypeDef>(
          incoming.lotoTypes,
          cur.lotoTypes,
          36,
          "ltype",
          true,
          (hit, t) => ({
            ...hit,
            category: t.category === "cb" ? "cb" : "device",
            isBuiltIn: false
          })
        ),
        customFields: detachList<LotoCustomFieldDef, LotoCustomFieldDef>(
          incoming.customFields,
          cur.customFields,
          28,
          "lfield",
          false,
          (hit, f) => ({
            ...hit,
            placeholder: f.placeholder ?? hit.label,
            appliesToTypes: f.appliesToTypes ?? []
          })
        ),
        doorDefinitions: detachList<DoorCardDefinition, DoorCardDefinition>(
          incoming.doorDefinitions,
          cur.doorDefinitions,
          36,
          "door",
          true,
          (hit, d) => ({
            ...hit,
            allFleets: Boolean(d.allFleets),
            fleets: d.fleets ?? [],
            isBuiltIn: false
          })
        )
      },
      Date.now()
    )
  );
}

function mkQrNode<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
  id?: string
): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  if (id) n.id = id;
  n.className = className;
  if (text !== undefined) n.textContent = text;
  return n;
}

export { mkQrNode };

export function buildBlindReachAsyncActions(
  cancelId: string,
  confirmId: string,
  confirmText: string,
  onClose: () => void,
  runAsync: () => Promise<void>,
  fallbackErr: string
): HTMLDivElement {
  const actions = mkQrNode("div", "modal-actions lib-blind-reach-actions");
  const cancelBtn = mkQrNode("button", "btn-secondary", "CANCEL", cancelId);
  cancelBtn.type = "button";
  cancelBtn.addEventListener("click", onClose);
  const confirmBtn = mkQrNode("button", "btn-primary", confirmText, confirmId);
  confirmBtn.type = "button";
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
      const summaryEl = mkQrNode(
        "div",
        "backup-preview-summary slashed-nums",
        undefined,
        "qr-company-collision-summary"
      );
      setTwoDisplayHeading(
        summaryEl,
        params.kindLabel,
        params.itemSummary || "COMPANY RECORD",
        " — "
      );

      const copyEl = mkQrNode("p", "confirm-modal-msg");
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
  readonly applyPersonalCopy: () => Promise<{
    readonly ok: boolean;
    readonly title?: string;
    readonly error?: string;
  }>;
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
