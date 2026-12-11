import {
  test as base,
  expect,
  type Locator,
  type Page
} from "@playwright/test";

export interface MockRoomStatusSummary {
  readonly crewCount: number;
  readonly voiceCount: number;
  readonly hotMicCount?: number;
  readonly lastMsgTs: number;
}

export interface MockRoomStatusResponseDto {
  readonly statuses: Readonly<Record<string, MockRoomStatusSummary>>;
  readonly stationLobbies: readonly string[];
  readonly isGrace?: boolean;
  readonly graceExpiresAt?: number | null;
}

export interface MockAircraftUpdateRequestDto {
  readonly station?: string;
  readonly tail?: string;
  readonly turnId?: string;
  readonly patch?: Record<string, unknown>;
}

export interface MockAircraftLeaveRequestDto {
  readonly tail?: string;
  readonly station?: string;
  readonly turnId?: string;
  readonly callsign?: string;
}

export interface MockAircraftLeaveResponseDto {
  readonly ok: true;
  readonly action: "pruned_empty_turn" | "detached" | "noop_stale";
}

/**
 * Shared Playwright test fixture enforcing zero uncaught page errors across tests.
 */
export const test = base.extend<{ pageErrors: string[] }>({
  pageErrors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on("pageerror", (err) => {
        errors.push(err.message);
      });
      await use(errors);
      expect(errors, "uncaught pageerror exceptions").toEqual([]);
    },
    { auto: true }
  ]
});

export { expect };

/**
 * Waits until the Service Worker is both ready AND actively controlling the page
 * so Workbox-precached lazy chunks load deterministically after `context.setOffline(true)`.
 */
export async function waitForServiceWorkerController(page: Page): Promise<void> {
  await page.evaluate(async () => {
    if (!("serviceWorker" in navigator)) return;
    await navigator.serviceWorker.ready;
    if (navigator.serviceWorker.controller) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 4_000);
      navigator.serviceWorker.addEventListener(
        "controllerchange",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true }
      );
      if (navigator.serviceWorker.controller) {
        clearTimeout(timer);
        resolve();
      }
    });
  });
}

/**
 * Performs a real mouse press-and-hold gesture (replacing synthetic `dispatchEvent`)
 * so pointer capture, multi-touch palm guards, and post-release ghost-click shields are exercised.
 */
export async function holdElementWithMouse(
  page: Page,
  loc: Locator,
  holdMs = 760
): Promise<void> {
  await loc.scrollIntoViewIfNeeded();
  await expect(loc).toBeVisible();
  const box = await loc.boundingBox();
  expect(box).not.toBeNull();
  const cx = box!.x + box!.width / 2;
  const cy = box!.y + box!.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.waitForTimeout(holdMs);
  await page.mouse.up();
}

/**
 * Computes WCAG 2.1 relative luminance contrast ratio for a selector against its composited background.
 */
export async function computeContrastRatio(page: Page, selector: string): Promise<number> {
  return page.evaluate((sel) => {
    const el = document.querySelector<HTMLElement>(sel);
    if (!el) return 0;
    const parseRgb = (raw: string): [number, number, number, number] => {
      const m = raw.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
      if (!m) return [0, 0, 0, 0];
      return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
    };
    const composite = (
      fg: [number, number, number, number],
      bg: [number, number, number]
    ): [number, number, number] => [
      fg[0] * fg[3] + bg[0] * (1 - fg[3]),
      fg[1] * fg[3] + bg[1] * (1 - fg[3]),
      fg[2] * fg[3] + bg[2] * (1 - fg[3])
    ];
    const chain: [number, number, number, number][] = [];
    let cur: HTMLElement | null = el;
    while (cur) {
      const c = parseRgb(getComputedStyle(cur).backgroundColor);
      if (c[3] > 0) chain.push(c);
      if (c[3] >= 1) break;
      cur = cur.parentElement;
    }
    let bg: [number, number, number] = [11, 17, 26];
    for (let i = chain.length - 1; i >= 0; i -= 1) bg = composite(chain[i]!, bg);
    const fg = composite(parseRgb(getComputedStyle(el).color), bg);
    const lum = (rgb: [number, number, number]): number => {
      const chan = (v: number): number => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * chan(rgb[0]) + 0.7152 * chan(rgb[1]) + 0.0722 * chan(rgb[2]);
    };
    const l1 = lum(fg);
    const l2 = lum(bg);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }, selector);
}

/**
 * Computes WCAG 2.1 UI border contrast ratio for a selector against its composited background.
 */
