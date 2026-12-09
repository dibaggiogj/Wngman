import { deflateSync, inflateSync } from "fflate";
import {
  saveTextCardDocument,
  type LocalDocumentMeta
} from "@entities/docs/store";
import {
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
  saveTaskTemplate,
  type TaskTemplateRecord
} from "@entities/tasks/store";
import { emitAppEvent } from "@shared/lib/events";
import { normalizeStation3 } from "@shared/lib/format";
import { ApiError, apiFetchJson } from "@shared/lib/http";
import { openConfirmModal } from "@shared/ui/toast-modal";

export type DecodedQrResult =
  | { readonly ok: true; readonly kind: "task"; readonly title: string }
  | { readonly ok: true; readonly kind: "doc"; readonly title: string }
  | { readonly ok: true; readonly kind: "loto_config"; readonly title: string }
  | { readonly ok: true; readonly kind: "crew_unlock"; readonly title: string }
  | { readonly ok: false; readonly error: string };

interface CompactTaskPayloadV2 {
  readonly t: string;
  readonly a?: string;
  readonly g?: 1;
  readonly e?: readonly string[];
  readonly l?: readonly [
    string,
    string,
    string,
    Readonly<Record<string, string>>?
  ][];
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

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(b64Url: string): Uint8Array {
  const padded =
    b64Url.length % 4 === 0
      ? b64Url
      : b64Url + "=".repeat(4 - (b64Url.length % 4));
  const binary = atob(padded.replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function packCompressedJson(prefix: string, payload: unknown): string {
  const rawBytes = new TextEncoder().encode(JSON.stringify(payload));
  const deflated = deflateSync(rawBytes, { level: 9 });
  const useDeflate = deflated.byteLength < rawBytes.byteLength;
  const flag = useDeflate ? "Z:" : "J:";
  return `${prefix}${flag}${bytesToBase64Url(useDeflate ? deflated : rawBytes)}`;
}

function unpackCompressedJson(body: string): unknown {
  if (body.startsWith("{")) {
    return JSON.parse(body);
  }
  if (body.startsWith("Z:")) {
    const compressed = base64UrlToBytes(body.slice(2));
    const inflated = inflateSync(compressed, {
      out: new Uint8Array(MAX_INFLATED_QR_BYTES)
    });
    let end = inflated.length;
    while (end > 0 && inflated[end - 1] === 0) {
      end -= 1;
    }
    return JSON.parse(new TextDecoder().decode(inflated.subarray(0, end)));
  }
  const cleanB64 = body.startsWith("J:") ? body.slice(2) : body;
  const raw = base64UrlToBytes(cleanB64);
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
            const hasCustom = Object.keys(s.custom).length > 0;
            return hasCustom
              ? [s.type, s.location, s.description, s.custom]
              : [s.type, s.location, s.description];
          })
        }
      : {}),
    ...(task.cowlSteps.length > 0
      ? { c: task.cowlSteps.map((c) => [c.cardId, c.label]) }
      : {}),
    ...(task.noteSteps.length > 0
      ? { n: task.noteSteps.map((n) => n.text) }
      : {})
  };
  return packCompressedJson("WNGTASK2:", compact);
}

export function encodeDocCardQrPayload(doc: LocalDocumentMeta): string {
  const compact: CompactDocPayloadV2 = {
    t: doc.title,
    ...(doc.ataChapter !== "GENERAL" ? { a: doc.ataChapter } : {}),
    ...(doc.isGeneral ? { g: 1 } : { e: doc.effectivity }),
    b: doc.cardBody,
    ...(doc.notes ? { m: doc.notes } : {})
  };
  return packCompressedJson("WNGDOC2:", compact);
}

export function encodeLotoConfigQrPayload(config: LotoConfigRecord): string {
  const customTypes = config.lotoTypes.filter((t) => !t.isBuiltIn);
  const customDoors = config.doorDefinitions.filter((d) => !d.isBuiltIn);
  return packCompressedJson("WNGLOTO2:", {
    cbDisplayFormat: config.cbDisplayFormat,
    lotoTypes: customTypes,
    customFields: config.customFields,
    doorDefinitions: customDoors
  });
}

