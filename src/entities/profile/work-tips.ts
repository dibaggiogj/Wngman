import { IDB_STORES } from "@shared/config/constants";
import { broadcastTabStoreMutation } from "@shared/lib/tab-sync";
import { idbGet, idbPut } from "@shared/storage/idb";

export type WorkScreenTipsMode = "show" | "hide";

export const WORK_TIPS_IDB_KEY = "work_screen_tips_v1" as const;

export interface StoredWorkScreenTipsRecord {
  readonly key: typeof WORK_TIPS_IDB_KEY;
  readonly mode: WorkScreenTipsMode;
  readonly updatedAt: number;
}

let cachedMode: WorkScreenTipsMode = "show";
const changeListeners = new Set<(mode: WorkScreenTipsMode) => void>();

export function sanitizeWorkScreenTipsMode(
  raw: unknown
): WorkScreenTipsMode {
  return raw === "hide" ? "hide" : "show";
}

function applyWorkTipsBodyClass(mode: WorkScreenTipsMode): void {
  if (typeof document !== "undefined" && document.body) {
    document.body.classList.toggle("work-tips-hidden", mode === "hide");
    document.body.dataset.workTips = mode;
  }
}

function notifyWorkTipsListeners(mode: WorkScreenTipsMode): void {
  for (const fn of Array.from(changeListeners)) {
    try {
      fn(mode);
    } catch {
      // Isolate subscriber errors
    }
  }
}

export async function initWorkScreenTipsStore(): Promise<WorkScreenTipsMode> {
  const stored = await idbGet<Partial<StoredWorkScreenTipsRecord>>(
    IDB_STORES.PROFILE_PREFS,
    WORK_TIPS_IDB_KEY
  );
  cachedMode = sanitizeWorkScreenTipsMode(stored?.mode);
  applyWorkTipsBodyClass(cachedMode);
  notifyWorkTipsListeners(cachedMode);
  return cachedMode;
}

export function getWorkScreenTipsMode(): WorkScreenTipsMode {
  return cachedMode;
}

export function areWorkScreenTipsShown(): boolean {
  return cachedMode === "show";
}

export async function setWorkScreenTipsMode(
  nextRaw: unknown
): Promise<WorkScreenTipsMode> {
  const mode = sanitizeWorkScreenTipsMode(nextRaw);
  const record: StoredWorkScreenTipsRecord = {
    key: WORK_TIPS_IDB_KEY,
    mode,
    updatedAt: Date.now()
  };
  await idbPut(IDB_STORES.PROFILE_PREFS, record);
  cachedMode = mode;
  applyWorkTipsBodyClass(mode);
  notifyWorkTipsListeners(mode);
  broadcastTabStoreMutation("profile");
  return mode;
}

export function onWorkScreenTipsChange(
  listener: (mode: WorkScreenTipsMode) => void
): () => void {
  changeListeners.add(listener);
  return (): void => {
    changeListeners.delete(listener);
  };
}

/**
 * Tags an optional tutorial / setup guide block (NEVER mandatory safety, math,
 * or hardware disclosures) with `data-work-tip="true"` and an optional quiet
 * `HIDE TIPS IN PROFILE → DISPLAY` footer.
 */
export function tagOptionalWorkTipBlock(
  el: HTMLElement,
  options?: { readonly appendFooter?: boolean }
): void {
  el.dataset.workTip = "true";
  if (options?.appendFooter && !el.querySelector(".work-tips-footer")) {
    const footer = document.createElement("div");
    footer.className = "work-tips-footer sentence-case";
    footer.textContent = "Hide tips in Display & Experience above.";
    el.appendChild(footer);
  }
}
