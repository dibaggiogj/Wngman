export interface WeatherPageAlertsBridgeAdapter {
  readonly syncCompanyAlertsBlock: (blockEl: HTMLElement) => void;
  readonly decorateForecastHourChip: (
    chipEl: HTMLElement,
    timeEl: HTMLElement,
    hourIndex: number
  ) => void;
}

let activeAdapter: WeatherPageAlertsBridgeAdapter | null = null;
const bridgeListeners = new Set<() => void>();

export function registerWeatherPageAlertsBridge(
  adapter: WeatherPageAlertsBridgeAdapter | null
): void {
  activeAdapter = adapter;
  notifyWeatherPageAlertsBridgeChanged();
}

export function getWeatherPageAlertsBridge(): WeatherPageAlertsBridgeAdapter | null {
  return activeAdapter;
}

export function notifyWeatherPageAlertsBridgeChanged(): void {
  for (const fn of Array.from(bridgeListeners)) {
    try {
      fn();
    } catch {
      // Isolate listener errors
    }
  }
}

export function subscribeWeatherPageAlertsBridge(
  listener: () => void
): () => void {
  bridgeListeners.add(listener);
  return (): void => {
    bridgeListeners.delete(listener);
  };
}