export async function computeBorderContrastRatio(page: Page, selector: string): Promise<number> {
  return page.evaluate((sel) => {
    const el = document.querySelector<HTMLElement>(sel);
    if (!el) return 0;
    const parseRgb = (raw: string): [number, number, number, number] => {
      const m = raw.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
      if (!m) return [0, 0, 0, 0];
      return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
    };
    const composite = (
      fg: [number, number, number, number],
      bg: [number, number, number]
    ): [number, number, number] => [
      fg[0] * fg[3] + bg[0] * (1 - fg[3]),
      fg[1] * fg[3] + bg[1] * (1 - fg[3]),
      fg[2] * fg[3] + bg[2] * (1 - fg[3])
    ];
    const chain: [number, number, number, number][] = [];
    let cur: HTMLElement | null = el;
    while (cur) {
      const c = parseRgb(getComputedStyle(cur).backgroundColor);
      if (c[3] > 0) chain.push(c);
      if (c[3] >= 1) break;
      cur = cur.parentElement;
    }
    let bg: [number, number, number] = [11, 17, 26];
    for (let i = chain.length - 1; i >= 0; i -= 1) bg = composite(chain[i]!, bg);
    const borderFg = composite(parseRgb(getComputedStyle(el).borderTopColor), bg);
    const lum = (rgb: [number, number, number]): number => {
      const chan = (v: number): number => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * chan(rgb[0]) + 0.7152 * chan(rgb[1]) + 0.0722 * chan(rgb[2]);
    };
    const l1 = lum(borderFg);
    const l2 = lum(bg);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }, selector);
}

/**
 * Installs typed single-origin `/api/*` mocks aligned with real Cloudflare Worker DTOs.
 */
