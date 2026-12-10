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
 * Installs typed single-origin `/api/*` mocks aligned with real Cloudflare Worker DTOs.
 */
export async function installTypedWorkerApiMocks(
  page: Page,
  options?: {
    readonly crewToken?: string;
    readonly groupId?: string;
    readonly roomStatus?: MockRoomStatusResponseDto;
    readonly onAircraftUpdate?: (body: MockAircraftUpdateRequestDto) => void;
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

  let serverAircraft: Record<string, unknown> | null = null;

  await page.route("**/api/aircraft/join", async (route) => {
    const body = (route.request().postDataJSON?.() ?? {}) as {
      aircraft?: Record<string, unknown>;
    };
    if (
      !serverAircraft ||
      serverAircraft.closed === true ||
      (body.aircraft?.turnId && serverAircraft.turnId !== body.aircraft.turnId)
    ) {
      serverAircraft = { ...(body.aircraft ?? {}), closed: false };
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ aircraft: serverAircraft, crewCount: 2 })
    });
  });

  await page.route("**/api/aircraft/update", async (route) => {
    const body = (route.request().postDataJSON?.() ??
      {}) as MockAircraftUpdateRequestDto;
    options?.onAircraftUpdate?.(body);
    serverAircraft = {
      ...(serverAircraft ?? {}),
      ...(body.patch ?? {}),
      closed: false
    };
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, aircraft: serverAircraft, crewCount: 2 })
    });
  });

  await page.route("**/api/aircraft/sync**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        aircraft: serverAircraft,
        closed: Boolean(serverAircraft?.closed),
        crewCount: 2
      })
    });
  });

  await page.route("**/api/aircraft/close", async (route) => {
    const body = (route.request().postDataJSON?.() ?? {}) as {
      tail?: string;
      turnId?: string;
    };
    serverAircraft = {
      ...(serverAircraft ?? {}),
      tail: body.tail ?? serverAircraft?.tail,
      turnId: body.turnId ?? serverAircraft?.turnId,
      timers: [],
      closed: true
    };
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, aircraft: serverAircraft })
    });
  });
}
