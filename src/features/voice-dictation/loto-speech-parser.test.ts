import { beforeEach, describe, expect, it } from "vitest";
import { buildLotoItemRecord } from "@entities/aircraft/store-helpers";
import { resolveStructuredCbFields } from "@entities/loto-config/oem-formats";
import { initLotoConfigStore } from "@entities/loto-config/store";
import {
  extractSmartLotoFromSpeech,
  normalizeMxTranscript
} from "@features/voice-dictation/dictionary";
import { renderTaskCardCbSection } from "@pages/aircraft/loto-cb-table";
import { IDB_STORES } from "@shared/config/constants";
import { idbClear } from "@shared/storage/idb";

describe("Q12.3 Dash-Less OEM VOICE -> LOTO & Restored v1 Aviation Guards", () => {
  beforeEach(async () => {
    for (const storeName of Object.values(IDB_STORES)) {
      await idbClear(storeName);
    }
    await initLotoConfigStore();
  });

  it("parses Boeing dash-less multi-bay panels (P6 1–5, P18 1–3, P91/P92 1–2) without breaking standalone P11, P61, P110", () => {
    const p6 = extractSmartLotoFromSpeech("P6 2 B5 left fuel boost pump", {
      fleet: "737-800"
    });
    expect(p6.type).toBe("cb");
    expect(p6.panel).toBe("P6-2");
    expect(p6.gridLoc).toBe("B5");
    expect(p6.location).toBe("P6-2 B5");
    expect(p6.description).toBe("LEFT FUEL BOOST PUMP");

    const p18 = extractSmartLotoFromSpeech("P18 2 bravo 5 weather radar", {
      fleet: "737-MAX 8"
    });
    expect(p18.panel).toBe("P18-2");
    expect(p18.gridLoc).toBe("B5");
    expect(p18.description).toBe("WEATHER RADAR");

    const p91 = extractSmartLotoFromSpeech("P91 1 see to window heat", {
      fleet: "737-800"
    });
    expect(p91.panel).toBe("P91-1");
    expect(p91.gridLoc).toBe("C2");
    expect(p91.description).toBe("WINDOW HEAT");

    const p92 = extractSmartLotoFromSpeech("P92 2 be for galley power", {
      fleet: "737-800"
    });
    expect(p92.panel).toBe("P92-2");
    expect(p92.gridLoc).toBe("B4");
    expect(p92.description).toBe("GALLEY POWER");

    // Standalone Boeing panels P11, P61, P110 must NEVER auto-hyphenate
    const p11 = extractSmartLotoFromSpeech("P11 charlie 4 Dome lights", {
      fleet: "757-200"
    });
    expect(p11.panel).toBe("P11");
    expect(p11.gridLoc).toBe("C4");

    const p61 = extractSmartLotoFromSpeech("P61 5 bravo standby bus", {
      fleet: "767-300"
    });
    expect(p61.panel).toBe("P61");
    expect(p61.gridLoc).toBe("5B");
    expect(p61.description).toBe("STANDBY BUS");

    const p110 = extractSmartLotoFromSpeech("P110 alpha 2 cargo door", {
      fleet: "777-200"
    });
    expect(p110.panel).toBe("P110");
    expect(p110.gridLoc).toBe("A2");

    // Verify clean handoff into Boeing OEM C/B table
    const item = buildLotoItemRecord(
      {
        type: p18.type,
        location: p18.location,
        description: p18.description
      },
      "SMITH J.",
      1_700_000_000_000
    )!;
    const dom = renderTaskCardCbSection({ id: "ac1", fleet: "737-800" }, [item]);
    expect(dom.querySelector(".cb-panel-title")?.textContent).toBe("P18-2");
    const cells = Array.from(dom.querySelectorAll(".cb-cell")).map((c) =>
      c.textContent?.trim()
    );
    expect(cells).toEqual(["B", "5", "WEATHER RADAR"]);
  });

  it("parses Airbus VU panels ('49 V U D 7', '121 view alpha oh 3'), CRJ 3-part CBP panels ('CBP 2 5 echo 5'), and Embraer/Dash 8 named bus panels", () => {
    // Airbus
    const ab1 = extractSmartLotoFromSpeech("49 V U D 7 yellow elec pump", {
      fleet: "A320"
    });
    expect(ab1.panel).toBe("49VU");
    expect(ab1.gridLoc).toBe("D07");
    expect(ab1.location).toBe("49VU D07");
    expect(ab1.description).toBe("YELLOW ELEC PUMP");

    const ab2 = extractSmartLotoFromSpeech("121 view alpha oh 3 flap sys 1", {
      fleet: "A321"
    });
    expect(ab2.panel).toBe("121VU");
    expect(ab2.gridLoc).toBe("A03");
    expect(ab2.location).toBe("121VU A03");
    expect(ab2.description).toBe("FLAP SYS 1");

    const abCoords = resolveStructuredCbFields({ location: ab2.location });
    expect(abCoords).toEqual({
      panel: "121VU",
      gridRow: "A",
      gridCol: "03",
      gridLoc: "A03",
      canonicalLocation: "121VU • A03"
    });

    // CRJ 3-part sub-grid handoff to Q9.5 CRJ OEM C/B table
    const crj = extractSmartLotoFromSpeech("CBP 2 5 echo 5 left fuel boost pump", {
      fleet: "CRJ-700"
    });
    expect(crj.panel).toBe("CBP-2");
    expect(crj.gridLoc).toBe("5E5");
    expect(crj.location).toBe("CBP-2 5E5");
    expect(crj.description).toBe("LEFT FUEL BOOST PUMP");

    const crjRecord = buildLotoItemRecord(
      { type: crj.type, location: crj.location, description: crj.description },
      "SMITH J.",
      1_700_000_000_000
    )!;
    const crjDom = renderTaskCardCbSection(
      { id: "ac_crj", fleet: "CRJ-700" },
      [crjRecord]
    );
    expect(crjDom.querySelector(".cb-panel-title")?.textContent).toBe("CBP-2");
    expect(
      Array.from(crjDom.querySelectorAll(".cb-cell")).map((c) =>
        c.textContent?.trim()
      )
    ).toEqual(["5E5", "LEFT FUEL BOOST PUMP"]);

    // Embraer / Dash 8 / Named Bus panels
    const leftDc = extractSmartLotoFromSpeech("left DC bravo 4 beacon light", {
      fleet: "DASH 8-Q400"
    });
    expect(leftDc.panel).toBe("LEFT DC");
    expect(leftDc.gridLoc).toBe("B4");

    const rightDc = extractSmartLotoFromSpeech("right DC pitot heat", {
      fleet: "E175"
    });
    expect(rightDc.panel).toBe("RIGHT DC");
    expect(rightDc.location).toBe("RIGHT DC");
    expect(rightDc.description).toBe("PITOT HEAT");

    const ac115 = extractSmartLotoFromSpeech("115 volt AC galley heater", {
      fleet: "E175"
    });
    expect(ac115.panel).toBe("115V AC");
    expect(ac115.description).toBe("GALLEY HEATER");

    const avionics = extractSmartLotoFromSpeech("avionics Charlie 2 transponder", {
      fleet: "DASH 8"
    });
    expect(avionics.panel).toBe("AVIONICS");
    expect(avionics.gridLoc).toBe("C2");

    const embSpda = extractSmartLotoFromSpeech("SPDA 1 ECB 12 windshield heat", {
      fleet: "E175"
    });
    expect(embSpda.panel).toBe("SPDA1");
    expect(embSpda.gridLoc).toBe("ECB-12");
  });

  it("scopes post-panel grid homophones strictly to Stage 2 so descriptions, NOTEPAD, and SHIFT CHAT are never mangled", () => {
    const loto = extractSmartLotoFromSpeech(
      "P6 2 be for transfer valve to center tank for fuel",
      { fleet: "737-800" }
    );
    expect(loto.panel).toBe("P6-2");
    expect(loto.gridLoc).toBe("B4");
    expect(loto.description).toBe("TRANSFER VALVE TO CENTER TANK FOR FUEL");

    const notepad = normalizeMxTranscript(
      "Walk to bravo gate for hotel van oh see bee",
      "notepad"
    );
    expect(notepad).toBe("WALK TO BRAVO GATE FOR HOTEL VAN OH SEE BEE");

    const chat = normalizeMxTranscript(
      "Need parts for delta tail to clear Mel",
      "chat"
    );
    expect(chat).toBe("NEED PARTS FOR DELTA TAIL TO CLEAR MEL");
  });

  it("removes hardcoded 'FLT DECK' default trap while inferring spoken zones accurately", () => {
    const unlocatedPin = extractSmartLotoFromSpeech("gear downlock pin installed");
    expect(unlocatedPin.type).toBe("pin");
    expect(unlocatedPin.location).toBe("");
    expect(unlocatedPin.description).toBe("GEAR DOWNLOCK PIN");

    const record = buildLotoItemRecord(
      {
        type: unlocatedPin.type,
        location: unlocatedPin.location,
        description: unlocatedPin.description
      },
      "SMITH J.",
      1_700_000_000_000
    )!;
    expect(record.location).toBe("");

    expect(extractSmartLotoFromSpeech("NLG tow pin installed").location).toBe("NLG");
    expect(extractSmartLotoFromSpeech("MLG downlock pin").location).toBe("MLG");
    expect(
      extractSmartLotoFromSpeech("number one engine start valve tagged").location
    ).toBe("#1 ENG");
    expect(
      extractSmartLotoFromSpeech("number two engine bleed valve").location
    ).toBe("#2 ENG");
    expect(extractSmartLotoFromSpeech("APU fuel shutoff switch").location).toBe(
      "APU"
    );
    expect(
      extractSmartLotoFromSpeech("forward E and E cooling fan switch").location
    ).toBe("FWD E/E");
    expect(
      extractSmartLotoFromSpeech("main E and E equipment cooling collar").location
    ).toBe("MAIN E/E");
    expect(
      extractSmartLotoFromSpeech("flight deck flap lever collar").location
    ).toBe("FLT DECK");
  });

  it("restores proven v1 aviation dictionary guards (LOTO, fuller RADOME, T/R, BORESCOPE, #5–#12, context-safe AFT, and WORN protection list)", () => {
    expect(normalizeMxTranscript("verify low toe and lock out tag out")).toBe(
      "VERIFY LOTO AND LOTO"
    );
    expect(
      normalizeMxTranscript(
        "inspect raid dome latches and red dome lightning strips"
      )
    ).toBe("INSPECT RADOME LATCHES AND RADOME LIGHTNING STRIPS");
    expect(
      normalizeMxTranscript("left hand T R sleeve and number two tee ar pin")
    ).toBe("LH T/R SLEEVE AND #2 T/R PIN");
    expect(
      normalizeMxTranscript("board scope and boar scope inspection complete")
    ).toBe("BORESCOPE AND BORESCOPE INSPECTION COMPLETE");
    expect(
      normalizeMxTranscript(
        "check number five spoiler through number twelve tire"
      )
    ).toBe("CHECK #5 SPOILER THROUGH #12 TIRE");

    // Context-safe AFT before physical aircraft nouns vs temporal AFTER preservation
    expect(
      normalizeMxTranscript("inspect after cargo door and half galley drain after flight")
    ).toBe("INSPECT AFT CARGO DOOR AND AFT GALLEY DRAIN AFTER FLIGHT");

    // WORN rescue vs thermal/warning protection list
    expect(
      normalizeMxTranscript("inboard tire tread warm to limits and warn brake pads")
    ).toBe("IB TIRE TREAD WORN TO LIMITS AND WORN BRAKE PADS");
    expect(
      normalizeMxTranscript(
        "let engine warm up check brake temp warm tire warm to touch and fire warn light"
      )
    ).toBe(
      "LET ENGINE WARM UP CHECK BRAKE TEMP WARM TIRE WARM TO TOUCH AND FIRE WARN LIGHT"
    );
  });
});
