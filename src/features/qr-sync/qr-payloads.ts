import { deflateSync, inflateSync } from "fflate";
import { buildDetachedPersonalLabel } from "@entities/docs/pack-detach";
import {
  getAllDocuments,
  saveTextCardDocument,
  type LocalDocumentMeta
} from "@entities/docs/store";
import {
  findCollidingCompanyLotoLabels,
  mergeImportedLotoConfig,
  type LotoConfigRecord
} from "@entities/loto-config/store";
import {
  getProfile,
  isCrewUnlocked,
  parseUnsignedCrewTokenClaims,
  updateProfile
} from "@entities/profile/store";
import {
  getAllTaskTemplates,
  saveTaskTemplate,
  type TaskTemplateRecord
} from "@entities/tasks/store";
import { saveQrLotoConfigAsPersonalCopy } from "@features/qr-sync/qr-pack-collision";
import { IDB_STORES } from "@shared/config/constants";
import { emitAppEvent } from "@shared/lib/events";
import { normalizeStation3 } from "@shared/lib/format";
import { ApiError, apiFetchJson } from "@shared/lib/http";
import { hasCompanyPackOwnership } from "@shared/lib/pack-ownership";
import { idbPut } from "@shared/storage/idb";
import { openConfirmModal } from "@shared/ui/toast-modal";

export type DecodedQrResult =
  | { readonly ok: true; readonly kind: "task"; readonly title: string }
  | { readonly ok: true; readonly kind: "doc"; readonly title: string }
  | { readonly ok: true; readonly kind: "loto_config"; readonly title: string }
  | { readonly ok: true; readonly kind: "crew_unlock"; readonly title: string }
  | {
      readonly ok: false;
      readonly error: string;
      readonly packCollision?: boolean;
      readonly collisionKindLabel?: string;
      readonly collisionSummary?: string;
    };

interface CompactTaskPayloadV2 {
  readonly t: string;
  readonly a?: string;
  readonly g?: 1;
  readonly e?: readonly string[];
  readonly l?: readonly [string, string, string, Readonly<Record<string, string>>?][];
  readonly c?: readonly [string, string][];
  readonly n?: readonly string[];
}

interface CompactDocPayloadV2 {
  readonly t: string;
  readonly a?: string;
  readonly g?: 1;
  readonly e?: readonly string[];
  readonly b: string;
  readonly m?: string;
}

interface CompactCrewPayloadV2 {
  readonly k: string;
  readonly g?: string;
  readonly s?: string;
}

const MAX_INFLATED_QR_BYTES = 32 * 1024;
const ERR_CREW_INV = "INVALID CREW INVITE QR";
const ERR_CREW_NET = "CONNECT TO INTERNET TO UNLOCK CREW COMMS";

