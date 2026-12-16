import { createUiIcon } from "@shared/ui/icons";

export interface TorchToggleController {
  readonly buttonEl: HTMLButtonElement;
  readonly attachStream: (stream: MediaStream | null) => void;
  readonly reset: () => Promise<void>;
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
  baseClassName = "cam-torch-btn",
  options?: { readonly label?: string }
): TorchToggleController {
  let activeTrack: MediaStreamTrack | null = null;
  let torchOn = false;
  let busy = false;
  let generation = 0;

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
    if (options?.label) {
      const lbl = document.createElement("span");
      lbl.textContent = options.label;
      buttonEl.appendChild(lbl);
    }
  };
  syncUi();

  const reset = (): Promise<void> => {
    generation += 1;
    const prevTrack = activeTrack;
    const wasOn = torchOn;
    activeTrack = null;
    torchOn = false;
    busy = false;
    syncUi();
    buttonEl.classList.add("hidden");

    if (prevTrack && wasOn && prevTrack.readyState === "live") {
      const offPromise = applyTrackTorch(prevTrack, false).then(() => {});
      return Promise.race([
        offPromise,
        new Promise<void>((resolve) => {
          setTimeout(resolve, 40);
        })
      ]);
    }
    return Promise.resolve();
  };

  const attachStream = (stream: MediaStream | null): void => {
    generation += 1;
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
    const opGen = generation;
    const trackForOp = activeTrack;

    void (async () => {
      const ok = await applyTrackTorch(trackForOp, nextState);
      if (opGen !== generation || activeTrack !== trackForOp) {
        return;
      }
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