export async function installTypedWorkerApiMocks(
  page: Page,
  options?: {
    readonly crewToken?: string;
    readonly groupId?: string;
    readonly roomStatus?: MockRoomStatusResponseDto;
    readonly seedAircraftByTail?: Readonly<Record<string, Record<string, unknown>>>;
    readonly enableLiveBoardMock?: boolean;
    readonly onAircraftUpdate?: (body: MockAircraftUpdateRequestDto) => void;
    readonly onAircraftLeave?: (
      body: MockAircraftLeaveRequestDto,
      result: MockAircraftLeaveResponseDto
    ) => void;
    readonly flightResponse?: {
      readonly status?: number;
      readonly body: Record<string, unknown>;
    };
  }
): Promise<void> {
  const crewToken = options?.crewToken ?? "wng_q24_mock_token.sig";
  const groupId = options?.groupId ?? "GRP_Q24";
  const defaultRoomStatus: MockRoomStatusResponseDto = options?.roomStatus ?? {
    statuses: {},
    stationLobbies: []
  };

  await page.route("**/api/faa-shard/**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: "{}"
    });
  });

  await page.route("**/api/crew/unlock", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        crewToken,
        inviteToken: "wng_q24_mock_invite.sig",
        groupId,
        version: 1,
        isGrace: false,
        graceExpiresAt: null
      })
    });
  });

  await page.route("**/api/room/ws-ticket", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        ticket: `${groupId}.0123456789abcdef0123456789abcdef`
      })
    });
  });

  await page.route("**/api/crew/checkin", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, throttled: false })
    });
  });

  await page.route("**/api/room/status**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(defaultRoomStatus)
    });
  });

  if (options?.flightResponse) {
    const fr = options.flightResponse;
    await page.route("**/api/flight**", async (route) => {
      await route.fulfill({
        status: fr.status ?? 200,
        contentType: "application/json",
        body: JSON.stringify(fr.body)
      });
    });
  }

  const aircraftByTail = new Map<string, Record<string, unknown>>();
  for (const [t, rec] of Object.entries(options?.seedAircraftByTail ?? {})) {
    aircraftByTail.set(t.trim().toUpperCase(), { ...rec, tail: t.trim().toUpperCase() });
  }
  let lastTouchedTail = "";

  if (options?.enableLiveBoardMock) {
    await page.route("**/api/aircraft/board**", async (route) => {
      const now = Date.now();
      const aircraft = Array.from(aircraftByTail.values())
        .filter((rec) => rec.closed !== true)
        .map((rec) => ({
          tail: String(rec.tail ?? ""),
          turnId: String(rec.turnId ?? ""),
          stationIcao: String(rec.stationIcao ?? "KDAL"),
          fleet: String(rec.fleet ?? "737-800"),
          area: rec.area === "HGR" ? "HGR" : "LINE",
          status:
            rec.boardStatus === "OTS" || rec.boardStatus === "HELP"
              ? rec.boardStatus
              : "GREEN",
          statusReason: String(rec.statusReason ?? ""),
          statusUpdatedBy: String(rec.statusUpdatedBy ?? "SMITH J"),
          statusUpdatedAt: Number(rec.statusUpdatedAt ?? now),
          flight: String(rec.flight ?? ""),
          gate: String(rec.gate ?? ""),
          ron: String(rec.ron ?? ""),
          eta: String(rec.eta ?? ""),
          crewNames: Array.isArray(rec.crewNames) ? rec.crewNames : ["SMITH J"],
          crewCount: Number(rec.crewCount ?? 1),
          lastActionAt: Number(rec.lastActionAt ?? now)
        }));
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ stationIcao: "KDAL", serverNow: now, aircraft })
      });
    });
  }

  await page.route("**/api/aircraft/join", async (route) => {
    const body = (route.request().postDataJSON?.() ?? {}) as {
      tail?: string;
      aircraft?: Record<string, unknown>;
    };
    const tail = String(body.tail ?? body.aircraft?.tail ?? "").trim().toUpperCase();
    lastTouchedTail = tail;
    const cur = aircraftByTail.get(tail) ?? null;
    const next =
      !cur || cur.closed === true
        ? {
            ...(body.aircraft ?? {}),
            tail,
            closed: false,
            otherPeerConnected: false,
            lastActionAt: Date.now()
          }
        : cur;
    aircraftByTail.set(tail, next);
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ aircraft: next, crewCount: Number(next.crewCount ?? 2) })
    });
  });

  await page.route("**/api/aircraft/update", async (route) => {
    const body = (route.request().postDataJSON?.() ??
      {}) as MockAircraftUpdateRequestDto;
    options?.onAircraftUpdate?.(body);
    const tail = String(body.tail ?? body.patch?.tail ?? lastTouchedTail)
      .trim()
      .toUpperCase();
    lastTouchedTail = tail;
    const cur = aircraftByTail.get(tail) ?? {};
    const patch = (body.patch ?? {}) as Record<string, unknown>;
    const mergedCowls: Record<string, unknown> = {
      ...((cur.cowlDoorStates as Record<string, unknown> | undefined) ?? {}),
      ...((patch.cowlDoorStates as Record<string, unknown> | undefined) ?? {})
    };
    const deletedCowls =
      ((patch.deletedIds as { cowls?: Record<string, unknown> } | undefined)
        ?.cowls) ?? {};
    for (const delKey of Object.keys(deletedCowls)) {
      delete mergedCowls[delKey];
    }
    const next: Record<string, unknown> = {
      ...cur,
      ...patch,
      cowlDoorStates: mergedCowls,
      turnId: cur.turnId ?? patch.turnId,
      tail,
      closed: false,
      lastActionAt: Date.now()
    };
    aircraftByTail.set(tail, next);
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, aircraft: next, crewCount: Number(next.crewCount ?? 2) })
    });
  });

  await page.route("**/api/aircraft/sync**", async (route) => {
    const reqUrl = new URL(route.request().url());
    const tail = (reqUrl.searchParams.get("tail") ?? lastTouchedTail)
      .trim()
      .toUpperCase();
    const cur = aircraftByTail.get(tail) ?? null;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        aircraft: cur,
        closed: Boolean(cur?.closed),
        crewCount: Number(cur?.crewCount ?? 2)
      })
    });
  });

  await page.route("**/api/aircraft/leave", async (route) => {
    const body = (route.request().postDataJSON?.() ??
      {}) as MockAircraftLeaveRequestDto;
    const tail = String(body.tail ?? "").trim().toUpperCase();
    const cur = aircraftByTail.get(tail);
    let result: MockAircraftLeaveResponseDto;
    if (!cur || cur.closed === true || (cur.turnId && body.turnId !== cur.turnId)) {
      result = { ok: true, action: "noop_stale" };
    } else {
      const hasOtherPeers = Boolean(cur.otherPeerConnected);
      const hasLoto = Array.isArray(cur.loto) && cur.loto.length > 0;
      const hasCowls =
        Boolean(cur.cowlDoorStates) &&
        Object.keys(cur.cowlDoorStates as Record<string, unknown>).length > 0;
      const hasTimers = Array.isArray(cur.timers) && cur.timers.length > 0;
      const hasNotes = Array.isArray(cur.notes) && cur.notes.length > 0;
      const status = String(cur.boardStatus ?? "GREEN").toUpperCase();
      if (
        !hasOtherPeers &&
        !hasLoto &&
        !hasCowls &&
        !hasTimers &&
        !hasNotes &&
        status === "GREEN"
      ) {
        aircraftByTail.set(tail, {
          ...cur,
          closed: true,
          prunedEmpty: true,
          closedAt: Date.now()
        });
        result = { ok: true, action: "pruned_empty_turn" };
      } else {
        result = { ok: true, action: "detached" };
      }
    }
    options?.onAircraftLeave?.(body, result);
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(result)
    });
  });

  await page.route("**/api/aircraft/close", async (route) => {
    const body = (route.request().postDataJSON?.() ?? {}) as {
      tail?: string;
      turnId?: string;
    };
    const tail = String(body.tail ?? lastTouchedTail).trim().toUpperCase();
    const cur = aircraftByTail.get(tail) ?? {};
    const next = {
      ...cur,
      tail,
      turnId: body.turnId ?? cur.turnId,
      timers: [],
      closed: true
    };
    aircraftByTail.set(tail, next);
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, aircraft: next })
    });
  });
}
