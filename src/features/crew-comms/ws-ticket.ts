import { handleRevokedCrewTokenError } from "@features/crew-comms/ac-sync";
import { evaluateWebSocketCloseRetry } from "@features/crew-comms/reconnect-guard";
import { ApiError, apiFetchJson } from "@shared/lib/http";

interface WsTicketApiResponse {
  readonly ok: boolean;
  readonly ticket?: string;
}

export type WsTicketOutcome =
  | { readonly ok: true; readonly wsUrl: string }
  | {
      readonly ok: false;
      readonly revoked: boolean;
      readonly shouldScheduleRetry: boolean;
      readonly retryDelayMs: number;
    };

export async function requestSingleUseRoomWsUrl(params: {
  readonly roomId: string;
  readonly stationIcao: string;
  readonly clientId: string;
  readonly name: string;
  readonly inView: boolean;
}): Promise<WsTicketOutcome> {
  try {
    const res = await apiFetchJson<WsTicketApiResponse>("/api/room/ws-ticket", {
      method: "POST",
      auth: "crew",
      body: {
        station: params.stationIcao,
        roomId: params.roomId,
        clientId: params.clientId,
        name: params.name,
        inView: params.inView
      },
      diagnosticScope: "ROOM_WS_TICKET"
    });
    const ticket = (res.ticket ?? "").trim();
    if (!res.ok || !ticket) {
      throw new ApiError("INVALID WS TICKET RESPONSE", "INVALID_WS_TICKET", 502, true);
    }
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const qs = new URLSearchParams({
      ticket,
      roomId: params.roomId,
      station: params.stationIcao,
      inView: params.inView ? "1" : "0"
    });
    return {
      ok: true,
      wsUrl: `${proto}//${window.location.host}/api/room/ws?${qs.toString()}`
    };
  } catch (err: unknown) {
    if (await handleRevokedCrewTokenError(err)) {
      return {
        ok: false,
        revoked: true,
        shouldScheduleRetry: false,
        retryDelayMs: 0
      };
    }
    if (err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 429) {
      return {
        ok: false,
        revoked: false,
        shouldScheduleRetry: false,
        retryDelayMs: 0
      };
    }
    const decision = await evaluateWebSocketCloseRetry(1006, false);
    return {
      ok: false,
      revoked: false,
      shouldScheduleRetry: decision.shouldScheduleRetry,
      retryDelayMs: decision.retryDelayMs
    };
  }
}
