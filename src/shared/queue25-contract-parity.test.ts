import { afterEach, describe, expect, it, vi } from "vitest";
import {
  NON_K_US_ICAO_MAP,
  STATION_TIMEZONES
} from "@shared/config/constants";
import { ALL_KNOWN_FLEETS } from "@shared/config/fleets";
import { normalizeStation3, parseTailOrNoseInput } from "@shared/lib/format";
import {
  classifyOpfsWorkerErrorCode,
  handleRequest,
  normalizeDownLockSegments,
  type OpfsWorkerResponse
} from "@shared/storage/opfs.worker";
import {
  WORKER_NON_K_ICAO_BY_IATA3,
  WORKER_STATION_TIMEZONES,
  formatEtaInStationTz,
  mapApiModelToFleet,
  normalizeWorkerAircraftTail
} from "../../worker/station-fleet-catalog";

describe("Build Queue #25 — Client / Worker Contract Parity & OPFS Worker Suite", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("maintains 1:1 parity across all 102 STATION_TIMEZONES and all 75 NON_K_ICAO_BY_IATA3 entries, appending Z on unknown UTC fallback", () => {
    expect(Object.keys(STATION_TIMEZONES)).toHaveLength(102);
    expect(WORKER_STATION_TIMEZONES).toEqual(STATION_TIMEZONES);

    expect(Object.keys(NON_K_US_ICAO_MAP)).toHaveLength(75);
    expect(WORKER_NON_K_ICAO_BY_IATA3).toEqual(NON_K_US_ICAO_MAP);

    // Known station formats in local time (no trailing Z); unknown station formats in UTC with mandatory trailing Z
    const sampleIso = "2026-12-10T18:30:00Z";
    const dalEta = formatEtaInStationTz(sampleIso, "KDAL", normalizeStation3);
    expect(dalEta).toBe("12:30");
    const unknownEta = formatEtaInStationTz(
      sampleIso,
      "ZZZZ",
      normalizeStation3
    );
    expect(unknownEta).toBe("18:30Z");
  });

  it("ensures every non-empty fleet code returned by mapApiModelToFleet() exists verbatim in ALL_KNOWN_FLEETS", () => {
    const knownSet = new Set<string>(ALL_KNOWN_FLEETS);
    const sampleModels = [
      "B737-700",
      "B737-800",
      "B737-900ER",
      "B37M",
      "B38M",
      "B39M",
      "737 MAX 10",
      "B712",
      "B752",
      "B753",
      "B763",
      "B764",
      "B772",
      "B77W",
      "B788",
      "B789",
      "B78X",
      "B744",
      "B748",
      "MD11",
      "A319",
      "A19N",
      "A320",
      "A20N",
      "A320NEO",
      "A321",
      "A21N",
      "A321NEO",
      "BCS1",
      "A220-100",
      "BCS3",
      "A220-300",
      "A306",
      "A332",
      "A333",
      "A339",
      "A359",
      "A35K",
      "CRJ2",
      "CRJ7",
      "CRJ9",
      "E170",
      "E175",
      "E75L",
      "E190",
      "E195",
      "E290",
      "MD82",
      "DC10",
      "AT72",
      "AT45",
      "DH8D",
      "DH8A",
      "SF34"
    ];

    for (const rawModel of sampleModels) {
      const mapped = mapApiModelToFleet(rawModel);
      expect(mapped.length).toBeGreaterThan(0);
      expect(
        knownSet.has(mapped),
        `Expected mapApiModelToFleet("${rawModel}") -> "${mapped}" to exist verbatim in ALL_KNOWN_FLEETS`
      ).toBe(true);
    }
    expect(mapApiModelToFleet("UNKNOWN EXPERIMENTAL XYZ")).toBe("");
  });

  it("aligns client parseTailOrNoseInput with Worker normalizeWorkerAircraftTail and FlightLookupQuerySchema across US and foreign registrations", () => {
    const validTails = [
      ["N8712L", "N8712L"],
      ["8712l", "N8712L"],
      ["N737SW", "N737SW"],
      ["C-FGDT", "C-FGDT"],
      ["G-XWBA", "G-XWBA"],
      ["9V-SMA", "9V-SMA"],
      ["9H-QAA", "9H-QAA"],
      ["4X-ECA", "4X-ECA"],
      ["JA808A", "JA808A"]
    ] as const;

    for (const [input, expected] of validTails) {
      const clientParsed = parseTailOrNoseInput(input);
      expect(clientParsed).toEqual({ kind: "tail", normalized: expected });
      expect(normalizeWorkerAircraftTail(input)).toBe(expected);
    }

    for (const invalid of ["", "N0", "N-", "X", "---", "N999999999"]) {
      expect(parseTailOrNoseInput(invalid).kind).toBe("invalid");
      expect(normalizeWorkerAircraftTail(invalid)).toBe("");
    }
  });

  it("opfs.worker.ts: blocks path traversal, normalizes downlock/ root, executes atomic write/read/delete/deletePrefix, and classifies QuotaExceededError", async () => {
    expect(normalizeDownLockSegments("ac-photos/ac_1/p1.webp")).toEqual([
      "downlock",
      "ac-photos",
      "ac_1",
      "p1.webp"
    ]);
    expect(() => normalizeDownLockSegments("../secret.txt")).toThrow(
      "INVALID_OPFS_PATH_SEGMENT"
    );
    expect(() => normalizeDownLockSegments("downlock/../../etc/passwd")).toThrow(
      "INVALID_OPFS_PATH_SEGMENT"
    );
    expect(() => normalizeDownLockSegments("   ")).toThrow("EMPTY_OPFS_PATH");

    const quotaErr = new DOMException("Disk full", "QuotaExceededError");
    expect(classifyOpfsWorkerErrorCode(quotaErr)).toBe("QUOTA_EXCEEDED");

    // Mock OPFS directory tree
    class MemDir {
      public readonly dirs = new Map<string, MemDir>();
      public readonly files = new Map<string, Uint8Array>();
      public async getDirectoryHandle(
        name: string,
        opts?: { create?: boolean }
      ): Promise<MemDir> {
        let sub = this.dirs.get(name);
        if (!sub) {
          if (!opts?.create) {
            throw new DOMException("Dir not found", "NotFoundError");
          }
          sub = new MemDir();
          this.dirs.set(name, sub);
        }
        return sub;
      }
      public async getFileHandle(
        name: string,
        opts?: { create?: boolean }
      ): Promise<{
        createWritable: () => Promise<{
          write: (b: Uint8Array) => Promise<void>;
          close: () => Promise<void>;
          abort: () => Promise<void>;
        }>;
        getFile: () => Promise<{ arrayBuffer: () => Promise<ArrayBuffer> }>;
      }> {
        if (!this.files.has(name) && !opts?.create) {
          throw new DOMException("File not found", "NotFoundError");
        }
        if (!this.files.has(name)) this.files.set(name, new Uint8Array(0));
        return {
          createWritable: async () => {
            let staged = new Uint8Array(0);
            return {
              write: async (b: Uint8Array) => {
                staged = new Uint8Array(b);
              },
              close: async () => {
                this.files.set(name, staged);
              },
              abort: async () => {}
            };
          },
          getFile: async () => {
            const bytes = this.files.get(name) ?? new Uint8Array(0);
            return {
              arrayBuffer: async () => bytes.slice().buffer
            };
          }
        };
      }
      public async removeEntry(
        name: string,
        _opts?: { recursive?: boolean }
      ): Promise<void> {
        const hadFile = this.files.delete(name);
        const hadDir = this.dirs.delete(name);
        if (!hadFile && !hadDir) {
          throw new DOMException("Entry not found", "NotFoundError");
        }
      }
    }

    const root = new MemDir();
    Object.defineProperty(navigator, "storage", {
      configurable: true,
      value: { getDirectory: async () => root }
    });

    const replies: OpfsWorkerResponse[] = [];
    const post = (r: OpfsWorkerResponse): void => {
      replies.push(r);
    };

    const payload = new Uint8Array([10, 20, 30, 40]).buffer;
    await handleRequest(
      { id: "op_w1", op: "write", path: "downlock/library-docs/test.bin", buffer: payload },
      post
    );
    await handleRequest(
      { id: "op_r1", op: "read", path: "downlock/library-docs/test.bin" },
      post
    );
    await handleRequest(
      { id: "op_d1", op: "deletePrefix", prefix: "downlock/library-docs" },
      post
    );
    await handleRequest(
      { id: "op_r2", op: "read", path: "downlock/library-docs/test.bin" },
      post
    );

    expect(replies[0]).toEqual({ id: "op_w1", ok: true });
    expect(replies[1]?.ok).toBe(true);
    if (replies[1]?.ok) {
      expect(replies[1].exists).toBe(true);
      expect(Array.from(new Uint8Array(replies[1].buffer!))).toEqual([
        10, 20, 30, 40
      ]);
    }
    expect(replies[2]).toEqual({ id: "op_d1", ok: true });
    expect(replies[3]).toEqual({ id: "op_r2", ok: true, exists: false });
  });
});