function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(b64Url: string): Uint8Array {
  const padded = b64Url.length % 4 === 0 ? b64Url : b64Url + "=".repeat(4 - (b64Url.length % 4));
  const bin = atob(padded.replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function packCompressedJson(prefix: string, payload: unknown): string {
  const raw = new TextEncoder().encode(JSON.stringify(payload));
  const def = deflateSync(raw, { level: 9 });
  const z = def.byteLength < raw.byteLength;
  return `${prefix}${z ? "Z:" : "J:"}${bytesToBase64Url(z ? def : raw)}`;
}

export function unpackCompressedJson(
  body: string,
  maxInflatedBytes = MAX_INFLATED_QR_BYTES
): unknown {
  if (body.startsWith("{")) {
    if (body.length > maxInflatedBytes) throw new Error("QR_PAYLOAD_TOO_LARGE");
    return JSON.parse(body);
  }
  if (body.startsWith("Z:")) {
    const compressed = base64UrlToBytes(body.slice(2));
    const inflated = inflateSync(compressed, {
      out: new Uint8Array(maxInflatedBytes)
    });
    let end = inflated.length;
    while (end > 0 && inflated[end - 1] === 0) {
      end -= 1;
    }
    return JSON.parse(new TextDecoder().decode(inflated.subarray(0, end)));
  }
  const cleanB64 = body.startsWith("J:") ? body.slice(2) : body;
  const raw = base64UrlToBytes(cleanB64);
  if (raw.byteLength > maxInflatedBytes) throw new Error("QR_PAYLOAD_TOO_LARGE");
  return JSON.parse(new TextDecoder().decode(raw));
}

export function encodeTaskQrPayload(task: TaskTemplateRecord): string {
  const compact: CompactTaskPayloadV2 = {
    t: task.title,
    ...(task.ataChapter !== "GENERAL" ? { a: task.ataChapter } : {}),
    ...(task.allFleets ? { g: 1 } : { e: task.effectivity }),
    ...(task.lotoSteps.length > 0
      ? {
          l: task.lotoSteps.map((s) => {
            const cleanCustom: Record<string, string> = {};
            for (const [k, v] of Object.entries(s.custom)) {
              if (k.trim().toUpperCase() !== "_ETOPS_SIG" && v) {
                cleanCustom[k] = v;
              }
            }
            const hasCustom = Object.keys(cleanCustom).length > 0;
            return hasCustom
              ? [s.type, s.location, s.description, cleanCustom]
              : [s.type, s.location, s.description];
          })
        }
      : {}),
    ...(task.cowlSteps.length > 0 ? { c: task.cowlSteps.map((c) => [c.cardId, c.label]) } : {}),
    ...(task.noteSteps.length > 0 ? { n: task.noteSteps.map((n) => n.text) } : {})
  };
  return packCompressedJson("DLTASK1:", compact);
}

export function encodeDocCardQrPayload(doc: LocalDocumentMeta): string {
  const compact: CompactDocPayloadV2 = {
    t: doc.title,
    ...(doc.ataChapter !== "GENERAL" ? { a: doc.ataChapter } : {}),
    ...(doc.isGeneral ? { g: 1 } : { e: doc.effectivity }),
    b: doc.cardBody,
    ...(doc.notes ? { m: doc.notes } : {})
  };
  return packCompressedJson("DLDOC1:", compact);
}

export function encodeLotoConfigQrPayload(config: LotoConfigRecord): string {
  const customTypes = config.lotoTypes.filter((t) => !t.isBuiltIn && !hasCompanyPackOwnership(t));
  const customFields = config.customFields.filter((f) => !hasCompanyPackOwnership(f));
  const customDoors = config.doorDefinitions.filter(
    (d) => !d.isBuiltIn && !hasCompanyPackOwnership(d)
  );
  return packCompressedJson("DLLOTO1:", {
    cbDisplayFormat: config.cbDisplayFormat,
    lotoTypes: customTypes,
    customFields,
    doorDefinitions: customDoors
  });
}

export function encodeCrewInviteQrPayload(
  crewToken: string,
  stationRaw = "",
  groupIdRaw = ""
): string {
  const sta3 = normalizeStation3(stationRaw);
  const rawTok = crewToken.trim();
  const cleanTok = rawTok.startsWith("DLCREW1:")
    ? (extractCrewQrUnlockInfo(rawTok)?.inviteToken ?? rawTok)
    : rawTok;
  const groupId = (groupIdRaw.trim() || parseUnsignedCrewTokenClaims(cleanTok)?.g || "")
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, "");
  const compact: CompactCrewPayloadV2 = {
    k: cleanTok,
    ...(groupId ? { g: groupId } : {}),
    ...(sta3 ? { s: sta3 } : {})
  };
  return packCompressedJson("DLCREW1:", compact);
}

export function extractCrewQrUnlockInfo(rawScannedText: string): {
  readonly rawPayload: string;
  readonly inviteToken: string;
  readonly groupId: string;
} | null {
  const trimmed = rawScannedText.trim();
  if (!trimmed.startsWith("DLCREW1:")) return null;
  try {
    const parsed = unpackCompressedJson(
      trimmed.slice("DLCREW1:".length)
    ) as Partial<CompactCrewPayloadV2>;
    const inviteToken = typeof parsed.k === "string" ? parsed.k.trim() : "";
    if (!inviteToken || inviteToken.length < 16) return null;
    const groupId = (
      (typeof parsed.g === "string" ? parsed.g.trim() : "") ||
      parseUnsignedCrewTokenClaims(inviteToken)?.g ||
      ""
    ).toUpperCase();
    return { rawPayload: trimmed, inviteToken, groupId };
  } catch {
    return null;
  }
}

export function getUtf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

function sanitizeCustomKeyMap(raw: unknown): Readonly<Record<string, string>> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > 16) {
    throw new Error("TOO_MANY_CUSTOM_KEYS");
  }
  const out: Record<string, string> = {};
  for (const [k, v] of entries) {
    if (typeof v !== "string") {
      throw new Error("NON_STRING_CUSTOM_VAL");
    }
    const cleanK = k.trim().toUpperCase().slice(0, 32);
    const cleanV = v.trim().toUpperCase().slice(0, 48);
    if (!cleanK || k.trim().length > 32 || v.trim().length > 48) {
      throw new Error("INVALID_CUSTOM_FIELD_BOUNDS");
    }
    if (cleanV) out[cleanK] = cleanV;
  }
  return out;
}

