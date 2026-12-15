import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openQrScannerModal } from "@features/qr-sync/qr-modals";
import {
  openExternalZipUrlConfirmModal,
  parseSafeLibraryZipUrl
} from "@features/qr-sync/qr-zip-url";
import { closeAllModals } from "@shared/ui/toast-modal";

describe("Q10.3 — IT-Safe HTTPS .zip Library URL QR Handoff & Camera/Torch Teardown", () => {
  beforeEach(() => {
    closeAllModals();
  });

  afterEach(() => {
    closeAllModals();
    vi.restoreAllMocks();
  });

  it("accepts valid strict https:// Master Pack URLs (both direct .zip files and SharePoint / OneDrive / Google Drive / Box / presigned cloud links)", () => {
    const basic = parseSafeLibraryZipUrl(
      "https://Files.Example.com/packs/737ng-station-pack-v2.zip"
    );
    expect(basic).toEqual({
      kind: "valid_zip_url",
      href: "https://files.example.com/packs/737ng-station-pack-v2.zip",
      hostname: "files.example.com",
      fileName: "737ng-station-pack-v2.zip"
    });

    const withQueryAndUpper = parseSafeLibraryZipUrl(
      "  https://docs.example.org/mx/A320%20Line%20Pack.ZIP?dl=1&rev=4  "
    );
    expect(withQueryAndUpper).toEqual({
      kind: "valid_zip_url",
      href: "https://docs.example.org/mx/A320%20Line%20Pack.ZIP?dl=1&rev=4",
      hostname: "docs.example.org",
      fileName: "A320 Line Pack.ZIP"
    });

    const sharePoint = parseSafeLibraryZipUrl(
      "https://contoso.sharepoint.com/:u:/s/LineMx/EaBcDeFgHiJkLmN?e=4xYz12"
    );
    expect(sharePoint).toEqual({
      kind: "valid_zip_url",
      href: "https://contoso.sharepoint.com/:u:/s/LineMx/EaBcDeFgHiJkLmN?e=4xYz12",
      hostname: "contoso.sharepoint.com",
      fileName: "EaBcDeFgHiJkLmN"
    });

    const googleDrive = parseSafeLibraryZipUrl(
      "https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQr/view?usp=sharing"
    );
    expect(googleDrive).toEqual({
      kind: "valid_zip_url",
      href: "https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQr/view?usp=sharing",
      hostname: "drive.google.com",
      fileName: "view"
    });

    const oneDriveAndBox = [
      "https://1drv.ms/u/s!AqBcDeFgHiJkLmNo",
      "https://app.box.com/s/abcdef1234567890",
      "https://packs.s3.us-east-1.amazonaws.com/download?file=pack.zip&X-Amz-Signature=123",
      "https://portal.example.com/"
    ];
    for (const cloudUrl of oneDriveAndBox) {
      const res = parseSafeLibraryZipUrl(cloudUrl);
      expect(res.kind, `Expected "${cloudUrl}" to be accepted`).toBe("valid_zip_url");
    }
    const rootPage = parseSafeLibraryZipUrl("https://portal.example.com/");
    if (rootPage.kind === "valid_zip_url") {
      expect(rootPage.fileName).toBe("MASTER PACK DOWNLOAD PAGE");
    }

    // Edge-case guardrail #3: malformed percent-encoding falls back cleanly without throwing URIError
    const malformedPct = parseSafeLibraryZipUrl(
      "https://files.example.com/packs/station%E0%A4%Apack.zip"
    );
    expect(malformedPct.kind).toBe("valid_zip_url");
    if (malformedPct.kind === "valid_zip_url") {
      expect(malformedPct.hostname).toBe("files.example.com");
      expect(malformedPct.fileName).toBe("station%E0%A4%Apack.zip");
    }
  });

  it("strictly rejects non-https schemes (http, javascript, data, file, blob), embedded credentials, local-network/CGNAT/IPv6 hosts, and non-443 ports", () => {
    const jsLowerScheme = `${"java"}${"script:"}alert(1)//.zip`;
    const jsUpperScheme = `${"JAVA"}${"SCRIPT:"}fetch('https://evil.example/a.zip')`;
    const rejectedInputs = [
      "http://files.example.com/737ng-pack.zip",
      "HTTP://FILES.EXAMPLE.COM/PACK.ZIP",
      jsLowerScheme,
      jsUpperScheme,
      "data:application/zip;base64,UEsDBAoAAAAAA==",
      "file:///Users/mx/Desktop/library.zip",
      "blob:https://downlockhud.app/1234-5678.zip",
      "ftp://files.example.com/pack.zip",
      "https://downlockhud.app:secret@evil.example.com/pack.zip",
      "https://localhost/pack.zip",
      "https://192.168.1.25/pack.zip",
      "https://10.0.0.5/pack.zip",
      "https://100.64.0.10/pack.zip",
      "https://100.127.255.1/pack.zip",
      "https://[::1]/pack.zip",
      "https://[::]/pack.zip",
      "https://[::ffff:192.168.1.1]/pack.zip",
      "https://[fe80::1]/pack.zip",
      "https://[fd00::1234]/pack.zip",
      "https://intranet/pack.zip",
      "https://mx.local/pack.zip",
      "https://files.example.com:8443/pack.zip",
      "https://files.example.com:8080/pack.zip",
      "https://files.example.com/.zip",
      "https://"
    ];

    for (const bad of rejectedInputs) {
      const res = parseSafeLibraryZipUrl(bad);
      expect(res.kind, `Expected "${bad}" to be rejected`).toBe("rejected_url");
    }

    // DownLock offline QR codes and plain non-URL text return not_url so existing QR decoders run undisturbed
    expect(parseSafeLibraryZipUrl("DLTASK1:Z:abc").kind).toBe("not_url");
    expect(parseSafeLibraryZipUrl("DLCREW1:Z:abc").kind).toBe("not_url");
    expect(parseSafeLibraryZipUrl("PLAIN TEXT NOT A URL").kind).toBe("not_url");

    // Bidi override & zero-width characters are stripped from displayed filenames
    const bidiUrl = parseSafeLibraryZipUrl(
      "https://files.example.com/packs/safe%E2%80%AE%E2%80%8Bpack.zip"
    );
    expect(bidiUrl.kind).toBe("valid_zip_url");
    if (bidiUrl.kind === "valid_zip_url") {
      expect(bidiUrl.fileName).toBe("safepack.zip");
    }
  });

  it("renders hostname, filename, and browser download instructions, opening noopener,noreferrer ONLY on explicit OPEN LINK tap with zero fetch()", () => {
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const parsed = parseSafeLibraryZipUrl(
      "https://files.example.com/station/737ng-station-pack-v2.zip?token=public"
    );
    expect(parsed.kind).toBe("valid_zip_url");
    if (parsed.kind !== "valid_zip_url") return;

    openExternalZipUrlConfirmModal(parsed);

    expect(
      document.getElementById("qr-zip-confirm-host")?.textContent
    ).toBe("files.example.com");
    expect(
      document.getElementById("qr-zip-confirm-filename")?.textContent
    ).toBe("737ng-station-pack-v2.zip");
    expect(
      document.getElementById("qr-zip-confirm-instructions")?.textContent
    ).toBe("DOWNLOAD IN YOUR BROWSER, THEN TAP IMPORT LIBRARY");

    // Zero automatic navigation and zero fetch()
    expect(openSpy).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();

    // CANCEL closes without calling window.open
    (document.getElementById("btn-qr-zip-cancel") as HTMLButtonElement).click();
    expect(openSpy).not.toHaveBeenCalled();
    expect(document.querySelector(".modal-box")).toBeNull();

    // Re-open and tap OPEN LINK -> calls window.open with _blank and noopener,noreferrer
    openExternalZipUrlConfirmModal(parsed);
    (document.getElementById("btn-qr-zip-open") as HTMLButtonElement).click();
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(openSpy).toHaveBeenCalledWith(
      "https://files.example.com/station/737ng-station-pack-v2.zip?token=public",
      "_blank",
      "noopener,noreferrer"
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("stops camera MediaStreamTracks and resets rear LED torch immediately upon detecting an https://.../*.zip QR, while never intercepting expectedKind === 'crew_unlock'", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const stopSpy = vi.fn();
    const applyConstraintsSpy = vi.fn().mockResolvedValue(undefined);
    const fakeTrack = {
      readyState: "live",
      stop: stopSpy,
      getCapabilities: () => ({ torch: true }),
      applyConstraints: applyConstraintsSpy
    } as unknown as MediaStreamTrack;
    const fakeStream = {
      getTracks: () => [fakeTrack],
      getVideoTracks: () => [fakeTrack]
    } as unknown as MediaStream;

    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockResolvedValue(fakeStream)
      }
    });

    let nextDetectedValue = "";
    const winWithDetector = window as Window & {
      BarcodeDetector?: unknown;
    };
    winWithDetector.BarcodeDetector = class {
      static async getSupportedFormats(): Promise<string[]> {
        return ["qr_code"];
      }
      async detect(): Promise<{ rawValue: string }[]> {
        return nextDetectedValue ? [{ rawValue: nextDetectedValue }] : [];
      }
    };

    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);

    // 1. LIBRARY scanner (default expectedKind) -> turns torch on, scans .zip URL, stops tracks & resets torch immediately
    openQrScannerModal();
    await vi.waitFor(() => {
      const btn = document.querySelector(".qr-torch-btn");
      expect(btn?.classList.contains("hidden")).toBe(false);
    });

    const videoEl = document.querySelector(".qr-scan-video") as HTMLVideoElement;
    Object.defineProperty(videoEl, "readyState", { value: 4, configurable: true });
    Object.defineProperty(videoEl, "videoWidth", { value: 640, configurable: true });
    Object.defineProperty(videoEl, "videoHeight", { value: 480, configurable: true });

    // Turn flashlight torch on before frame detection
    const torchBtn = document.querySelector(".qr-torch-btn") as HTMLButtonElement;
    torchBtn.click();
    await vi.waitFor(() => {
      expect(torchBtn.classList.contains("is-on")).toBe(true);
    });

    // Now simulate detecting an https://.../*.zip QR frame
    nextDetectedValue = "https://files.example.com/packs/ramp-pack.zip";

    await vi.waitFor(
      () => {
        expect(document.getElementById("qr-zip-confirm-host")?.textContent).toBe(
          "files.example.com"
        );
      },
      { timeout: 1_500 }
    );

    expect(stopSpy).toHaveBeenCalledTimes(1);
    expect(applyConstraintsSpy).toHaveBeenCalledWith({
      advanced: [{ torch: true }]
    });
    expect(applyConstraintsSpy).toHaveBeenCalledWith({
      advanced: [{ torch: false }]
    });
    expect(
      document.getElementById("qr-zip-confirm-filename")?.textContent
    ).toBe("ramp-pack.zip");
    closeAllModals();

    // 2. Crew unlock scanner (expectedKind: "crew_unlock") -> NEVER opens external .zip modal
    stopSpy.mockClear();
    nextDetectedValue = "https://files.example.com/packs/ramp-pack.zip";
    openQrScannerModal({ expectedKind: "crew_unlock" });

    await vi.waitFor(() => {
      const video2 = document.querySelector(".qr-scan-video") as HTMLVideoElement | null;
      expect(video2).not.toBeNull();
      Object.defineProperty(video2!, "readyState", { value: 4, configurable: true });
      Object.defineProperty(video2!, "videoWidth", { value: 640, configurable: true });
      Object.defineProperty(video2!, "videoHeight", { value: 480, configurable: true });
    });

    await new Promise((r) => setTimeout(r, 250));
    expect(document.getElementById("qr-zip-confirm-host")).toBeNull();
    closeAllModals();
    delete winWithDetector.BarcodeDetector;
  });
});
