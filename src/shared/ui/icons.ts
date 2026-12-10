import {
  appendExtendedUiIconPaths,
  createStatusSilhouette,
  type ExtendedUiIconName,
  type StatusSilhouetteKind,
  type StatusSilhouetteOptions
} from "@shared/ui/status-icons";

export {
  createStatusSilhouette,
  type StatusSilhouetteKind,
  type StatusSilhouetteOptions
};

const SVG_NS = "http://www.w3.org/2000/svg";

export type UiIconName =
  | ExtendedUiIconName
  | "arrowLeft"
  | "mic"
  | "qrFinder"
  | "plus"
  | "refresh"
  | "torch"
  | "share"
  | "save"
  | "fullscreen"
  | "star"
  | "play"
  | "pause"
  | "recenter"
  | "flag"
  | "folder"
  | "moreHorizontal"
  | "arrowToTop"
  | "search"
  | "toolBag"
  | "gear"
  | "torqueWrench"
  | "unitSwap"
  | "drillBit"
  | "mixScale"
  | "pressureGauge"
  | "boltZap"
  | "hexBolt"
  | "sheetBend"
  | "densityAlt"
  | "speakerOn"
  | "speakerMuted"
  | "pen"
  | "undo"
  | "stopwatch"
  | "chevronUp"
  | "chevronDown"
  | "chevronRight"
  | "phone"
  | "externalLink"
  | "fx"
  | "ruler"
  | "gauge"
  | "wrench"
  | "bolt"
  | "wave"
  | "plane"
  | "layers"
  | "calculator"
  | "interpolator"
  | "spreadAvg"
  | "tapThread"
  | "magnifier";

export interface UiIconOptions {
  readonly filled?: boolean;
  readonly className?: string;
}

function makePath(d: string, fill = "none", strokeWidth?: string): SVGPathElement {
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", d);
  if (fill !== "none") {
    path.setAttribute("fill", fill);
  }
  if (strokeWidth) {
    path.setAttribute("stroke-width", strokeWidth);
  }
  return path;
}

function makeCircle(
  cx: string,
  cy: string,
  r: string,
  fill = "none"
): SVGCircleElement {
  const circle = document.createElementNS(SVG_NS, "circle");
  circle.setAttribute("cx", cx);
  circle.setAttribute("cy", cy);
  circle.setAttribute("r", r);
  if (fill !== "none") {
    circle.setAttribute("fill", fill);
  }
  return circle;
}