const ALLOWED_TASK_QR_KEYS = new Set([
  "id",
  "t",
  "title",
  "a",
  "ataChapter",
  "g",
  "e",
  "l",
  "s",
  "c",
  "n"
]);
const ALLOWED_LOTO_QR_KEYS = new Set([
  "id",
  "cbDisplayFormat",
  "lotoTypes",
  "customFields",
  "doorDefinitions",
  "updatedAt"
]);

function resolveQrCompanyTitle<
  T extends { readonly id: string; readonly title: string; readonly packId?: string }
>(
  items: readonly T[],
  rawTitle: string,
  rawId: unknown,
  maxLen: number,
  kindLabel: string,
  mode?: "reject" | "save_personal_copy"
): { readonly blocked?: DecodedQrResult; readonly title: string } {
  const clean = rawTitle.trim().toUpperCase().slice(0, maxLen);
  const id = typeof rawId === "string" ? rawId.trim() : "";
  const hit = items.find(
    (x) => hasCompanyPackOwnership(x) && ((Boolean(id) && x.id === id) || x.title === clean)
  );
  if (hit && mode !== "save_personal_copy") {
    return {
      title: "",
      blocked: {
        ok: false,
        packCollision: true,
        collisionKindLabel: kindLabel,
        collisionSummary: hit.title,
        error: `${kindLabel} IS READ-ONLY — SAVE AS PERSONAL COPY`
      }
    };
  }
  return {
    title: hit
      ? buildDetachedPersonalLabel(clean, new Set(items.map((x) => x.title.toUpperCase())), maxLen)
      : rawTitle.trim()
  };
}

function validLotoArr(
  raw: unknown,
  cap: number,
  extra?: (item: Record<string, unknown>) => boolean
): boolean {
  if (raw === undefined) return true;
  if (!Array.isArray(raw) || raw.length > cap) return false;
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return false;
    const o = item as Record<string, unknown>;
    if (
      typeof o.id !== "string" ||
      !o.id.trim() ||
      o.id.length > 48 ||
      typeof o.label !== "string" ||
      !o.label.trim() ||
      o.label.length > 48 ||
      (extra && !extra(o))
    ) {
      return false;
    }
  }
  return true;
}

