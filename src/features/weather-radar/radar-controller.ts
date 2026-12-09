import "leaflet/dist/leaflet.css";
import * as L from "leaflet";
import { getDefaultStationCoords } from "@entities/weather/store";
import { toIcaoStation } from "@shared/lib/format";
import { setButtonIcon } from "@shared/ui/icons";

export interface NexradFrameDef {
  readonly layer: string;
  readonly label: string;
}

export interface MountRadarOptions {
  readonly container: HTMLElement;
  readonly timeLabelEl: HTMLElement | null;
  readonly playButtonEl: HTMLElement | null;
  readonly stationRaw: string;
  readonly lat?: number;
  readonly lon?: number;
  readonly isOffline?: boolean;
}

export const IEM_NEXRAD_FRAMES: readonly NexradFrameDef[] = [
  { layer: "nexrad-n0q-900913-m50m", label: "-50 MIN" },
  { layer: "nexrad-n0q-900913-m45m", label: "-45 MIN" },
  { layer: "nexrad-n0q-900913-m40m", label: "-40 MIN" },
  { layer: "nexrad-n0q-900913-m35m", label: "-35 MIN" },
  { layer: "nexrad-n0q-900913-m30m", label: "-30 MIN" },
  { layer: "nexrad-n0q-900913-m25m", label: "-25 MIN" },
  { layer: "nexrad-n0q-900913-m20m", label: "-20 MIN" },
  { layer: "nexrad-n0q-900913-m15m", label: "-15 MIN" },
  { layer: "nexrad-n0q-900913-m10m", label: "-10 MIN" },
  { layer: "nexrad-n0q-900913-m05m", label: "-5 MIN" },
  { layer: "nexrad-n0q-900913", label: "LIVE" }
];

const DEFAULT_ZOOM = 8;
const RADAR_OPACITY = 0.68;
const FRAME_INTERVAL_MS = 650;

let radarMap: L.Map | null = null;
let stationMarker: L.CircleMarker | null = null;
let frameLayers: (L.TileLayer | null)[] = [];
let historyMounted = false;
let currentFrameIdx = IEM_NEXRAD_FRAMES.length - 1;
let isPlaying = true;
let isUserGesturing = false;
let loopTimer: ReturnType<typeof setInterval> | null = null;
let preloadTimer: ReturnType<typeof setTimeout> | null = null;
let activeStationIcao = "";
let homeCoords: [number, number] = [32.8471, -96.8518];
let boundTimeLabelEl: HTMLElement | null = null;
let boundPlayBtnEl: HTMLElement | null = null;

export function computeWindArrowRotation(deg: number | null): number | null {
  if (deg === null || !Number.isFinite(deg)) return null;
  return (Math.round(deg) + 180) % 360;
}

function clearLoopTimers(): void {
  if (loopTimer) {
    clearInterval(loopTimer);
    loopTimer = null;
  }
  if (preloadTimer) {
    clearTimeout(preloadTimer);
    preloadTimer = null;
  }
}

function updatePlayButtonLabel(): void {
  if (boundPlayBtnEl instanceof HTMLButtonElement) {
    setButtonIcon(
      boundPlayBtnEl,
      isPlaying ? "pause" : "play",
      isPlaying ? "PAUSE RADAR LOOP" : "PLAY RADAR LOOP",
      { filled: !isPlaying }
    );
  }
}

function createNexradTileLayer(frameIndex: number, visible: boolean): L.TileLayer {
  const frame = IEM_NEXRAD_FRAMES[frameIndex]!;
  return L.tileLayer(`/api/tiles/nexrad/${frame.layer}/{z}/{x}/{y}.png`, {
    opacity: visible ? RADAR_OPACITY : 0,
    maxNativeZoom: 12,
    maxZoom: 16,
    updateWhenIdle: true,
    keepBuffer: 1,
    zIndex: 20 + frameIndex,
    className: "nexrad-map-tiles"
  });
}

function ensureHistoricalFramesMounted(): void {
  if (!radarMap || historyMounted) return;
  historyMounted = true;
  for (let i = 0; i < IEM_NEXRAD_FRAMES.length - 1; i++) {
    if (!frameLayers[i]) {
      const layer = createNexradTileLayer(i, i === currentFrameIdx);
      layer.addTo(radarMap);
      frameLayers[i] = layer;
    }
  }
}

function showFrame(nextIdx: number): void {
  const total = IEM_NEXRAD_FRAMES.length;
  currentFrameIdx = ((nextIdx % total) + total) % total;

  for (let i = 0; i < total; i++) {
    const layer = frameLayers[i];
    if (layer) {
      layer.setOpacity(i === currentFrameIdx ? RADAR_OPACITY : 0);
    }
  }

  if (boundTimeLabelEl) {
    const label = IEM_NEXRAD_FRAMES[currentFrameIdx]?.label ?? "LIVE";
    boundTimeLabelEl.textContent = `LIVE NEXRAD • ${label}`;
  }
}