export function createUiIcon(
  name: UiIconName,
  options: UiIconOptions = {}
): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute(
    "class",
    options.className ? `ui-svg-icon ${options.className}` : "ui-svg-icon"
  );
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.9");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");

  switch (name) {
    case "arrowLeft": {
      svg.setAttribute("stroke-width", "2.7");
      svg.append(
        makePath("M19 12H5", "none", "2.7"),
        makePath("m11.5 5.5-6.5 6.5 6.5 6.5", "none", "2.7")
      );
      break;
    }
    case "mic": {
      svg.append(
        makePath(
          "M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Z",
          options.filled ? "currentColor" : "none"
        ),
        makePath("M19 11a7 7 0 0 1-14 0"),
        makePath("M12 18v3"),
        makePath("M8.5 21h7")
      );
      break;
    }
    case "qrFinder": {
      svg.append(
        makePath("M3 8V5a2 2 0 0 1 2-2h3"),
        makePath("M16 3h3a2 2 0 0 1 2 2v3"),
        makePath("M21 16v3a2 2 0 0 1-2 2h-3"),
        makePath("M8 21H5a2 2 0 0 1-2-2v-3"),
        // Crisp vector "Q" + "R" centered inside finder brackets
        makePath(
          "M6.8 10.6a2.3 2.3 0 1 1 4.6 0v2.8a2.3 2.3 0 1 1-4.6 0v-2.8Z",
          "none",
          "1.75"
        ),
        makePath("M10.1 14.4 11.7 16", "none", "1.75"),
        makePath(
          "M13.6 15.7V8.3h2.3a1.85 1.85 0 0 1 0 3.7h-2.3",
          "none",
          "1.75"
        ),
        makePath("M15.7 12 17.6 15.7", "none", "1.75")
      );
      break;
    }
    case "plus": {
      svg.append(
        makePath("M12 5v14", "none", "2.35"),
        makePath("M5 12h14", "none", "2.35")
      );
      break;
    }
    case "refresh": {
      svg.append(
        makePath("M20 11A8 8 0 0 0 6.3 6.3L4 8.5"),
        makePath("M4 4v4.5h4.5"),
        makePath("M4 13a8 8 0 0 0 13.7 4.7L20 15.5"),
        makePath("M20 20v-4.5h-4.5")
      );
      break;
    }
    case "torch": {
      const bodyFill = options.filled ? "currentColor" : "none";
      svg.append(
        makePath(
          "M8 3h8l-1.6 5.2V19a2 2 0 0 1-2 2h-.8a2 2 0 0 1-2-2V8.2L8 3Z",
          bodyFill
        ),
        makePath("M8 6.2h8"),
        makePath("M12 11.5v2.5")
      );
      break;
    }
    case "share": {
      svg.append(
        makePath("M4 13.5V19a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5.5"),
        makePath("M12 15V3.5"),
        makePath("m7.5 8 4.5-4.5L16.5 8")
      );
      break;
    }
    case "save": {
      svg.append(
        makePath("M4 14.5V19a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4.5"),
        makePath("M12 3.5V15"),
        makePath("m7.5 10.5 4.5 4.5 4.5-4.5")
      );
      break;
    }
    case "fullscreen": {
      svg.append(
        makePath("M4 9V4h5"),
        makePath("M20 9V4h-5"),
        makePath("M4 15v5h5"),
        makePath("M20 15v5h-5")
      );
      break;
    }
    case "star": {
      svg.appendChild(
        makePath(
          "m12 3.2 2.72 5.51 6.08.88-4.4 4.29 1.04 6.06L12 17.08l-5.44 2.86 1.04-6.06-4.4-4.29 6.08-.88L12 3.2Z",
          options.filled ? "currentColor" : "none"
        )
      );
      break;
    }
    case "play": {
      svg.appendChild(
        makePath(
          "M7.5 5.2v13.6L18.5 12 7.5 5.2Z",
          options.filled ? "currentColor" : "none"
        )
      );
      break;
    }
    case "pause": {
      svg.append(
        makePath("M8.5 5.5v13", "none", "2.4"),
        makePath("M15.5 5.5v13", "none", "2.4")
      );
      break;
    }
    case "recenter": {
      svg.append(
        makeCircle("12", "12", "6.2"),
        makeCircle("12", "12", "1.6", "currentColor"),
        makePath("M12 2.5v3.3"),
        makePath("M12 18.2v3.3"),
        makePath("M2.5 12h3.3"),
        makePath("M18.2 12h3.3")
      );
      break;
    }
    case "flag": {
      svg.append(
        makePath("M5.5 21V4"),
        makePath(
          "M5.5 4.5h11.5l-2.3 3.8 2.3 3.7H5.5Z",
          options.filled ? "currentColor" : "none"
        )
      );
      break;
    }
    case "folder": {
      svg.appendChild(
        makePath(
          "M3 6.5A1.5 1.5 0 0 1 4.5 5h4.3l2.1 2.2h8.6A1.5 1.5 0 0 1 21 8.7v9.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5v-12Z",
          options.filled ? "currentColor" : "none"
        )
      );
      break;
    }
    case "moreHorizontal": {
      svg.append(
        makeCircle("6", "12", "1.45", "currentColor"),
        makeCircle("12", "12", "1.45", "currentColor"),
        makeCircle("18", "12", "1.45", "currentColor")
      );
      break;
    }
    case "arrowToTop": {
      svg.append(
        makePath("M5 4.5h14", "none", "2.2"),
        makePath("M12 20V8.2", "none", "2.2"),
        makePath("m7.2 12.8 4.8-4.8 4.8 4.8", "none", "2.2")
      );
      break;
    }
    case "search": {
      svg.append(
        makeCircle("10.8", "10.8", "6.3"),
        makePath("m15.5 15.5 4.5 4.5", "none", "2.2")
      );
      break;
    }
    case "toolBag": {
      svg.append(
        makePath("M8.5 7V5.4A1.9 1.9 0 0 1 10.4 3.5h3.2A1.9 1.9 0 0 1 15.5 5.4V7"),
        makePath("M4 8.5A1.5 1.5 0 0 1 5.5 7h13A1.5 1.5 0 0 1 20 8.5v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-10Z"),
        makePath("M4 12.2h16"),
        makePath("M12 10.6v3.2", "none", "2.2")
      );
      break;
    }
    case "gear": {
      svg.append(
        makeCircle("12", "12", "3.2"),
        makePath("M12 2.8v2.1M12 19.1v2.1M4.9 4.9l1.5 1.5M17.6 17.6l1.5 1.5M2.8 12h2.1M19.1 12h2.1M4.9 19.1l1.5-1.5M17.6 6.4l1.5-1.5", "none", "2.1"),
        makeCircle("12", "12", "6.8")
      );
      break;
    }
    case "torqueWrench": {
      svg.append(
        makePath("M14.7 6.3a4.5 4.5 0 0 0-5.9 5.9l-5 5a1.6 1.6 0 0 0 2.3 2.3l5-5a4.5 4.5 0 0 0 5.9-5.9l-2.4 2.4-2.3-2.3 2.4-2.4Z")
      );
      break;
    }
    case "unitSwap": {
      svg.append(
        makePath("M4 8h15"),
        makePath("m15 4 4 4-4 4"),
        makePath("M20 16H5"),
        makePath("m9 12-4 4 4 4")
      );
      break;
    }
    case "drillBit": {
      svg.append(
        makePath("M12 3 9.2 6.5v13a1 1 0 0 0 1 1h3.6a1 1 0 0 0 1-1v-13L12 3Z"),
        makePath("m9.2 9.5 5.6 2.5"),
        makePath("m9.2 13.5 5.6 2.5")
      );
      break;
    }
    case "mixScale": {
      svg.append(
        makePath("M6 4h12l-1.6 14.5a2 2 0 0 1-2 1.8H9.6a2 2 0 0 1-2-1.8L6 4Z"),
        makePath("M6.9 12h10.2"),
        makePath("M7.4 16h9.2")
      );
      break;
    }
    case "pressureGauge": {
      svg.append(
        makeCircle("12", "13", "7.5"),
        makePath("m12 13 3.6-3.6", "none", "2.2"),
        makeCircle("12", "13", "1.3", "currentColor"),
        makePath("M9.5 3h5")
      );
      break;
    }
    case "boltZap": {
      svg.appendChild(
        makePath(
          "M13.2 2.8 5.5 13.2h5.7l-1 8 8.3-10.4h-5.8l.5-8Z",
          options.filled ? "currentColor" : "none"
        )
      );
      break;
    }
    case "hexBolt": {
      svg.append(
        makePath("M12 3 19.5 7.3v9.4L12 21l-7.5-4.3V7.3L12 3Z"),
        makeCircle("12", "12", "3.4")
      );
      break;
    }
    case "sheetBend": {
      svg.append(
        makePath("M4 19h8.5a3 3 0 0 0 2.6-1.5L19.5 9", "none", "2.3"),
        makePath("M8.5 19a5.5 5.5 0 0 0 4.6-2.5")
      );
      break;
    }
    case "densityAlt": {
      svg.append(
        makePath("m3 19 6.2-10.5 4.1 6.5 2.7-4.2L21 19H3Z"),
        makePath("M15.5 4.5h5v5"),
        makePath("m15 10 5.5-5.5")
      );
      break;
    }
    case "speakerOn": {
      svg.append(
        makePath(
          "M11 5.5 6.4 9.2H3.5v5.6h2.9L11 18.5v-13Z",
          options.filled ? "currentColor" : "none"
        ),
        makePath("M14.8 9.2a4.4 4.4 0 0 1 0 5.6"),
        makePath("M17.5 6.8a7.8 7.8 0 0 1 0 10.4")
      );
      break;
    }
    case "speakerMuted": {
      svg.append(
        makePath(
          "M11 5.5 6.4 9.2H3.5v5.6h2.9L11 18.5v-13Z",
          options.filled ? "currentColor" : "none"
        ),
        makePath("M14.8 9.2a4.4 4.4 0 0 1 0 5.6"),
        makePath("M17.5 6.8a7.8 7.8 0 0 1 0 10.4"),
        makeCircle("12", "12", "9.6"),
        makePath("m5.2 5.2 13.6 13.6", "none", "2.15")
      );
      break;
    }
    case "pen": {
      svg.append(
        makePath("M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5Z"),
        makePath("m14.5 5.5 3 3")
      );
      break;
    }
    case "undo": {
      svg.append(
        makePath("M9 14 4 9l5-5"),
        makePath("M4 9h10.5a5.5 5.5 0 0 1 0 11H11")
      );
      break;
    }
    case "stopwatch": {
      svg.append(
        makePath("M9.8 2.5h4.4", "none", "2.1"),
        makePath("M12 2.5v2.3", "none", "2.1"),
        makePath("m17.5 5.6 1.4-1.4", "none", "2"),
        makeCircle("12", "13.3", "7.7"),
        makePath("M12 9.3v4.1l2.6 1.7", "none", "2.1")
      );
      break;
    }
    case "chevronUp": {
      svg.setAttribute("stroke-width", "2");
      svg.appendChild(makePath("m6 15 6-6 6 6", "none", "2"));
      break;
    }
    case "chevronDown": {
      svg.setAttribute("stroke-width", "2");
      svg.appendChild(makePath("m6 9 6 6 6-6", "none", "2"));
      break;
    }
    case "chevronRight": {
      svg.setAttribute("stroke-width", "2");
      svg.appendChild(makePath("m9 6 6 6-6 6", "none", "2"));
      break;
    }
    case "phone": {
      svg.setAttribute("stroke-width", "2");
      svg.appendChild(
        makePath(
          "M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92Z",
          "none",
          "2"
        )
      );
      break;
    }
    case "externalLink": {
      svg.setAttribute("stroke-width", "2");
      svg.append(
        makePath("M15 3h6v6", "none", "2"),
        makePath("M10 14 21 3", "none", "2"),
        makePath(
          "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6",
          "none",
          "2"
        )
      );
      break;
    }
    case "fx": {
      svg.setAttribute("stroke-width", "2");
      svg.append(
        makePath("M10.5 5.5A2.5 2.5 0 0 0 8 8v9.5A2.5 2.5 0 0 1 5.5 20", "none", "2"),
        makePath("M5.5 11.5h5", "none", "2"),
        makePath("m14 10.5 5 6", "none", "2"),
        makePath("m19 10.5-5 6", "none", "2")
      );
      break;
    }
    case "ruler": {
      svg.setAttribute("stroke-width", "2");
      svg.append(
        makePath("M4 7.5A1.5 1.5 0 0 1 5.5 6h13A1.5 1.5 0 0 1 20 7.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 16.5v-9Z", "none", "2"),
        makePath("M8 6v3.5M12 6v5M16 6v3.5", "none", "2")
      );
      break;
    }
    case "gauge": {
      svg.setAttribute("stroke-width", "2");
      svg.append(
        makePath("M4.2 17.5a8.5 8.5 0 1 1 15.6 0", "none", "2"),
        makePath("m12 14 3.8-3.8", "none", "2"),
        makeCircle("12", "14", "1.4", "currentColor")
      );
      break;
    }
    case "wrench": {
      svg.setAttribute("stroke-width", "2");
      svg.appendChild(
        makePath(
          "M14.7 6.3a4.5 4.5 0 0 0-5.9 5.9l-5 5a1.6 1.6 0 0 0 2.3 2.3l5-5a4.5 4.5 0 0 0 5.9-5.9l-2.4 2.4-2.3-2.3 2.4-2.4Z",
          "none",
          "2"
        )
      );
      break;
    }
    case "bolt": {
      svg.setAttribute("stroke-width", "2");
      svg.appendChild(
        makePath("M13 3 5.5 13.2h5.7l-1 7.8L18.5 10.8h-5.8L13 3Z", "none", "2")
      );
      break;
    }
    case "wave": {
      svg.setAttribute("stroke-width", "2");
      svg.appendChild(
        makePath("M2.5 12c2-5.5 4.5-5.5 6.5 0s4.5 5.5 6.5 0 4-5.5 6 0", "none", "2")
      );
      break;
    }
    case "plane": {
      svg.setAttribute("stroke-width", "2");
      svg.appendChild(
        makePath(
          "M12 3v18M4 13l8-3.5 8 3.5M8.5 20 12 18.2 15.5 20",
          "none",
          "2"
        )
      );
      break;
    }
    case "layers": {
      svg.setAttribute("stroke-width", "2");
      svg.append(
        makePath("m12 4 8.5 4.5L12 13 3.5 8.5 12 4Z", "none", "2"),
        makePath("m3.5 12.5 8.5 4.5 8.5-4.5", "none", "2"),
        makePath("m3.5 16.5 8.5 4.5 8.5-4.5", "none", "2")
      );
      break;
    }
    case "calculator": {
      svg.append(
        makePath("M5 3.5h14A1.5 1.5 0 0 1 20.5 5v14a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 19V5A1.5 1.5 0 0 1 5 3.5Z"),
        makePath("M7 7.5h10"),
        makePath("M8 12h.01M12 12h.01M16 12h.01M8 16h.01M12 16h.01M16 16h.01", "none", "2.4")
      );
      break;
    }
    case "interpolator": {
      svg.append(
        makePath("M4 19V5M4 19h16m-13-4 10-8"),
        makeCircle("7", "15", "1.7"),
        makeCircle("17", "7", "1.7")
      );
      break;
    }
    case "spreadAvg": {
      svg.appendChild(makePath("M4 12h16M8 6v12M6 6h4M6 18h4m6-9.5v7m-2-7h4m-4 7h4"));
      break;
    }
    case "tapThread": {
      svg.appendChild(makePath("M5 5h14M12 5v15M9 10l6 2M9 14l6 2m-.5 2 5 1.5"));
      break;
    }
    case "magnifier": {
      svg.append(
        makeCircle("10.5", "10.5", "6.5"),
        makePath("m15.3 15.3 5.2 5.2M10.5 8v5M8 10.5h5")
      );
      break;
    }
    default: {
      appendExtendedUiIconPaths(svg, name);
      break;
    }
  }

  return svg;
}

