const SVG_NS = "http://www.w3.org/2000/svg";

export type UiIconName =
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
  | "search";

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
  }

  return svg;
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