export function encodeCrewInviteQrPayload(
  crewToken: string,
  stationRaw = "",
  groupIdRaw = ""
): string {
  const sta3 = normalizeStation3(stationRaw);
  const cleanTok = crewToken.trim();
  const groupId = (
    groupIdRaw.trim() ||
    parseUnsignedCrewTokenClaims(cleanTok)?.g ||
    ""
  )
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, "");
  const compact: CompactCrewPayloadV2 = {
    k: cleanTok,
    ...(groupId ? { g: groupId } : {}),
    ...(sta3 ? { s: sta3 } : {})
  };
  return packCompressedJson("WNGCREW2:", compact);
}

export function extractCrewQrUnlockInfo(rawScannedText: string): {
  readonly rawPayload: string;
  readonly inviteToken: string;
  readonly groupId: string;
} | null {
  const trimmed = rawScannedText.trim();
  if (!trimmed.startsWith("WNGCREW2:")) return null;
  try {
    const parsed = unpackCompressedJson(
      trimmed.slice("WNGCREW2:".length)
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

export async function decodeAndApplyQrPayload(
  rawScannedText: string
): Promise<DecodedQrResult> {
  const trimmed = rawScannedText.trim();
  if (!trimmed) {
    return { ok: false, error: "EMPTY QR CODE" };
  }

  try {
    if (trimmed.startsWith("WNGTASK2:") || trimmed.startsWith("WNGMAN1:")) {
      const body = trimmed.startsWith("WNGTASK2:")
        ? trimmed.slice("WNGTASK2:".length)
        : trimmed.slice("WNGMAN1:".length);
      const parsed = unpackCompressedJson(body) as Record<string, unknown>;

      const rawLotoRows = Array.isArray(parsed.l)
        ? parsed.l
        : Array.isArray(parsed.s)
          ? parsed.s
          : [];

      const lotoSteps = rawLotoRows
        .filter((row): row is unknown[] => Array.isArray(row))
        .map((row, idx) => ({
          id: `qr_l_${idx}`,
          type: String(row[0] ?? "cb"),
          location: String(row[1] ?? ""),
          description: String(row[2] ?? ""),
          custom:
            row[3] && typeof row[3] === "object"
              ? (row[3] as Readonly<Record<string, string>>)
              : {}
        }));

      const cowlSteps = (Array.isArray(parsed.c) ? parsed.c : [])
        .filter((row): row is unknown[] => Array.isArray(row))
        .map((row, idx) => ({
          id: `qr_c_${idx}`,
          cardId: String(row[0] ?? ""),
          label: String(row[1] ?? "")
        }));

      const noteSteps = (Array.isArray(parsed.n) ? parsed.n : [])
        .filter((txt): txt is string => typeof txt === "string")
        .map((txt, idx) => ({
          id: `qr_n_${idx}`,
          text: txt
        }));

      const effectivity = Array.isArray(parsed.e)
        ? parsed.e.map((x) => String(x))
        : [];
      const allFleets = parsed.g === 1 || effectivity.length === 0;

      const saved = await saveTaskTemplate({
        title: String(parsed.t ?? parsed.title ?? "IMPORTED TASK"),
        ataChapter: String(parsed.a ?? parsed.ataChapter ?? "GENERAL"),
        allFleets,
        effectivity,
        lotoSteps,
        cowlSteps,
        noteSteps
      });

      if (!saved) {
        return { ok: false, error: "INVALID TASK QR PAYLOAD" };
      }
      return { ok: true, kind: "task", title: saved.title };
    }

    if (trimmed.startsWith("WNGDOC2:") || trimmed.startsWith("WNGDOC1:")) {
      const body = trimmed.startsWith("WNGDOC2:")
        ? trimmed.slice("WNGDOC2:".length)
        : trimmed.slice("WNGDOC1:".length);
      const parsed = unpackCompressedJson(body) as Record<string, unknown>;
      const eff = Array.isArray(parsed.e) ? parsed.e.map((x) => String(x)) : [];
      const isGeneral = parsed.g === 1 || Boolean(parsed.isGeneral);

      const savedDoc = await saveTextCardDocument({
        title: String(parsed.t ?? parsed.title ?? "QUICK REF CARD"),
        ataChapter: String(parsed.a ?? parsed.ataChapter ?? "GENERAL"),
        isGeneral: isGeneral || eff.length === 0,
        effectivity: eff,
        cardBody: String(parsed.b ?? parsed.cardBody ?? ""),
        notes: String(parsed.m ?? parsed.notes ?? "")
      });
      return { ok: true, kind: "doc", title: savedDoc.title };
    }

    if (trimmed.startsWith("WNGLOTO2:")) {
      const parsed = unpackCompressedJson(
        trimmed.slice("WNGLOTO2:".length)
      ) as Partial<LotoConfigRecord>;
      await mergeImportedLotoConfig(parsed);
      return { ok: true, kind: "loto_config", title: "LOTO & DOOR CONFIG" };
    }

    if (trimmed.startsWith("WNGCREW2:")) {
      const crewInfo = extractCrewQrUnlockInfo(trimmed);
      if (!crewInfo) {
        return { ok: false, error: "INVALID CREW INVITE QR" };
      }
      await updateProfile({
        crewToken: crewInfo.inviteToken,
        crewGroupId: crewInfo.groupId,
        crewSharePayload: trimmed
      });
      return { ok: true, kind: "crew_unlock", title: "CREW COMMS UNLOCKED" };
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
  readonly groupId?: string;
  readonly isGrace?: boolean;
  readonly graceExpiresAt?: number | null;
}

export async function redeemScannedCrewQrOnline(rawQrText: string): Promise<
  | { readonly ok: true; readonly title: string }
  | { readonly ok: false; readonly cancelled?: boolean; readonly error: string }
> {
  const parsedCrew = extractCrewQrUnlockInfo(rawQrText);
  if (!parsedCrew) return { ok: false, error: "INVALID CREW INVITE QR" };
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    return { ok: false, error: "CONNECT TO INTERNET TO UNLOCK CREW COMMS" };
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
    let confirmed = false;
    if (alreadyUnlocked && currentGroupId && parsedCrew.groupId && currentGroupId !== parsedCrew.groupId) {
      const ok = await openConfirmModal({
        message: "SWITCH CREW ACCESS GROUP?",
        confirmLabel: "SWITCH",
        cancelLabel: "CANCEL",
        tone: "primary"
      });
      if (!ok) return { ok: false, cancelled: true, error: "" };
      confirmed = true;
    }

    let res = await requestUnlock(confirmed);
    if (res.requiresSwitchConfirm) {
      const ok = await openConfirmModal({
        message: "SWITCH CREW ACCESS GROUP?",
        confirmLabel: "SWITCH",
        cancelLabel: "CANCEL",
        tone: "primary"
      });
      if (!ok) return { ok: false, cancelled: true, error: "" };
      res = await requestUnlock(true);
    }

    if (!res.ok || !res.crewToken) return { ok: false, error: "INVALID CREW INVITE QR" };

    const nextGroupId = (res.groupId ?? parsedCrew.groupId ?? "").toUpperCase();
    if (alreadyUnlocked && currentGroupId && nextGroupId && currentGroupId !== nextGroupId) {
      emitAppEvent("crew_group_switched", { previousGroupId: currentGroupId, nextGroupId });
    }

    await updateProfile({
      crewToken: res.crewToken,
      crewGroupId: nextGroupId,
      crewSharePayload: res.isGrace ? "" : parsedCrew.rawPayload,
      crewGraceExpiresAt: res.isGrace ? (res.graceExpiresAt ?? null) : null,
      lastDeviceCheckinAt: Date.now()
    });
    return {
      ok: true,
      title: confirmed || res.requiresSwitchConfirm ? "CREW GROUP SWITCHED" : "CREW COMMS UNLOCKED"
    };
  } catch (err: unknown) {
    if (err instanceof ApiError && (err.code === "NETWORK_OFFLINE" || err.code === "FETCH_TIMEOUT")) {
      return { ok: false, error: "CONNECT TO INTERNET TO UNLOCK CREW COMMS" };
    }
    return { ok: false, error: err instanceof Error ? err.message : "CREW UNLOCK FAILED" };
  }
}
