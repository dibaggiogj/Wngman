export type PageId =
  | "home"
  | "overview"
  | "cowls"
  | "loto"
  | "routines"
  | "quickref"
  | "weather"
  | "lobbies"
  | "comms"
  | "library"
  | "profile"
  | "feedback"
  | "admin";

export interface AppEventMap {
  readonly navigate: {
    readonly page: PageId;
    readonly pushHistory?: boolean;
  };
  readonly profile_changed: {
    readonly unlocked: boolean;
    readonly station: string;
  };
  readonly aircraft_changed: {
    readonly activeAircraftId: string | null;
    readonly reason: string;
  };
  readonly home_workspace_changed: {
    readonly reason: string;
  };
  readonly library_changed: {
    readonly scope: "docs" | "tasks" | "loto_config" | "toolkit" | "all";
  };
  readonly weather_changed: {
    readonly station: string;
    readonly hasAlert: boolean;
  };
  readonly lobbies_status_changed: {
    readonly hasUnread: boolean;
    readonly totalVoiceCount: number;
    readonly localVoiceActive?: boolean;
    readonly hotMicActive: boolean;
  };
  readonly comms_room_changed: {
    readonly roomId: string | null;
    readonly connected: boolean;
  };
  readonly crew_group_switched: {
    readonly previousGroupId: string;
    readonly nextGroupId: string;
  };
  readonly sw_update_ready: {
    readonly buildHash: string;
  };
  readonly pwa_install_available: {
    readonly available: boolean;
  };
  readonly admin_session_changed: {
    readonly unlocked: boolean;
  };
  readonly voice_dictation_active: {
    readonly active: boolean;
  };
  readonly live_board_changed: {
    readonly reason: string;
  };
  readonly storage_health_changed: {
    readonly storagePersisted: boolean;
    readonly unsavedChanges: number;
    readonly lastBackupAt: number;
  };
  readonly storage_reset_pre_teardown: Record<string, never>;
  readonly sterile_cockpit_changed: {
    readonly active: boolean;
  };
  readonly idb_version_change: Record<string, never>;
  readonly open_crew_access_handoff: Record<string, never>;
  readonly open_custom_calc_qr_share: {
    readonly calcId: string;
  };
  readonly open_custom_calc_qr_scanner: Record<string, never>;
}

export type AppEventName = keyof AppEventMap;
export type AppEventHandler<K extends AppEventName> = (payload: AppEventMap[K]) => void;

const listeners = new Map<AppEventName, Set<(payload: never) => void>>();

export function onAppEvent<K extends AppEventName>(
  event: K,
  handler: AppEventHandler<K>
): () => void {
  let bucket = listeners.get(event);
  if (!bucket) {
    bucket = new Set();
    listeners.set(event, bucket);
  }
  const typedHandler = handler as unknown as (payload: never) => void;
  bucket.add(typedHandler);

  return (): void => {
    bucket?.delete(typedHandler);
    if (bucket && bucket.size === 0) {
      listeners.delete(event);
    }
  };
}

export function emitAppEvent<K extends AppEventName>(
  event: K,
  payload: AppEventMap[K]
): void {
  const bucket = listeners.get(event);
  if (!bucket || bucket.size === 0) return;

  for (const fn of Array.from(bucket)) {
    try {
      (fn as unknown as AppEventHandler<K>)(payload);
    } catch {
      // Prevent an isolated subscriber exception from breaking sibling UI updates
    }
  }
}

export function clearAllAppEventListeners(): void {
  listeners.clear();
}
