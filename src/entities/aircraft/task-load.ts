import type { AircraftTabRecord } from "@entities/aircraft/model";
import { nextMonotonicCowlKeyTs } from "@entities/aircraft/outbox-merge";
import {
  cancelStagedAircraftCowlReset,
  getStagedUndoAdapter,
  type AircraftTabMutationResult
} from "@entities/aircraft/staged-undo";
import { buildTaskAppliedTab as buildTaskAppliedCore } from "@entities/aircraft/store-helpers";
import { getCowlAndDoorCardsForFleet } from "@entities/loto-config/store";
import { getActorStamp } from "@entities/profile/store";
import type { TaskCowlDoorStep, TaskTemplateRecord } from "@entities/tasks/store";
import { showGlobalUndoToast } from "@shared/ui/undo-toast";

export function inspectTaskCowlLayoutCompatibility(
  ac: Pick<AircraftTabRecord, "fleet" | "syncedDoors">,
  template: Pick<TaskTemplateRecord, "cowlSteps">
): {
  readonly mappedCardIds: readonly string[];
  readonly unmappedSteps: readonly TaskCowlDoorStep[];
} {
  const avail = new Set(getCowlAndDoorCardsForFleet(ac.fleet, ac.syncedDoors).map((c) => c.id));
  const mappedCardIds: string[] = [];
  const unmappedSteps: TaskCowlDoorStep[] = [];
  for (const step of template.cowlSteps) {
    const m = /^eng_(\d+)_(fan|core|single)$/.exec(step.cardId);
    const alt = m ? `eng_${m[1]}_${m[2] === "single" ? "core" : "single"}` : "";
    const hit = avail.has(step.cardId) ? step.cardId : alt && avail.has(alt) ? alt : "";
    if (hit) {
      if (!mappedCardIds.includes(hit)) mappedCardIds.push(hit);
    } else {
      unmappedSteps.push(step);
    }
  }
  return { mappedCardIds, unmappedSteps };
}

function buildAppliedTaskMutation(
  ac: AircraftTabRecord,
  aircraftId: string,
  template: TaskTemplateRecord
): AircraftTabMutationResult {
  const now = nextMonotonicCowlKeyTs(ac, Object.keys(ac.cowlDoorStates));
  const { mappedCardIds } = inspectTaskCowlLayoutCompatibility(ac, template);
  const tab = buildTaskAppliedCore(ac, template, getActorStamp(), now, mappedCardIds);
  cancelStagedAircraftCowlReset(ac.tail, aircraftId, Object.keys(tab.cowlDoorStates));
  const cowls: Record<string, number> = {};
  for (const k of Object.keys(ac.cowlDoorStates)) if (!tab.cowlDoorStates[k]) cowls[k] = now;
  return { tab, deletedIds: { cowls } };
}

export async function applyTaskTemplateToAircraft(
  aircraftId: string,
  template: TaskTemplateRecord
): Promise<void> {
  await getStagedUndoAdapter().persistTab(
    aircraftId,
    (ac) => buildAppliedTaskMutation(ac, aircraftId, template),
    "task_applied",
    true
  );
}

export function stageDeferredAircraftTaskLoad(
  aircraftId: string,
  template: TaskTemplateRecord
): boolean {
  const { getById, persistTab } = getStagedUndoAdapter();
  const ac = getById(aircraftId);
  if (!ac) return false;
  const expectedTurnId = ac.turnId ?? "";

  showGlobalUndoToast({
    actionLabel: "LOADING",
    itemTitle: template.title,
    originTailId: aircraftId,
    onCommit: async () => {
      await persistTab(
        aircraftId,
        (latest) =>
          !expectedTurnId || !latest.turnId || latest.turnId === expectedTurnId
            ? buildAppliedTaskMutation(latest, aircraftId, template)
            : null,
        "task_applied",
        true
      );
    },
    onUndo: () => {}
  });
  return true;
}
