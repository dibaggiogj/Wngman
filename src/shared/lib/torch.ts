export interface TorchToggleController {
  readonly buttonEl: HTMLButtonElement;
  readonly attachStream: (stream: MediaStream | null) => void;
  readonly reset: () => void;
}

interface TorchMediaCapabilities extends MediaTrackCapabilities {
  readonly torch?: boolean;
}

function createFlashlightIconSvg(): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "15");
  svg.setAttribute("height", "15");
  svg.setAttribute("fill", "currentColor");
  svg.setAttribute("aria-hidden", "true");

  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", "M13 2L4 14h7l-1 8 9-12h-7l1-8z");
  svg.appendChild(path);
  return svg;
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

  const iconEl = createFlashlightIconSvg();
  const labelEl = document.createElement("span");
  labelEl.textContent = "FLASHLIGHT";
  buttonEl.append(iconEl, labelEl);

  const syncUi = (): void => {
    buttonEl.classList.toggle("is-on", torchOn);
    buttonEl.setAttribute("aria-pressed", torchOn ? "true" : "false");
  };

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
