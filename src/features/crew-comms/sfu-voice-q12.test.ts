import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initProfileStore, updateProfile } from "@entities/profile/store";
import { enterPocketLock, exitPocketLock } from "@features/crew-comms/pocket-lock";
import {
  formatVoiceJoinFailure,
  getActiveVoiceAudioContextForTests,
  normalizeClientTurnIceServers
} from "@features/crew-comms/sfu-media";
import {
  getVoiceSnapshot,
  isPeerLocallyMuted,
  joinVoiceChannel,
  leaveVoiceChannel,
  resetSfuVoiceStateForTests,
  resolvePeerMuteKey,
  setPttTransmit,
  syncRemoteVoicePeers,
  toggleHotMicMode,
  togglePeerLocalMute,
  toggleSpeakerMute
} from "@features/crew-comms/sfu-voice";
import { clearDiagnosticEvents, getDiagnosticEvents } from "@shared/lib/diagnostics";
import { emitAppEvent } from "@shared/lib/events";
import { ApiError } from "@shared/lib/http";
import { closeAllModals, openCustomModal } from "@shared/ui/toast-modal";

interface MockTrackRecord {
  readonly id: string;
  enabled: boolean;
  readyState: "live" | "ended";
  stopOrder: number;
  onmute: (() => void) | null;
  onunmute: (() => void) | null;
  onended: (() => void) | null;
  stop: () => void;
}

class MockAudioContext {
  static instances: MockAudioContext[] = [];
  state: "suspended" | "running" | "closed" = "suspended";
  resumeCalls = 0;
  closeCalls = 0;

  constructor() {
    MockAudioContext.instances.push(this);
  }

  async resume(): Promise<void> {
    this.resumeCalls += 1;
    this.state = "running";
  }

  async close(): Promise<void> {
    this.closeCalls += 1;
    this.state = "closed";
  }
}

class MockRTCPeerConnection {
  static latest: MockRTCPeerConnection | null = null;
  ontrack: ((ev: RTCTrackEvent) => void) | null = null;
  oniceconnectionstatechange: (() => void) | null = null;
  iceConnectionState: RTCIceConnectionState = "connected";
  localDescription: RTCSessionDescriptionInit | null = null;
  remoteDescription: RTCSessionDescriptionInit | null = null;
  replacedTracks: MediaStreamTrack[] = [];
  closed = false;

  constructor() {
    MockRTCPeerConnection.latest = this;
  }

  addTransceiver(track: MediaStreamTrack): RTCRtpTransceiver {
    const sender = {
      track,
      replaceTrack: async (next: MediaStreamTrack | null) => {
        if (next) this.replacedTracks.push(next);
      }
    } as unknown as RTCRtpSender;
    return { mid: "0", sender } as unknown as RTCRtpTransceiver;
  }

  async createOffer(): Promise<RTCSessionDescriptionInit> {
    return { type: "offer", sdp: "v=0\r\na=rtpmap:111 opus/48000/2\r\n" };
  }

  async createAnswer(): Promise<RTCSessionDescriptionInit> {
    return { type: "answer", sdp: "v=0\r\na=rtpmap:111 opus/48000/2\r\n" };
  }

  async setLocalDescription(desc: RTCSessionDescriptionInit): Promise<void> {
    this.localDescription = desc;
  }

  async setRemoteDescription(desc: RTCSessionDescriptionInit): Promise<void> {
    this.remoteDescription = desc;
  }

  close(): void {
    this.closed = true;
  }

  emitRemoteTrack(mid: string, track: MediaStreamTrack): void {
    const stream = {
      id: `stream_${mid}`,
      getTracks: () => [track],
      getAudioTracks: () => [track]
    } as unknown as MediaStream;
    this.ontrack?.({
      track,
      streams: [stream],
      transceiver: { mid } as RTCRtpTransceiver
    } as unknown as RTCTrackEvent);
  }
}

function makeMockTrack(id: string, nextOrder: () => number): MockTrackRecord {
  const tr: MockTrackRecord = {
    id,
    enabled: true,
    readyState: "live",
    stopOrder: 0,
    onmute: null,
    onunmute: null,
    onended: null,
    stop() {
      this.readyState = "ended";
      this.stopOrder = nextOrder();
    }
  };
  return tr;
}