function validateDecodedLotoConfigPayload(raw: unknown): Partial<LotoConfigRecord> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!ALLOWED_LOTO_QR_KEYS.has(key)) return null;
  }
  if (
    (obj.cbDisplayFormat !== undefined &&
      obj.cbDisplayFormat !== "oem" &&
      obj.cbDisplayFormat !== "generic") ||
    !validLotoArr(obj.lotoTypes, 64, (t) => t.category === "cb" || t.category === "device") ||
    !validLotoArr(obj.customFields, 32) ||
    !validLotoArr(
      obj.doorDefinitions,
      64,
      (d) => d.fleets === undefined || (Array.isArray(d.fleets) && d.fleets.length <= 128)
    )
  ) {
    return null;
  }
  const stripPack = <T>(arr: unknown): T[] | undefined =>
    Array.isArray(arr)
      ? (arr as Record<string, unknown>[]).map(({ packId: _p, ...rest }) => rest as unknown as T)
      : undefined;
  const lt = stripPack<LotoConfigRecord["lotoTypes"][number]>(obj.lotoTypes);
  const cf = stripPack<LotoConfigRecord["customFields"][number]>(obj.customFields);
  const dd = stripPack<LotoConfigRecord["doorDefinitions"][number]>(obj.doorDefinitions);
  return {
    ...(obj.cbDisplayFormat !== undefined
      ? { cbDisplayFormat: obj.cbDisplayFormat as LotoConfigRecord["cbDisplayFormat"] }
      : {}),
    ...(lt ? { lotoTypes: lt } : {}),
    ...(cf ? { customFields: cf } : {}),
    ...(dd ? { doorDefinitions: dd } : {})
  };
}

