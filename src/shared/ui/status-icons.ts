const SVG_NS = "http://www.w3.org/2000/svg";

export type StatusSilhouetteKind =
  | "warning"
  | "caution"
  | "comms"
  | "verified";

export type ExtendedUiIconName =
  | "warningOutline"
  | "waterDrop"
  | "swapHoriz"
  | "check"
  | "archive"
  | "helpQuestion"
  | "camera";

export interface StatusSilhouetteOptions {
  readonly cutoutBang?: boolean;
  readonly className?: string;
}

/**
 * Redundant Coding Set #1 Avionics Silhouettes:
 * - warning  (triangle): Solid triangle (optional evenodd "!" cutout on compact flags)
 * - caution  (diamond): Solid diamond
 * - comms    (circle): Solid circle
 * - verified (✓): Bold vector check
 */
export function createStatusSilhouette(
  kind: StatusSilhouetteKind,
  options: StatusSilhouetteOptions = {}
): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute(
    "class",
    options.className
      ? `ui-status-silhouette ${options.className}`
      : "ui-status-silhouette"
  );
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("data-status-silhouette", kind);

  if (kind === "warning") {
    const path = document.createElementNS(SVG_NS, "path");
    if (options.cutoutBang) {
      path.setAttribute(
        "d",
        "M12 2.4 22.2 20.4H1.8L12 2.4Zm-1.25 6.3v5.4h2.5V8.7h-2.5Zm0 7.1v2.4h2.5v-2.4h-2.5Z"
      );
      path.setAttribute("fill-rule", "evenodd");
    } else {
      path.setAttribute("d", "M12 2.8 21.8 20.2H2.2L12 2.8Z");
    }
    path.setAttribute("fill", "currentColor");
    path.setAttribute("stroke", "none");
    svg.appendChild(path);
    return svg;
  }

  if (kind === "caution") {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", "M12 2.4 21.6 12 12 21.6 2.4 12 12 2.4Z");
    path.setAttribute("fill", "currentColor");
    path.setAttribute("stroke", "none");
    svg.appendChild(path);
    return svg;
  }

  if (kind === "comms") {
    const circle = document.createElementNS(SVG_NS, "circle");
    circle.setAttribute("cx", "12");
    circle.setAttribute("cy", "12");
    circle.setAttribute("r", "7.4");
    circle.setAttribute("fill", "currentColor");
    circle.setAttribute("stroke", "none");
    svg.appendChild(circle);
    return svg;
  }

  // verified (✓)
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2.9");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  const check = document.createElementNS(SVG_NS, "path");
  check.setAttribute("d", "M4.5 12.6 9.6 17.7 19.6 6.7");
  svg.appendChild(check);
  return svg;
}

export function appendExtendedUiIconPaths(
  svg: SVGSVGElement,
  name: ExtendedUiIconName
): boolean {
  svg.setAttribute("stroke-width", "2");
  if (name === "warningOutline") {
    const tri = document.createElementNS(SVG_NS, "path");
    tri.setAttribute(
      "d",
      "M10.3 3.9 2.6 17.5A2 2 0 0 0 4.3 20.5h15.4a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"
    );
    const stem = document.createElementNS(SVG_NS, "path");
    stem.setAttribute("d", "M12 9v4.5");
    const dot = document.createElementNS(SVG_NS, "path");
    dot.setAttribute("d", "M12 17h.01");
    dot.setAttribute("stroke-width", "2.6");
    svg.append(tri, stem, dot);
    return true;
  }

  if (name === "waterDrop") {
    const drop = document.createElementNS(SVG_NS, "path");
    drop.setAttribute(
      "d",
      "M12 3.2c-3.8 4.8-6 8.1-6 11.1a6 6 0 0 0 12 0c0-3-2.2-6.3-6-11.1Z"
    );
    svg.appendChild(drop);
    return true;
  }

  if (name === "swapHoriz") {
    const p1 = document.createElementNS(SVG_NS, "path");
    p1.setAttribute("d", "M4 8h15m-4-4 4 4-4 4");
    const p2 = document.createElementNS(SVG_NS, "path");
    p2.setAttribute("d", "M20 16H5m4-4-4 4 4 4");
    svg.append(p1, p2);
    return true;
  }

  if (name === "check") {
    svg.setAttribute("stroke-width", "2.4");
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", "M5 12.5 9.8 17.3 19.2 7.2");
    svg.appendChild(p);
    return true;
  }

  if (name === "archive") {
    const sheet = document.createElementNS(SVG_NS, "path");
    sheet.setAttribute(
      "d",
      "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"
    );
    const fold = document.createElementNS(SVG_NS, "path");
    fold.setAttribute("d", "M14 2v6h6");
    const zipTeeth = document.createElementNS(SVG_NS, "path");
    zipTeeth.setAttribute("d", "M10 6h2M9 9h2M10 12h2");
    const zipPull = document.createElementNS(SVG_NS, "rect");
    zipPull.setAttribute("x", "9");
    zipPull.setAttribute("y", "15");
    zipPull.setAttribute("width", "3");
    zipPull.setAttribute("height", "3.5");
    zipPull.setAttribute("rx", "0.6");
    svg.append(sheet, fold, zipTeeth, zipPull);
    return true;
  }

  if (name === "helpQuestion") {
    const curve = document.createElementNS(SVG_NS, "path");
    curve.setAttribute(
      "d",
      "M8.7 8.6a3.35 3.35 0 1 1 5.15 2.85c-1.1.72-1.85 1.4-1.85 2.7v.65"
    );
    const dot = document.createElementNS(SVG_NS, "path");
    dot.setAttribute("d", "M12 18.4h.01");
    dot.setAttribute("stroke-width", "2.6");
    svg.append(curve, dot);
    return true;
  }

  if (name === "camera") {
    svg.setAttribute("width", "20");
    svg.setAttribute("height", "20");
    svg.style.width = "20px";
    svg.style.height = "20px";
    const body = document.createElementNS(SVG_NS, "path");
    body.setAttribute(
      "d",
      "M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3Z"
    );
    const lens = document.createElementNS(SVG_NS, "circle");
    lens.setAttribute("cx", "12");
    lens.setAttribute("cy", "13");
    lens.setAttribute("r", "3.5");
    svg.append(body, lens);
    return true;
  }

  return false;
}
