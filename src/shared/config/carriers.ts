export interface PublicCarrierOption {
  readonly code: string;
  readonly name: string;
  readonly label: string;
}

export const PUBLIC_US_CARRIERS: readonly PublicCarrierOption[] = [
  { code: "ABX", name: "ABX AIR", label: "ABX AIR (ABX)" },
  { code: "8C", name: "AIR TRANSPORT INTL", label: "AIR TRANSPORT INTL (8C)" },
  { code: "ZW", name: "AIR WISCONSIN", label: "AIR WISCONSIN (ZW)" },
  { code: "AS", name: "ALASKA AIRLINES", label: "ALASKA AIRLINES (AS)" },
  { code: "G4", name: "ALLEGIANT AIR", label: "ALLEGIANT AIR (G4)" },
  { code: "AA", name: "AMERICAN AIRLINES", label: "AMERICAN AIRLINES (AA)" },
  { code: "M6", name: "AMERIJET INTL", label: "AMERIJET INTL (M6)" },
  { code: "5Y", name: "ATLAS AIR", label: "ATLAS AIR (5Y)" },
  { code: "XP", name: "AVELO AIRLINES", label: "AVELO AIRLINES (XP)" },
  { code: "MX", name: "BREEZE AIRWAYS", label: "BREEZE AIRWAYS (MX)" },
  { code: "C5", name: "COMMUTEAIR", label: "COMMUTEAIR (C5)" },
  { code: "DL", name: "DELTA AIR LINES", label: "DELTA AIR LINES (DL)" },
  { code: "9E", name: "ENDEAVOR AIR", label: "ENDEAVOR AIR (9E)" },
  { code: "MQ", name: "ENVOY AIR", label: "ENVOY AIR (MQ)" },
  { code: "FX", name: "FEDEX EXPRESS", label: "FEDEX EXPRESS (FX)" },
  { code: "F9", name: "FRONTIER AIRLINES", label: "FRONTIER AIRLINES (F9)" },
  { code: "G7", name: "GOJET AIRLINES", label: "GOJET AIRLINES (G7)" },
  { code: "HA", name: "HAWAIIAN AIRLINES", label: "HAWAIIAN AIRLINES (HA)" },
  { code: "QX", name: "HORIZON AIR", label: "HORIZON AIR (QX)" },
  { code: "B6", name: "JETBLUE AIRWAYS", label: "JETBLUE AIRWAYS (B6)" },
  { code: "K4", name: "KALITTA AIR", label: "KALITTA AIR (K4)" },
  { code: "YV", name: "MESA AIRLINES", label: "MESA AIRLINES (YV)" },
  { code: "PO", name: "POLAR AIR CARGO", label: "POLAR AIR CARGO (PO)" },
  { code: "OH", name: "PSA AIRLINES", label: "PSA AIRLINES (OH)" },
  { code: "YX", name: "REPUBLIC AIRWAYS", label: "REPUBLIC AIRWAYS (YX)" },
  { code: "OO", name: "SKYWEST AIRLINES", label: "SKYWEST AIRLINES (OO)" },
  { code: "WN", name: "SOUTHWEST AIRLINES", label: "SOUTHWEST AIRLINES (WN)" },
  { code: "NK", name: "SPIRIT AIRLINES", label: "SPIRIT AIRLINES (NK)" },
  { code: "SY", name: "SUN COUNTRY AIRLINES", label: "SUN COUNTRY AIRLINES (SY)" },
  { code: "UA", name: "UNITED AIRLINES", label: "UNITED AIRLINES (UA)" },
  { code: "5X", name: "UPS AIRLINES", label: "UPS AIRLINES (5X)" }
];

const CARRIER_ORDER_INDEX = new Map<string, number>(
  PUBLIC_US_CARRIERS.map((item, idx) => [item.code, idx])
);

const CARRIER_BY_CODE = new Map<string, PublicCarrierOption>(
  PUBLIC_US_CARRIERS.map((item) => [item.code, item])
);

export function sanitizeCarrierFilterCodes(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const unique = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const upper = item.trim().toUpperCase();
    if (CARRIER_ORDER_INDEX.has(upper)) {
      unique.add(upper);
    }
  }
  return Array.from(unique).sort(
    (a, b) => (CARRIER_ORDER_INDEX.get(a) ?? 999) - (CARRIER_ORDER_INDEX.get(b) ?? 999)
  );
}

export function getCarrierOptionByCode(code: string): PublicCarrierOption | undefined {
  return CARRIER_BY_CODE.get(code.trim().toUpperCase());
}

export function formatCarrierSummaryLabel(codes: readonly string[]): string {
  if (codes.length === 0) return "ALL CARRIERS";
  if (codes.length <= 3) return codes.join(", ");
  return `${codes.slice(0, 3).join(", ")} +${codes.length - 3}`;
}
