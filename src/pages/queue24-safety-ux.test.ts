import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getWorkScreenTipsMode,
  initWorkScreenTipsStore,
  setWorkScreenTipsMode
} from "@entities/profile/work-tips";
import {
  buildUnifiedFullBackupZipBytes,
  buildWorkspaceBackupPayload,
  importWorkspaceJsonBackup
} from "@features/backup-io/backup-io";
import { inspectBackupFile } from "@features/backup-io/backup-inspect";
import { applyInspectedBackup } from "@features/backup-io/backup-restore-engine";
import { IDB_STORES } from "@shared/config/constants";
import { idbClear } from "@shared/storage/idb";
import { bindHoldAction } from "@shared/ui/hold-action";
import {
  dismissGlobalUndoWithoutCommit,
  flushPendingGlobalUndo,
  showGlobalUndoToast
} from "@shared/ui/undo-toast";

function firePtr(
  target: EventTarget,
  type: string,
  init: {
    pointerId?: number;
    button?: number;
    clientX?: number;
    clientY?: number;
    isPrimary?: boolean;
  } = {}
): void {
  const ev = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent;
  Object.defineProperty(ev, "pointerId", { value: init.pointerId ?? 1 });
  Object.defineProperty(ev, "button", { value: init.button ?? 0 });
  Object.defineProperty(ev, "clientX", { value: init.clientX ?? 20 });
  Object.defineProperty(ev, "clientY", { value: init.clientY ?? 20 });
  Object.defineProperty(ev, "isPrimary", { value: init.isPrimary ?? true });
  target.dispatchEvent(ev);
}

describe("Q24.3 / Q24.4 — Hold Ghost-Click / Palm Guard, Serialized Undo Toast & WORK SCREEN TIPS Backup Round-Trip", () => {
  beforeEach(async () => {
    vi.useRealTimers();
    dismissGlobalUndoWithoutCommit();
    document.body.innerHTML = "";
    for (const storeName of Object.values(IDB_STORES)) {
      await idbClear(storeName);
    }
    await initWorkScreenTipsStore();
  });

  afterEach(() => {
    dismissGlobalUndoWithoutCommit();
    vi.useRealTimers();
  });

  it("bindHoldAction: keeps ghost-click shield armed across >700ms holds until pointerup + 120ms and cancels on multi-touch palm contact", () => {
    vi.useFakeTimers();
    const btn = document.createElement("button");
    document.body.appendChild(btn);

    let completed = 0;
    let strayClicks = 0;
    btn.addEventListener("click", () => {
      strayClicks += 1;
    });

    const unbind = bindHoldAction({
      button: btn,
      holdMs: 700,
      onComplete: () => {
        completed += 1;
      }
    });

    // 1. Multi-touch palm contact (2nd pointer while holding) cancels hold cleanly
    firePtr(btn, "pointerdown", { pointerId: 1, isPrimary: true });
    vi.advanceTimersByTime(300);
    firePtr(window, "pointerdown", { pointerId: 2, isPrimary: false });
    vi.advanceTimersByTime(600);
    expect(completed).toBe(0);
    firePtr(window, "pointerup", { pointerId: 2, isPrimary: false });
    firePtr(btn, "pointerup", { pointerId: 1, isPrimary: true });

    // 2. Long 1,100ms hold -> completes at 700ms, user releases at 1,100ms -> ghost click at +50ms is eaten!
    firePtr(btn, "pointerdown", { pointerId: 3, isPrimary: true });
    vi.advanceTimersByTime(700);
    expect(completed).toBe(1);
    vi.advanceTimersByTime(400); // Held 400ms past completion before lifting finger
    firePtr(btn, "pointerup", { pointerId: 3, isPrimary: true });

    vi.advanceTimersByTime(50);
    btn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(strayClicks).toBe(0);

    // After 120ms post-pointerup window expires, intentional taps work normally
    vi.advanceTimersByTime(100);
    btn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(strayClicks).toBe(1);

    unbind();
  });

  it("undo-toast: serializes async onCommit() in FIFO order before subsequent commits and scopes closeout flush strictly to originTailId", async () => {
    const order: string[] = [];
    let releaseFirstCommit: (() => void) | null = null;

    showGlobalUndoToast({
      actionLabel: "REMOVING",
      itemTitle: "ITEM ONE",
      originTailId: "ac_tail_1",
      onCommit: () =>
        new Promise<void>((resolve) => {
          order.push("commit_1_start");
          releaseFirstCommit = () => {
            order.push("commit_1_done");
            resolve();
          };
        }),
      onUndo: () => {}
    });

    // Closeout flush for a DIFFERENT tail ("ac_tail_2") MUST NOT flush "ac_tail_1"
    await flushPendingGlobalUndo("ac_tail_2");
    expect(order).toEqual([]);

    // Staging a second undoable action flushes ITEM ONE first and chains ITEM TWO behind it
    showGlobalUndoToast({
      actionLabel: "REMOVING",
      itemTitle: "ITEM TWO",
      originTailId: "ac_tail_2",
      onCommit: async () => {
        order.push("commit_2_done");
      },
      onUndo: () => {}
    });

    await Promise.resolve();
    expect(order).toEqual(["commit_1_start"]);

    const flush2Promise = flushPendingGlobalUndo("ac_tail_2");
    await Promise.resolve();
    expect(order).toEqual(["commit_1_start"]);

    releaseFirstCommit!();
    await flush2Promise;
    expect(order).toEqual(["commit_1_start", "commit_1_done", "commit_2_done"]);
  });

  it("WORK SCREEN TIPS: persists in profile_prefs and round-trips across Workspace .json and unified downlock-backup.zip", async () => {
    expect(getWorkScreenTipsMode()).toBe("show");
    expect(document.body.classList.contains("work-tips-hidden")).toBe(false);

    await setWorkScreenTipsMode("hide");
    expect(getWorkScreenTipsMode()).toBe("hide");
    expect(document.body.classList.contains("work-tips-hidden")).toBe(true);

    const jsonPayload = buildWorkspaceBackupPayload();
    expect(jsonPayload.workScreenTips).toBe("hide");
    const zipBytes = await buildUnifiedFullBackupZipBytes({
      includeCertPhotos: false
    });

    // Flip to "show", then restore from Workspace .json -> returns to "hide"
    await setWorkScreenTipsMode("show");
    expect(getWorkScreenTipsMode()).toBe("show");
    const jsonFile = new File(
      [JSON.stringify(jsonPayload)],
      "downlock-workspace.json",
      { type: "application/json" }
    );
    await importWorkspaceJsonBackup(jsonFile);
    expect(getWorkScreenTipsMode()).toBe("hide");

    // Flip back to "show", then restore from unified downlock-backup.zip -> returns to "hide"
    await setWorkScreenTipsMode("show");
    const zipFile = new File([zipBytes.slice()], "downlock-backup.zip", {
      type: "application/zip"
    });
    const inspected = await inspectBackupFile(zipFile);
    await applyInspectedBackup(inspected);
    expect(getWorkScreenTipsMode()).toBe("hide");
    expect(document.body.classList.contains("work-tips-hidden")).toBe(true);
  });
});
