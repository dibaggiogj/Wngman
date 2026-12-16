import {
  getAllDocuments,
  getDocumentById,
  saveTextCardDocument,
  type LocalDocumentMeta
} from "@entities/docs/store";
import {
  getAllTaskTemplates,
  getTaskTemplateById,
  saveTaskTemplate,
  type TaskTemplateRecord
} from "@entities/tasks/store";
import { makeId } from "@shared/lib/format";
import { CompanyPackLockError } from "@shared/lib/pack-ownership";

export function buildDetachedPersonalLabel(
  rawBaseLabel: string,
  existingUpperLabels: ReadonlySet<string>,
  maxLen: number
): string {
  const cleanStem =
    rawBaseLabel
      .trim()
      .replace(/\s+/g, " ")
      .toUpperCase()
      .replace(/\s*\(PERSONAL(?:\s+\d+)?\)$/i, "") || "ITEM";

  for (let idx = 1; idx <= 999; idx++) {
    const suffix = idx === 1 ? " (PERSONAL)" : ` (PERSONAL ${idx})`;
    const candidate = `${cleanStem.slice(0, Math.max(1, maxLen - suffix.length)).trimEnd()}${suffix}`;
    if (!existingUpperLabels.has(candidate)) return candidate;
  }
  return cleanStem.slice(0, maxLen);
}

export async function duplicateCardDocToPersonal(
  docId: string
): Promise<LocalDocumentMeta> {
  const src = getDocumentById(docId);
  if (!src) throw new Error("DOCUMENT NOT FOUND");
  if (src.kind !== "card") {
    throw new CompanyPackLockError(
      "ONLY QUICK REF CARDS CAN BE DUPLICATED TO PERSONAL"
    );
  }
  const taken = new Set(getAllDocuments().map((d) => d.title.toUpperCase()));
  return saveTextCardDocument({
    title: buildDetachedPersonalLabel(src.title, taken, 80),
    ataChapter: src.ataChapter,
    isGeneral: src.isGeneral,
    effectivity: [...src.effectivity],
    ...(src.etopsScope ? { etopsScope: src.etopsScope } : {}),
    folderId: null,
    pinned: false,
    notes: src.notes,
    cardBody: src.cardBody
  });
}

export async function duplicateTaskToPersonal(
  taskId: string
): Promise<TaskTemplateRecord> {
  const src = getTaskTemplateById(taskId);
  if (!src) throw new Error("TASK NOT FOUND");
  const taken = new Set(getAllTaskTemplates().map((t) => t.title.toUpperCase()));
  const created = await saveTaskTemplate({
    title: buildDetachedPersonalLabel(src.title, taken, 72),
    ataChapter: src.ataChapter,
    allFleets: src.allFleets,
    effectivity: [...src.effectivity],
    ...(src.etopsScope ? { etopsScope: src.etopsScope } : {}),
    ...(src.etopsSignificantOverride
      ? { etopsSignificantOverride: src.etopsSignificantOverride }
      : {}),
    lotoSteps: src.lotoSteps.map((s) => ({
      ...s,
      id: makeId("tloto"),
      custom: { ...s.custom }
    })),
    cowlSteps: src.cowlSteps.map((c) => ({ ...c, id: makeId("tcowl") })),
    noteSteps: src.noteSteps.map((n) => ({ ...n, id: makeId("tnote") }))
  });
  if (!created) throw new Error("FAILED TO DUPLICATE TASK");
  return created;
}