export async function decodeAndApplyQrPayload(
  rawScannedText: string,
  options?: { readonly onPackCollision?: "reject" | "save_personal_copy" }
): Promise<DecodedQrResult> {
  const trimmed = rawScannedText.trim();
  if (!trimmed) {
    return { ok: false, error: "EMPTY QR CODE" };
  }

  try {
    const unpackObj = (prefix: string): Record<string, unknown> | null => {
      const r = unpackCompressedJson(trimmed.slice(prefix.length));
      return r && typeof r === "object" && !Array.isArray(r)
        ? (r as Record<string, unknown>)
        : null;
    };
    const strArr = (v: unknown): string[] =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 128) : [];

    if (trimmed.startsWith("DLTASK1:")) {
      const bad = { ok: false as const, error: "INVALID TASK QR PAYLOAD" };
      const parsed = unpackObj("DLTASK1:");
      if (!parsed || Object.keys(parsed).some((k) => !ALLOWED_TASK_QR_KEYS.has(k))) return bad;
      const rawTitle = parsed.t ?? parsed.title;
      if (typeof rawTitle !== "string" || !rawTitle.trim()) return bad;

      const rawLotoRows = Array.isArray(parsed.l)
        ? parsed.l
        : Array.isArray(parsed.s)
          ? parsed.s
          : [];
      const rawCowlRows = parsed.c ?? [];
      const rawNotes = parsed.n ?? [];
      if (
        rawLotoRows.length > 120 ||
        !Array.isArray(rawCowlRows) ||
        rawCowlRows.length > 64 ||
        !Array.isArray(rawNotes) ||
        rawNotes.length > 120
      ) {
        return bad;
      }

      const lotoSteps = [];
      for (let i = 0; i < rawLotoRows.length; i++) {
        const r = rawLotoRows[i];
        if (!Array.isArray(r) || typeof r[0] !== "string") return bad;
        lotoSteps.push({
          id: `qr_l_${i}`,
          type: r[0].trim() || "cb",
          location: typeof r[1] === "string" ? r[1] : "",
          description: typeof r[2] === "string" ? r[2] : "",
          custom: r[3] !== undefined ? sanitizeCustomKeyMap(r[3]) : {}
        });
      }

      const cowlSteps = [];
      for (let i = 0; i < rawCowlRows.length; i++) {
        const r = rawCowlRows[i];
        if (
          !Array.isArray(r) ||
          typeof r[0] !== "string" ||
          !r[0].trim() ||
          typeof r[1] !== "string" ||
          !r[1].trim()
        ) {
          return bad;
        }
        cowlSteps.push({ id: `qr_c_${i}`, cardId: r[0].trim(), label: r[1].trim() });
      }

      const noteSteps = [];
      for (let i = 0; i < rawNotes.length; i++) {
        const txt = rawNotes[i];
        if (typeof txt !== "string" || !txt.trim()) return bad;
        noteSteps.push({ id: `qr_n_${i}`, text: txt });
      }

      const effectivity = strArr(parsed.e);
      const taskTitleRes = resolveQrCompanyTitle(
        getAllTaskTemplates(),
        rawTitle,
        parsed.id,
        72,
        "COMPANY TASK",
        options?.onPackCollision
      );
      if (taskTitleRes.blocked) return taskTitleRes.blocked;

      const saved = await saveTaskTemplate({
        title: taskTitleRes.title,
        ataChapter:
          typeof (parsed.a ?? parsed.ataChapter) === "string"
            ? String(parsed.a ?? parsed.ataChapter)
            : "GENERAL",
        allFleets: parsed.g === 1 || effectivity.length === 0,
        effectivity,
        lotoSteps,
        cowlSteps,
        noteSteps
      });
      return saved ? { ok: true, kind: "task", title: saved.title } : bad;
    }

    if (trimmed.startsWith("DLDOC1:")) {
      const bad = { ok: false as const, error: "INVALID QUICK REF QR PAYLOAD" };
      const parsed = unpackObj("DLDOC1:");
      const rawTitle = parsed?.t ?? parsed?.title;
      if (!parsed || typeof rawTitle !== "string" || !rawTitle.trim()) return bad;
      const eff = strArr(parsed.e);
      const docTitleRes = resolveQrCompanyTitle(
        getAllDocuments(),
        rawTitle,
        parsed.id,
        80,
        "COMPANY DOCUMENT",
        options?.onPackCollision
      );
      if (docTitleRes.blocked) return docTitleRes.blocked;

      const savedDoc = await saveTextCardDocument({
        title: docTitleRes.title,
        ataChapter:
          typeof (parsed.a ?? parsed.ataChapter) === "string"
            ? String(parsed.a ?? parsed.ataChapter)
            : "GENERAL",
        isGeneral: parsed.g === 1 || Boolean(parsed.isGeneral) || eff.length === 0,
        effectivity: eff,
        folderId: null,
        cardBody: String(parsed.b ?? parsed.cardBody ?? ""),
        notes: String(parsed.m ?? parsed.notes ?? "")
      });
      return { ok: true, kind: "doc", title: savedDoc.title };
    }

    if (trimmed.startsWith("DLLOTO1:")) {
      const rawLoto = unpackCompressedJson(trimmed.slice("DLLOTO1:".length));
      const validated = validateDecodedLotoConfigPayload(rawLoto);
      if (!validated) {
        return { ok: false, error: "INVALID LOTO CONFIG QR PAYLOAD" };
      }
      const lotoCollisions = findCollidingCompanyLotoLabels(validated);
      if (lotoCollisions.length > 0) {
        if (options?.onPackCollision !== "save_personal_copy") {
          return {
            ok: false,
            packCollision: true,
            collisionKindLabel: "COMPANY LOTO CONFIG",
            collisionSummary: lotoCollisions.slice(0, 3).join(", "),
            error: "COMPANY PACK LOTO ITEM IS READ-ONLY — SAVE AS PERSONAL COPY"
          };
        }
        await saveQrLotoConfigAsPersonalCopy(validated);
        return { ok: true, kind: "loto_config", title: "LOTO & DOOR CONFIG (PERSONAL)" };
      }
      await mergeImportedLotoConfig(validated);
      return { ok: true, kind: "loto_config", title: "LOTO & DOOR CONFIG" };
    }

    if (trimmed.startsWith("DLCREW1:")) {
      return { ok: false, error: extractCrewQrUnlockInfo(trimmed) ? ERR_CREW_NET : ERR_CREW_INV };
    }

    return { ok: false, error: "UNRECOGNIZED DOWNLOCK HUD QR CODE" };
  } catch {
    return { ok: false, error: "CORRUPTED OR INVALID QR CODE" };
  }
}