function startLoopIfEligible(): void {
  if (loopTimer) {
    clearInterval(loopTimer);
    loopTimer = null;
  }
  if (
    !radarMap ||
    !isPlaying ||
    isUserGesturing ||
    (typeof document !== "undefined" && document.hidden)
  ) {
    return;
  }

  if (!historyMounted) {
    if (!preloadTimer) {
      preloadTimer = setTimeout(() => {
        preloadTimer = null;
        if (!isUserGesturing && radarMap) {
          ensureHistoricalFramesMounted();
        }
      }, 900);
    }
  }

  loopTimer = setInterval(() => {
    if (!radarMap || isUserGesturing || document.hidden) {
      clearLoopTimers();
      return;
    }
    if (!historyMounted) {
      ensureHistoricalFramesMounted();
    }
    showFrame(currentFrameIdx + 1);
  }, FRAME_INTERVAL_MS);
}

export function destroyWeatherRadar(): void {
  clearLoopTimers();
  if (radarMap) {
    try {
      radarMap.remove();
    } catch {
      // Ignore teardown errors on detached DOM nodes
    }
  }
  radarMap = null;
  stationMarker = null;
  frameLayers = [];
  historyMounted = false;
  isUserGesturing = false;
  activeStationIcao = "";
}

export function mountOrUpdateWeatherRadar(options: MountRadarOptions): void {
  boundTimeLabelEl = options.timeLabelEl;
  boundPlayBtnEl = options.playButtonEl;
  updatePlayButtonLabel();

  const offlineNow =
    Boolean(options.isOffline) &&
    typeof navigator !== "undefined" &&
    !navigator.onLine;

  if (offlineNow) {
    destroyWeatherRadar();
    options.container.innerHTML = `<div class="empty-note" style="height:100%;display:flex;align-items:center;justify-content:center;">RADAR UNAVAILABLE OFFLINE</div>`;
    if (boundTimeLabelEl) {
      boundTimeLabelEl.textContent = "LIVE NEXRAD • OFFLINE";
    }
    return;
  }

  const icao = toIcaoStation(options.stationRaw) || "KDAL";
  const [fallbackLat, fallbackLon] = getDefaultStationCoords(options.stationRaw);
  const lat =
    typeof options.lat === "number" && Number.isFinite(options.lat)
      ? options.lat
      : fallbackLat;
  const lon =
    typeof options.lon === "number" && Number.isFinite(options.lon)
      ? options.lon
      : fallbackLon;
  homeCoords = [lat, lon];

  if (radarMap && radarMap.getContainer() !== options.container) {
    destroyWeatherRadar();
  }

  if (!radarMap) {
    options.container.innerHTML = "";
    const map = L.map(options.container, {
      center: homeCoords,
      zoom: DEFAULT_ZOOM,
      minZoom: 4,
      maxZoom: 16,
      zoomControl: true,
      attributionControl: false
    });

    L.tileLayer("/api/tiles/base/{z}/{x}/{y}.png", {
      maxZoom: 16,
      updateWhenIdle: true,
      keepBuffer: 2,
      className: "base-map-tiles"
    }).addTo(map);

    frameLayers = Array<L.TileLayer | null>(IEM_NEXRAD_FRAMES.length).fill(null);
    const liveIdx = IEM_NEXRAD_FRAMES.length - 1;
    const liveLayer = createNexradTileLayer(liveIdx, true);
    liveLayer.addTo(map);
    frameLayers[liveIdx] = liveLayer;
    historyMounted = false;
    currentFrameIdx = liveIdx;

    stationMarker = L.circleMarker(homeCoords, {
      radius: 6,
      color: "#f59e0b",
      fillColor: "#f59e0b",
      fillOpacity: 0.9,
      weight: 2
    }).addTo(map);

    map.on("movestart zoomstart", () => {
      isUserGesturing = true;
      clearLoopTimers();
    });

    map.on("moveend zoomend", () => {
      isUserGesturing = false;
      startLoopIfEligible();
    });

    radarMap = map;
    activeStationIcao = icao;
    showFrame(liveIdx);
  } else {
    stationMarker?.setLatLng(homeCoords);
    if (activeStationIcao !== icao) {
      radarMap.setView(homeCoords, DEFAULT_ZOOM);
      activeStationIcao = icao;
    }
    setTimeout(() => {
      radarMap?.invalidateSize();
    }, 80);
  }

  startLoopIfEligible();
}

export function recenterWeatherRadar(): void {
  if (!radarMap) return;
  radarMap.setView(homeCoords, DEFAULT_ZOOM, { animate: true });
}

export function toggleWeatherRadarPlayback(): boolean {
  isPlaying = !isPlaying;
  updatePlayButtonLabel();
  if (isPlaying) {
    startLoopIfEligible();
  } else {
    clearLoopTimers();
    showFrame(IEM_NEXRAD_FRAMES.length - 1);
  }
  return isPlaying;
}

export function pauseWeatherRadarLoop(): void {
  clearLoopTimers();
}

export function resumeWeatherRadarLoop(): void {
  if (!radarMap) return;
  setTimeout(() => {
    radarMap?.invalidateSize();
    startLoopIfEligible();
  }, 120);
}