describe("Q12.4 CREW COMMS Hot Mic Background-Drop/Rejoin & Abrupt Peer Audio Lifecycle", () => {
  let eventOrder = 0;
  let capturedConstraints: MediaStreamConstraints[] = [];
  let createdMicTracks: MockTrackRecord[] = [];
  let closedSfuBodies: unknown[] = [];
  let nextRemoteMid = 1;

  const nextStepOrder = (): number => {
    eventOrder += 1;
    return eventOrder;
  };

  beforeEach(async () => {
    eventOrder = 0;
    capturedConstraints = [];
    createdMicTracks = [];
    closedSfuBodies = [];
    nextRemoteMid = 1;
    MockAudioContext.instances = [];
    MockRTCPeerConnection.latest = null;
    document.body.innerHTML = "";

    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async function (
      this: HTMLMediaElement
    ) {
      Object.defineProperty(this, "paused", { value: false, configurable: true });
    });
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (
      this: HTMLMediaElement
    ) {
      Object.defineProperty(this, "paused", { value: true, configurable: true });
    });

    (window as Window & { AudioContext?: unknown }).AudioContext = MockAudioContext;
    (globalThis as { RTCPeerConnection?: unknown }).RTCPeerConnection = MockRTCPeerConnection;

    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: vi.fn(async (constraints: MediaStreamConstraints) => {
          const gumOrder = nextStepOrder();
          capturedConstraints.push(constraints);
          const track = makeMockTrack(`mic_${createdMicTracks.length + 1}`, nextStepOrder);
          // Verify any previous mic track was ALREADY stopped before this getUserMedia call!
          for (const prev of createdMicTracks) {
            expect(prev.readyState).toBe("ended");
            expect(prev.stopOrder).toBeGreaterThan(0);
            expect(prev.stopOrder).toBeLessThan(gumOrder);
          }
          createdMicTracks.push(track);
          return {
            getAudioTracks: () => [track as unknown as MediaStreamTrack],
            getTracks: () => [track as unknown as MediaStreamTrack]
          } as unknown as MediaStream;
        })
      }
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/voice/turn")) {
        return new Response(
          JSON.stringify({ iceServers: [{ urls: "stun:stun.cloudflare.com:3478" }] }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.includes("/api/voice/sfu/session")) {
        return new Response(
          JSON.stringify({
            sessionId: "sfu_local_1",
            sessionProof: "a".repeat(64)
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" }
          }
        );
      }
      if (url.includes("/api/voice/sfu/tracks/new")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          tracks?: { location: string }[];
        };
        const tracks = (body.tracks ?? []).map((t) =>
          t.location === "local"
            ? { mid: "0", trackName: "local_mic" }
            : { mid: String(nextRemoteMid++), trackName: "remote_mic" }
        );
        return new Response(
          JSON.stringify({
            sessionId: "sfu_local_1",
            tracks,
            sessionDescription: {
              type: body.tracks?.[0]?.location === "local" ? "answer" : "offer",
              sdp: "v=0\r\na=rtpmap:111 opus/48000/2\r\n"
            }
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.includes("/api/voice/sfu/tracks/close")) {
        closedSfuBodies.push(JSON.parse(String(init?.body ?? "{}")));
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    });

    resetSfuVoiceStateForTests();
    await initProfileStore();
    await updateProfile({ crewToken: "dl_test_crew_token" });
  });

  afterEach(() => {
    resetSfuVoiceStateForTests();
    vi.restoreAllMocks();
    delete (window as Window & { AudioContext?: unknown }).AudioContext;
  });

  it("stops backgrounded mic track BEFORE acquiring fresh ramp-constrained getUserMedia + clean AudioContext resume on Hot Mic app-switch/drop/rejoin", async () => {
    const joinedOk = await joinVoiceChannel("DAL — LINE MX");
    expect(joinedOk).toBe(true);
    expect(toggleHotMicMode()).toBe(true);
    expect(getVoiceSnapshot().hotMic).toBe(true);
    expect(createdMicTracks).toHaveLength(1);

    const firstAudioCfg = capturedConstraints[0]!.audio as Record<string, unknown>;
    expect(firstAudioCfg.echoCancellation).toBe(true);
    expect(firstAudioCfg.noiseSuppression).toBe(true);
    expect(firstAudioCfg.autoGainControl).toBe(true);
    expect(getActiveVoiceAudioContextForTests()?.state).toBe("running");

    // 1. Simulate Samsung Internet app-switch -> visibilitychange(hidden) + drop/leave -> return -> rejoin Hot Mic
    Object.defineProperty(document, "visibilityState", {
      value: "hidden",
      configurable: true
    });
    document.dispatchEvent(new Event("visibilitychange"));
    await leaveVoiceChannel(true);

    expect(createdMicTracks[0]!.readyState).toBe("ended");
    expect(MockAudioContext.instances[0]!.state).toBe("closed");

    Object.defineProperty(document, "visibilityState", {
      value: "visible",
      configurable: true
    });
    document.dispatchEvent(new Event("visibilitychange"));

    const rejoinedOk = await joinVoiceChannel("DAL — LINE MX");
    expect(rejoinedOk).toBe(true);
    expect(toggleHotMicMode()).toBe(true);
    expect(createdMicTracks).toHaveLength(2);
    expect(createdMicTracks[1]!.readyState).toBe("live");
    expect(createdMicTracks[1]!.enabled).toBe(true);

    const secondAudioCfg = capturedConstraints[1]!.audio as Record<string, unknown>;
    expect(secondAudioCfg.echoCancellation).toBe(true);
    expect(secondAudioCfg.noiseSuppression).toBe(true);
    expect(secondAudioCfg.autoGainControl).toBe(true);
    expect(getActiveVoiceAudioContextForTests()?.state).toBe("running");

    // 2. Also verify in-place background -> foreground return replaces clamped live track cleanly
    Object.defineProperty(document, "visibilityState", {
      value: "hidden",
      configurable: true
    });
    document.dispatchEvent(new Event("visibilitychange"));

    Object.defineProperty(document, "visibilityState", {
      value: "visible",
      configurable: true
    });
    document.dispatchEvent(new Event("visibilitychange"));
    await new Promise((r) => setTimeout(r, 20));

    expect(createdMicTracks).toHaveLength(3);
    expect(createdMicTracks[1]!.readyState).toBe("ended");
    expect(createdMicTracks[2]!.readyState).toBe("live");
    expect(createdMicTracks[2]!.enabled).toBe(true);
    expect(MockRTCPeerConnection.latest?.replacedTracks).toHaveLength(1);
  });

  it("tears down ended/stale remote <audio> on abrupt peer drop and restores volume=1.0, muted=false, cleared PTT ducking, and safe dictation resume", async () => {
    await joinVoiceChannel("DAL — LINE MX");
    const pc = MockRTCPeerConnection.latest!;

    // Peer B (Samsung) and Peer C (iPad, intentionally muted by local chip) join voice
    const peerB1 = {
      clientId: "cli_b_1",
      name: "JONES M.",
      voiceJoined: true,
      talking: true,
      sfuSessionId: "sfu_b_1",
      audioTrackName: "mic_b_1"
    };
    const peerC = {
      clientId: "cli_c_1",
      name: "CLARK R.",
      voiceJoined: true,
      talking: false,
      sfuSessionId: "sfu_c_1",
      audioTrackName: "mic_c_1"
    };

    syncRemoteVoicePeers([peerB1, peerC], "cli_self");
    await new Promise((r) => setTimeout(r, 20));

    const remoteTrackB1 = makeMockTrack("rem_b1", nextStepOrder);
    const remoteTrackC1 = makeMockTrack("rem_c1", nextStepOrder);
    pc.emitRemoteTrack("1", remoteTrackB1 as unknown as MediaStreamTrack);
    pc.emitRemoteTrack("2", remoteTrackC1 as unknown as MediaStreamTrack);

    let sinkAudios = Array.from(
      document.querySelectorAll("#comms-audio-sink audio")
    ) as HTMLAudioElement[];
    expect(sinkAudios).toHaveLength(2);
    expect(sinkAudios[0]!.volume).toBe(1.0);
    expect(sinkAudios[0]!.muted).toBe(false);

    // Intentionally mute Peer C via local roster chip
    expect(togglePeerLocalMute("cli_c_1")).toBe(true);
    expect(sinkAudios[1]!.muted).toBe(true);

    // Local user briefly presses PTT (ducks speaker) then releases
    setPttTransmit(true);
    expect(sinkAudios[0]!.muted).toBe(true);
    setPttTransmit(false);
    await new Promise((r) => setTimeout(r, 270));
    expect(sinkAudios[0]!.muted).toBe(false);

    // Peer B drops abruptly from CREW ROSTER while Peer C stays in room
    syncRemoteVoicePeers([peerC], "cli_self");
    await new Promise((r) => setTimeout(r, 20));

    expect(remoteTrackB1.readyState).toBe("ended");
    expect(closedSfuBodies.length).toBeGreaterThanOrEqual(1);
    sinkAudios = Array.from(
      document.querySelectorAll("#comms-audio-sink audio")
    ) as HTMLAudioElement[];
    expect(sinkAudios).toHaveLength(1);
    expect(isPeerLocallyMuted("cli_c_1")).toBe(true);

    // Peer B rejoins on Hot Mic with fresh clientId & SFU track -> volume=1.0, unmuted, Peer C still muted!
    const peerB2 = {
      clientId: "cli_b_2",
      name: "JONES M.",
      voiceJoined: true,
      talking: true,
      sfuSessionId: "sfu_b_2",
      audioTrackName: "mic_b_2"
    };
    syncRemoteVoicePeers([peerC, peerB2], "cli_self");
    await new Promise((r) => setTimeout(r, 20));

    const remoteTrackB2 = makeMockTrack("rem_b2", nextStepOrder);
    pc.emitRemoteTrack("3", remoteTrackB2 as unknown as MediaStreamTrack);

    sinkAudios = Array.from(
      document.querySelectorAll("#comms-audio-sink audio")
    ) as HTMLAudioElement[];
    expect(sinkAudios).toHaveLength(2);
    const b2Audio = sinkAudios[1]!;
    const c1Audio = sinkAudios[0]!;
    expect(b2Audio.volume).toBe(1.0);
    expect(b2Audio.muted).toBe(false);
    expect(c1Audio.muted).toBe(true);

    // Guardrail #1: Voice dictation pauses active unmuted peer audio and resumes ONLY unmuted audio, respecting SPEAKER: OFF & peer mute chips
    emitAppEvent("voice_dictation_active", { active: true });
    expect(b2Audio.paused).toBe(true);
    emitAppEvent("voice_dictation_active", { active: false });
    expect(b2Audio.paused).toBe(false);
    expect(b2Audio.muted).toBe(false);
    expect(c1Audio.muted).toBe(true);

    // Now turn SPEAKER: OFF during or before dictation -> ending dictation MUST NOT unmute or play
    toggleSpeakerMute();
    expect(b2Audio.muted).toBe(true);
    emitAppEvent("voice_dictation_active", { active: true });
    emitAppEvent("voice_dictation_active", { active: false });
    expect(b2Audio.muted).toBe(true);
  });

  it("Q25.1: mutes Hot Mic localTrack during dictation, retains deviceId peer mute across clientId reconnect, holds reconnecting across offline->online, strips :3478 UDP TURN, and sanitizes infra strings", async () => {
    await joinVoiceChannel("DAL — LINE MX", {
      roomId: "lobby:KDAL:LINE MX",
      stationIcao: "KDAL"
    });
    expect(toggleHotMicMode()).toBe(true);
    const liveMic = createdMicTracks[0]!;
    expect(liveMic.enabled).toBe(true);
    expect(getVoiceSnapshot().talking).toBe(true);

    // Hot Mic localTrack mutes while dictating and restores afterwards
    emitAppEvent("voice_dictation_active", { active: true });
    expect(liveMic.enabled).toBe(false);
    expect(getVoiceSnapshot().talking).toBe(false);
    emitAppEvent("voice_dictation_active", { active: false });
    expect(liveMic.enabled).toBe(true);
    expect(getVoiceSnapshot().talking).toBe(true);

    // Persistent deviceId mute survives peer clientId reconnect
    const peerInitial = {
      clientId: "cli_ephem_1",
      deviceId: "dev_persist_99",
      name: "DIAZ A.",
      voiceJoined: true,
      talking: true,
      sfuSessionId: "sfu_d_1",
      audioTrackName: "mic_d_1"
    };
    expect(togglePeerLocalMute(resolvePeerMuteKey(peerInitial))).toBe(true);
    syncRemoteVoicePeers([peerInitial], "cli_self");
    await new Promise((r) => setTimeout(r, 20));
    MockRTCPeerConnection.latest!.emitRemoteTrack(
      "1",
      makeMockTrack("rem_d1", nextStepOrder) as unknown as MediaStreamTrack
    );
    let audios = Array.from(
      document.querySelectorAll("#comms-audio-sink audio")
    ) as HTMLAudioElement[];
    expect(audios[0]!.muted).toBe(true);

    // Peer drops and reconnects with fresh clientId + same deviceId
    syncRemoteVoicePeers([], "cli_self");
    await new Promise((r) => setTimeout(r, 20));
    const peerReconnected = {
      clientId: "cli_ephem_2",
      deviceId: "dev_persist_99",
      name: "DIAZ A.",
      voiceJoined: true,
      talking: true,
      sfuSessionId: "sfu_d_2",
      audioTrackName: "mic_d_2"
    };
    syncRemoteVoicePeers([peerReconnected], "cli_self");
    await new Promise((r) => setTimeout(r, 20));
    MockRTCPeerConnection.latest!.emitRemoteTrack(
      "2",
      makeMockTrack("rem_d2", nextStepOrder) as unknown as MediaStreamTrack
    );
    audios = Array.from(document.querySelectorAll("#comms-audio-sink audio")) as HTMLAudioElement[];
    expect(audios[0]!.muted).toBe(true);

    // Transient offline blip holds desiredJoined + reconnecting=true, then auto-rejoins on online
    window.dispatchEvent(new Event("offline"));
    expect(getVoiceSnapshot().desiredJoined).toBe(true);
    expect(getVoiceSnapshot().reconnecting).toBe(true);
    expect(getVoiceSnapshot().joined).toBe(false);

    window.dispatchEvent(new Event("online"));
    await new Promise((r) => setTimeout(r, 340));
    expect(getVoiceSnapshot().joined).toBe(true);
    expect(getVoiceSnapshot().reconnecting).toBe(false);

    // Client TURN normalizer strips :3478 / UDP and keeps TLS :443 only
    const cleanTurn = normalizeClientTurnIceServers([
      { urls: "stun:stun.cloudflare.com:3478" },
      {
        urls: [
          "turn:turn.cloudflare.com:3478?transport=udp",
          "turns:turn.cloudflare.com:5349?transport=tcp"
        ],
        username: "u1",
        credential: "c1"
      }
    ]);
    expect(cleanTurn).toEqual([
      {
        urls: ["turns:turn.cloudflare.com:443?transport=tcp"],
        username: "u1",
        credential: "c1"
      }
    ]);

    // Mechanic-facing voice failure formatter leaks zero infra secrets/script names
    for (const err of [
      new ApiError("missing", "SFU_UNCONFIGURED", 503),
      new ApiError("bad token", "SFU_HTTP_401", 401),
      new ApiError("not found", "SFU_SESSION_NOT_FOUND", 404)
    ]) {
      const msg = formatVoiceJoinFailure(err);
      expect(msg).not.toMatch(/STAGING|REALTIME_APP_TOKEN|REALTIME_APP_ID|DOWNLOCK-API/i);
    }
  });

  it("Q34.2: releases live PTT on window blur & visibilitychange hidden, scopes Pocket Lock contextmenu suppression (+ teardown), and pops strictly 1 modal on repeated Escape", async () => {
    await joinVoiceChannel("KDAL:LINE");
    expect(getVoiceSnapshot().joined).toBe(true);

    // 1. sfu-voice releases non-Hot-Mic PTT on window blur and visibilitychange -> hidden
    setPttTransmit(true);
    expect(getVoiceSnapshot().talking).toBe(true);
    window.dispatchEvent(new Event("blur"));
    expect(getVoiceSnapshot().talking).toBe(false);

    setPttTransmit(true);
    expect(getVoiceSnapshot().talking).toBe(true);
    Object.defineProperty(document, "visibilityState", {
      value: "hidden",
      configurable: true
    });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(getVoiceSnapshot().talking).toBe(false);
    Object.defineProperty(document, "visibilityState", {
      value: "visible",
      configurable: true
    });

    // 2. Pocket Lock scopes contextmenu to .pl-ptt-zone & .pl-unlock-btn and removes on exit
    enterPocketLock(() => ({
      roomId: "KDAL:LINE",
      roomTitle: "LINE",
      roomConnected: true,
      activeTalkers: []
    }));
    const pttZone = document.querySelector<HTMLButtonElement>(".pl-ptt-zone")!;
    const unlockBtn = document.querySelector<HTMLButtonElement>(".pl-unlock-btn")!;
    expect(pttZone).not.toBeNull();
    expect(unlockBtn).not.toBeNull();

    const pttCtx = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    pttZone.dispatchEvent(pttCtx);
    expect(pttCtx.defaultPrevented).toBe(true);

    const unlockCtx = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    unlockBtn.dispatchEvent(unlockCtx);
    expect(unlockCtx.defaultPrevented).toBe(true);

    const bodyCtx = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    document.body.dispatchEvent(bodyCtx);
    expect(bodyCtx.defaultPrevented).toBe(false);

    exitPocketLock(true);
    const postExitCtx = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    pttZone.dispatchEvent(postExitCtx);
    expect(postExitCtx.defaultPrevented).toBe(false);

    // 3. Held Escape (event.repeat = true) pops strictly 1 modal from modalStack
    closeAllModals();
    const bottom = openCustomModal({ id: "m_bottom", title: "BOTTOM", render: () => {} });
    const top = openCustomModal({ id: "m_top", title: "TOP", render: () => {} });
    expect(bottom.overlayEl.isConnected).toBe(true);
    expect(top.overlayEl.isConnected).toBe(true);

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", repeat: false }));
    expect(top.overlayEl.isConnected).toBe(false);
    expect(bottom.overlayEl.isConnected).toBe(true);

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", repeat: true }));
    expect(bottom.overlayEl.isConnected).toBe(true);
    closeAllModals();
  });

  it("Q40B.1: treats HTTP 410 on /api/voice/sfu/tracks/close as idempotent already-closed with 0 VOICE_SFU:SFU_HTTP_410 diagnostic error logs", async () => {
    clearDiagnosticEvents();
    const baseFetchImpl = vi.mocked(globalThis.fetch).getMockImplementation()!;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("/api/voice/sfu/tracks/close")) {
        closedSfuBodies.push(init?.body ? JSON.parse(String(init.body)) : null);
        return new Response(
          JSON.stringify({
            error: "Session already closed",
            code: "SFU_HTTP_410"
          }),
          { status: 410, headers: { "Content-Type": "application/json" } }
        );
      }
      return baseFetchImpl(input, init);
    });

    await joinVoiceChannel("KDAL:LINE");
    expect(getVoiceSnapshot().joined).toBe(true);

    await syncRemoteVoicePeers(
      [
        {
          clientId: "peer_410",
          deviceId: "dev_410",
          name: "CLARK R",
          voiceJoined: true,
          talking: false,
          sfuSessionId: "sess_peer_410",
          audioTrackName: "mic_peer_410"
        }
      ],
      "self_cli"
    );
    await syncRemoteVoicePeers([], "self_cli");
    await leaveVoiceChannel(true);

    expect(closedSfuBodies.length).toBeGreaterThanOrEqual(1);
    const sfu410Errors = getDiagnosticEvents().filter(
      (e) => e.scope === "VOICE_SFU" && (e.code.includes("410") || e.status === 410)
    );
    expect(sfu410Errors).toEqual([]);
  });
});
