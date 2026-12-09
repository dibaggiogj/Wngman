import {
  dismissBackupStripForShift,
  getCachedStorageEnvironment,
  shouldShowRiskBasedBackupStrip
} from "@entities/profile/storage-health";
import {
  getVoiceSnapshot,
  onVoiceStateChange
} from "@features/crew-comms/sfu-voice";
import { onAppEvent } from "@shared/lib/events";
import { createUiIcon } from "@shared/ui/icons";
import { hasOpenModal } from "@shared/ui/toast-modal";
import { setTwoDisplayHeading } from "@shared/ui/two-display-text";

let voiceDictationActive = false;

onAppEvent("voice_dictation_active", ({ active }) => {
  voiceDictationActive = active;
});

export function isSterileCockpitInhibited(): boolean {
  if (hasOpenModal()) return true;
  if (voiceDictationActive) return true;
  if (
    typeof document !== "undefined" &&
    Boolean(document.querySelector("#wngman-dictation-hud:not(.hidden)"))
  ) {
    return true;
  }
  const voice = getVoiceSnapshot();
  if (voice.joined || voice.desiredJoined) return true;
  return false;
}

export function createRiskBasedBackupStrip(
  hostIdSuffix: "home" | "library"
): {
  readonly stripEl: HTMLElement;
  readonly refresh: () => void;
} {
  const stripEl = document.createElement("div");
  stripEl.id = `backup-nudge-strip-${hostIdSuffix}`;
  stripEl.className = "backup-nudge-strip hidden";
  stripEl.setAttribute("role", "region");
  stripEl.setAttribute("aria-label", "LOCAL BACKUP REMINDER");

  const lead = document.createElement("div");
  lead.className = "backup-nudge-lead";
  const icon = createUiIcon("save");
  const copy = document.createElement("span");
  copy.className = "backup-nudge-copy";
  setTwoDisplayHeading(
    copy,
    "UNSAVED LOCAL CHANGES",
    "SAVE DOWNLOCK-BACKUP.ZIP",
    " — "
  );
  lead.append(icon, copy);

  const actions = document.createElement("div");
  actions.className = "backup-nudge-actions";

  const saveBtn = document.createElement("button");
  saveBtn.type = "button";
  saveBtn.className = "btn-primary btn-strip-save-backup";
  saveBtn.textContent = "SAVE BACKUP (.ZIP)";
  let saving = false;
  saveBtn.addEventListener("click", () => {
    if (saving) return;
    saving = true;
    saveBtn.disabled = true;
    const gestureStartedAtMs = Date.now();
    void import("@features/backup-io/backup-io")
      .then((m) =>
        m.exportUnifiedFullBackupZip({
          includeCertPhotos: false,
          gestureStartedAtMs
        })
      )
      .finally(() => {
        saving = false;
        saveBtn.disabled = false;
        refresh();
      });
  });

  const dismissBtn = document.createElement("button");
  dismissBtn.type = "button";
  dismissBtn.className = "btn-secondary btn-icon-sq btn-strip-dismiss-backup";
  dismissBtn.setAttribute("aria-label", "DISMISS BACKUP REMINDER FOR SHIFT");
  dismissBtn.title = "DISMISS FOR SHIFT";
  dismissBtn.textContent = "✕";
  dismissBtn.addEventListener("click", () => {
    void dismissBackupStripForShift();
  });

  actions.append(saveBtn, dismissBtn);
  stripEl.append(lead, actions);

  const refresh = (): void => {
    if (isSterileCockpitInhibited()) {
      stripEl.classList.add("hidden");
      return;
    }
    const env = getCachedStorageEnvironment();
    const visible = shouldShowRiskBasedBackupStrip(Date.now(), env);
    stripEl.classList.toggle("hidden", !visible);
  };

  onAppEvent("storage_health_changed", refresh);
  onAppEvent("profile_changed", refresh);
  onAppEvent("library_changed", refresh);
  onAppEvent("sterile_cockpit_changed", refresh);
  onAppEvent("voice_dictation_active", refresh);
  onAppEvent("navigate", refresh);
  onVoiceStateChange(refresh);

  refresh();
  return { stripEl, refresh };
}
