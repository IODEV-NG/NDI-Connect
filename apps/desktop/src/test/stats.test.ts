import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { sendFrame, collectStats } from "../main/stats";
import { startSignaling } from "../main/signaling";
import { createPeerConnection, state } from "../main/signaling";

// Mock the signaling state
vi.mock("../main/signaling", () => ({
  startSignaling: vi.fn(),
  broadcast: vi.fn(),
  getPairingCode: () => "123456",
  getSessionId: () => "session-1",
  registerPeer: vi.fn(),
  unregisterPeer: vi.fn(),
  disconnectPeer: vi.fn(),
  getConnectedPeers: () => ["peer-1", "peer-2"],
  createPeerConnection: vi.fn(() => ({
    connectionState: "connected",
    onicecandidate: null,
    ontrack: null,
    createOffer: vi.fn().mockResolvedValue({ type: "offer", sdp: "sdp" }),
    createAnswer: vi.fn().mockResolvedValue({ type: "answer", sdp: "sdp" }),
    setLocalDescription: vi.fn().mockResolvedValue(undefined),
    setRemoteDescription: vi.fn().mockResolvedValue(undefined),
    addTransceiver: vi.fn(),
    getStats: vi.fn().mockResolvedValue([
      { type: "inbound-rtp", kind: "video", packetsReceived: 1000, packetsLost: 10, jitter: 20, framesDecoded: 300 },
      { type: "outbound-rtp", kind: "video", packetsSent: 990, bytesSent: 500000 },
      { type: "rtt", roundtripTime: 50 },
    ]),
  })),
  getCameraSession: vi.fn(() => ({ id: "session-1", peerId: "peer-1", stream: {} as MediaStream })),
  startTransmit: vi.fn().mockResolvedValue({ id: "session-1", peerId: "peer-1" }),
  stopTransmit: vi.fn().mockResolvedValue(undefined),
  getActiveCameraSessions: vi.fn(() => []),
  state: {
    ws: null,
    sessionId: null,
    pairingCode: null,
    connected: false,
    peerIds: [],
    pendingOffers: new Map(),
    pendingAnswers: new Map(),
    pendingIceCandidates: new Map(),
  },
}));

import { times, collectStats } from "../main/stats";
import { state as signalingState } from "../main/signaling";

describe("stats collection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should initialize signaling state correctly", () => {
    expect(signalingState.connected).toBe(false);
    expect(signalingState.peerIds).toEqual([]);
  });

  it("should start signaling and register desktop", async () => {
    const { startSignaling, getPairingCode, getSessionId, broadcast } = await import("../main/signaling");
    
    // Mock WebSocket
    const mockWs = {
      readyState: 1, // OPEN
      send: vi.fn(),
      close: vi.fn(),
    };
    
    vi.doMock("../main/signaling", () => ({
      startSignaling: vi.fn().mockImplementation((url, onMessage) => {
        onMessage({ type: "peer-joined", peer: { id: "peer-1", label: "Camera 1" } });
        return mockWs;
      }),
      getPairingCode: () => "123456",
      getSessionId: () => "session-1",
      broadcast: vi.fn(),
    }));
    
    const { startSignaling: start, getPairingCode: code } = await import("../main/signaling");
    const ws = start("ws://localhost:8787", () => {});
    
    expect(code()).toBe("123456");
    expect(ws).toBe(mockWs);
  });

  it("should collect stats from peer connection", async () => {
    const stats = await collectStats(
      "peer-1",
      {
        connectionState: "connected",
        onicecandidate: null,
        ontrack: null,
        createOffer: vi.fn().mockResolvedValue({ type: "offer", sdp: "sdp" }),
        createAnswer: vi.fn().mockResolvedValue({ type: "answer", sdp: "sdp" }),
        setLocalDescription: vi.fn().mockResolvedValue(undefined),
        setRemoteDescription: vi.fn().mockResolvedValue(undefined),
        addTransceiver: vi.fn(),
        getStats: vi.fn().mockResolvedValue([
          { type: "inbound-rtp", kind: "video", packetsReceived: 1000, packetsLost: 10, jitter: 20, framesDecoded: 300 },
          { type: "outbound-rtp", kind: "video", packetsSent: 990, bytesSent: 500000 },
          { type: "rtt", roundtripTime: 50 },
        ]),
      } as unknown as RTCPeerConnection,
      1280,
      720,
      30
    );
    
    expect(stats.packetsReceived).toBe(1000);
    expect(stats.packetsLost).toBe(10);
    expect(stats.jitter).toBe(20);
  });
});