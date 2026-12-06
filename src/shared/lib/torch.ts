import { createUiIcon } from "@shared/ui/icons";

export interface TorchToggleController {
  readonly buttonEl: HTMLButtonElement;
  readonly attachStream: (stream: MediaStream | null) => void;
  readonly reset: () => void;
}

interface TorchMediaCapabilities extends MediaTrackCapabilities {
  readonly torch?: boolean;
}

function trackSupportsTorch(track: MediaStreamTrack | undefined): boolean {
  if (!track || typeof track.getCapabilities !== "function") return false;
  try {
    const caps = track.getCapabilities() as TorchMediaCapabilities;
    return caps?.torch === true;
  } catch {
    return false;
  }
}

async function applyTrackTorch(
  track: MediaStreamTrack,
  enabled: boolean
): Promise<boolean> {
  try {
    await track.applyConstraints({
      advanced: [{ torch: enabled } as MediaTrackConstraintSet]
    });
    return true;
  } catch {
    try {
      await track.applyConstraints({
        torch: enabled
      } as MediaTrackConstraints);
      return true;
    } catch {
      return false;
    }
  }
}

export function createTorchToggleController(
  baseClassName = "cam-torch-btn"
): TorchToggleController {
  let activeTrack: MediaStreamTrack | null = null;
  let torchOn = false;
  let busy = false;

  const buttonEl = document.createElement("button");
  buttonEl.type = "button";
  buttonEl.className = `${baseClassName} hidden`;
  buttonEl.setAttribute("aria-pressed", "false");
  buttonEl.setAttribute("aria-label", "FLASHLIGHT");
  buttonEl.title = "FLASHLIGHT";

  const syncUi = (): void => {
    buttonEl.classList.toggle("is-on", torchOn);
    buttonEl.setAttribute("aria-pressed", torchOn ? "true" : "false");
    buttonEl.title = torchOn ? "FLASHLIGHT ON" : "FLASHLIGHT";
    buttonEl.textContent = "";
    buttonEl.appendChild(createUiIcon("torch", { filled: torchOn }));
  };
  syncUi();

  const reset = (): void => {
    if (activeTrack && torchOn && activeTrack.readyState === "live") {
      void applyTrackTorch(activeTrack, false);
    }
    activeTrack = null;
    torchOn = false;
    busy = false;
    syncUi();
    buttonEl.classList.add("hidden");
  };

  const attachStream = (stream: MediaStream | null): void => {
    activeTrack = null;
    torchOn = false;
    busy = false;
    syncUi();

    const videoTrack = stream?.getVideoTracks()[0];
    if (!trackSupportsTorch(videoTrack)) {
      buttonEl.classList.add("hidden");
      return;
    }

    activeTrack = videoTrack ?? null;
    buttonEl.classList.remove("hidden");
  };

  buttonEl.addEventListener("click", () => {
    if (!activeTrack || activeTrack.readyState !== "live" || busy) return;
    busy = true;
    const nextState = !torchOn;

    void (async () => {
      const ok = await applyTrackTorch(activeTrack!, nextState);
      busy = false;
      if (!ok) {
        torchOn = false;
        syncUi();
        buttonEl.classList.add("hidden");
        return;
      }
      torchOn = nextState;
      syncUi();
    })();
  });

  return { buttonEl, attachStream, reset };
}