interface CrewUnlockHttpResponse {
  readonly ok: boolean;
  readonly requiresSwitchConfirm?: boolean;
  readonly crewToken?: string;
  readonly inviteToken?: string;
  readonly groupId?: string;
  readonly isGrace?: boolean;
  readonly graceExpiresAt?: number | null;
  readonly orgTrust?: unknown;
}

export async function redeemScannedCrewQrOnline(
  rawQrText: string
): Promise<
  | { readonly ok: true; readonly title: string }
  | { readonly ok: false; readonly cancelled?: boolean; readonly error: string }
> {
  const parsedCrew = extractCrewQrUnlockInfo(rawQrText);
  if (!parsedCrew) return { ok: false, error: ERR_CREW_INV };
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    return { ok: false, error: ERR_CREW_NET };
  }

  const prof = getProfile();
  const alreadyUnlocked = isCrewUnlocked(prof);
  const currentGroupId = alreadyUnlocked ? prof.crewGroupId : "";

  const requestUnlock = async (confirmSwitch: boolean): Promise<CrewUnlockHttpResponse> =>
    apiFetchJson<CrewUnlockHttpResponse>("/api/crew/unlock", {
      method: "POST",
      auth: "public",
      body: {
        qrPayload: parsedCrew.rawPayload,
        deviceId: prof.deviceId,
        ...(currentGroupId ? { currentGroupId } : {}),
        ...(confirmSwitch ? { confirmSwitch: true } : {})
      },
      diagnosticScope: "CREW_QR_UNLOCK"
    });

  try {
    const askSwitch = () =>
      openConfirmModal({
        message: "SWITCH CREW ACCESS GROUP?",
        confirmLabel: "SWITCH",
        cancelLabel: "CANCEL",
        tone: "primary"
      });
    let confirmed = false;
    if (
      alreadyUnlocked &&
      currentGroupId &&
      parsedCrew.groupId &&
      currentGroupId !== parsedCrew.groupId
    ) {
      if (!(await askSwitch())) return { ok: false, cancelled: true, error: "" };
      confirmed = true;
    }

    let res = await requestUnlock(confirmed);
    if (res.requiresSwitchConfirm) {
      if (!(await askSwitch())) return { ok: false, cancelled: true, error: "" };
      res = await requestUnlock(true);
    }

    if (!res.ok || !res.crewToken) return { ok: false, error: ERR_CREW_INV };

    const nextGroupId = (res.groupId ?? parsedCrew.groupId ?? "").toUpperCase();
    if (alreadyUnlocked && currentGroupId && nextGroupId && currentGroupId !== nextGroupId) {
      emitAppEvent("crew_group_switched", { previousGroupId: currentGroupId, nextGroupId });
    }

    await updateProfile({
      crewToken: res.crewToken,
      crewGroupId: nextGroupId,
      crewSharePayload: res.isGrace ? "" : res.inviteToken || parsedCrew.rawPayload,
      crewGraceExpiresAt: res.isGrace ? (res.graceExpiresAt ?? null) : null,
      lastDeviceCheckinAt: Date.now()
    });
    await idbPut(IDB_STORES.PROFILE_PREFS, {
      key: "company_org_trust_v1",
      orgTrust: res.orgTrust ?? null,
      updatedAt: Date.now()
    });
    return {
      ok: true,
      title: confirmed || res.requiresSwitchConfirm ? "CREW GROUP SWITCHED" : "CREW COMMS UNLOCKED"
    };
  } catch (err: unknown) {
    if (
      err instanceof ApiError &&
      (err.code === "NETWORK_OFFLINE" || err.code === "FETCH_TIMEOUT")
    ) {
      return { ok: false, error: ERR_CREW_NET };
    }
    return { ok: false, error: err instanceof Error ? err.message : "CREW UNLOCK FAILED" };
  }
}