export function setDisclosureChevron(
  hostEl: HTMLElement,
  expanded: boolean,
  className = "ui-disclosure-chevron"
): void {
  hostEl.textContent = "";
  hostEl.setAttribute("aria-hidden", "true");
  hostEl.appendChild(
    createUiIcon(expanded ? "chevronUp" : "chevronDown", { className })
  );
}

export function setButtonIcon(
  buttonEl: HTMLButtonElement,
  iconName: UiIconName,
  accessibleLabel: string,
  options: UiIconOptions = {}
): void {
  buttonEl.textContent = "";
  buttonEl.setAttribute("aria-label", accessibleLabel);
  buttonEl.title = accessibleLabel;
  buttonEl.appendChild(createUiIcon(iconName, options));
}

export interface ClearableInputHandle {
  readonly wrapEl: HTMLDivElement;
  readonly clearBtnEl: HTMLButtonElement;
  readonly syncVisibility: () => void;
}

export function wrapInputWithClearButton(
  inputEl: HTMLInputElement,
  clearLabel = "CLEAR INPUT"
): ClearableInputHandle {
  const wrapEl = document.createElement("div");
  wrapEl.className = "input-clear-wrap";

  const clearBtnEl = document.createElement("button");
  clearBtnEl.type = "button";
  clearBtnEl.className = "input-clear-x hidden";
  clearBtnEl.setAttribute("aria-label", clearLabel);
  clearBtnEl.title = clearLabel;
  clearBtnEl.textContent = "✕";

  const protoDesc = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value"
  );

  const syncVisibility = (): void => {
    const rawVal = protoDesc?.get
      ? String(protoDesc.get.call(inputEl) ?? "")
      : inputEl.value;
    const hasText = rawVal.length > 0;
    clearBtnEl.classList.toggle("hidden", !hasText);
    inputEl.classList.toggle("has-clear-btn", hasText);
  };

  if (protoDesc?.get && protoDesc?.set) {
    Object.defineProperty(inputEl, "value", {
      configurable: true,
      enumerable: true,
      get(): string {
        return String(protoDesc.get!.call(inputEl) ?? "");
      },
      set(nextVal: string): void {
        protoDesc.set!.call(inputEl, nextVal);
        syncVisibility();
      }
    });
  }

  inputEl.addEventListener("input", syncVisibility);
  inputEl.addEventListener("change", syncVisibility);

  clearBtnEl.addEventListener("click", () => {
    inputEl.value = "";
    syncVisibility();
    inputEl.dispatchEvent(new Event("input", { bubbles: true }));
    inputEl.focus();
  });

  wrapEl.append(inputEl, clearBtnEl);
  syncVisibility();
  return { wrapEl, clearBtnEl, syncVisibility };
}
