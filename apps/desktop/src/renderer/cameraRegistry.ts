/**
 * Per-camera WebRTC receiver registry.
 *
 * Owns exactly one RTCPeerConnection per camera, keyed by the server-assigned
 * peer id. Nothing here is shared between cameras except the maps that index
 * them: negotiating, failing or closing one camera never touches another.
 *
 * Framework-free and dependency-injected (peer-connection factory, stream
 * factory, clock, bridge) so the isolation rules are unit-tested under plain
 * Node with a fake peer connection.
 */
import type { VideoProfileName } from "@iodev/shared";
import {
  ADAPT_SAMPLE_WINDOW,
  computeStats,
  decideQualityChange,
  type CameraRuntime,
  type CameraStats,
  type StatEntry,
  type StatsSnapshot,
} from "./cameraModel";

export interface IceCandidateLike {
  toJSON(): unknown;
}

export interface PeerConnectionLike {
  readonly connectionState: string;
  readonly iceConnectionState: string;
  readonly signalingState: string;
  onicecandidate: ((event: { candidate: IceCandidateLike | null }) => void) | null;
  ontrack: ((event: { track: unknown; streams: readonly unknown[] }) => void) | null;
  onconnectionstatechange: (() => void) | null;
  oniceconnectionstatechange: (() => void) | null;
  onsignalingstatechange: (() => void) | null;
  setRemoteDescription(description: { type: "offer"; sdp: string }): Promise<void>;
  createAnswer(): Promise<{ type: "answer"; sdp?: string | undefined }>;
  setLocalDescription(description: { type: "answer"; sdp?: string | undefined }): Promise<void>;
  addIceCandidate(candidate: unknown): Promise<void>;
  getStats(): Promise<{ forEach(callback: (entry: StatEntry) => void): void }>;
  close(): void;
}

export interface RegistryBridge {
  getIceServers(): Promise<unknown[]>;
  sendWebRtcAnswer(sdp: string, peerId: string): Promise<{ ok: boolean; error?: string }>;
  sendWebRtcIce(candidate: unknown, peerId: string): Promise<{ ok: boolean; error?: string }>;
}

export interface RegistrySignal {
  type: "offer" | "answer" | "ice" | "camera-stopped";
  from: string;
  sdp?: string | undefined;
  candidate?: unknown;
}

export interface RegistryEvents {
  patch(peerId: string, patch: Partial<Omit<CameraRuntime, "peerId">>): void;
  stats(peerId: string, stats: CameraStats): void;
  /** The camera's media stream appeared (stream) or went away (null). */
  stream(peerId: string, stream: unknown | null): void;
  /** The camera's peer connection was closed by sync/closeCamera/closeAll. */
  closed(peerId: string): void;
  /** Adaptive quality wants this camera to switch profile. */
  qualityRequest(peerId: string, profile: VideoProfileName): void;
}

export interface CameraRegistryOptions {
  bridge: RegistryBridge;
  createPeerConnection: (config: { iceServers: unknown[] }) => PeerConnectionLike;
  createStream: (track: unknown, streams: readonly unknown[]) => unknown;
  events: RegistryEvents;
  now?: () => number;
  /** Enables the automatic quality downgrade rule. */
  adaptive?: boolean;
  initialProfile?: VideoProfileName;
}

export interface CameraRegistry {
  handleSignal(signal: RegistrySignal): Promise<void>;
  /** Closes every connection whose camera is not in `liveIds`. */
  sync(liveIds: readonly string[]): void;
  closeCamera(peerId: string): void;
  closeAll(): void;
  /** Samples stats for every camera. One camera failing never blocks another. */
  sample(): Promise<void>;
  /** Records a manual profile change so adaptation does not fight the operator. */
  noteProfile(peerId: string, profile: VideoProfileName): void;
  peerIds(): string[];
}

interface Entry {
  peerId: string;
  pc: PeerConnectionLike;
  remoteSet: boolean;
  pendingIce: unknown[];
  snapshot: StatsSnapshot | null;
  closed: boolean;
  iceApplied: number;
  iceRejected: number;
  iceSent: number;
  iceSendFailed: number;
}

const MAX_ORPHAN_ICE = 64;

export function createCameraRegistry(options: CameraRegistryOptions): CameraRegistry {
  const { bridge, events } = options;
  const now = options.now ?? (() => Date.now());

  const entries = new Map<string, Entry>();
  /** Per-camera promise chain: offer and ICE for one camera apply strictly in order. */
  const chains = new Map<string, Promise<void>>();
  /** ICE that arrived before any offer for that camera. */
  const orphanIce = new Map<string, unknown[]>();
  const history = new Map<string, CameraStats[]>();
  const profiles = new Map<string, VideoProfileName>();
  const lastChange = new Map<string, number>();

  function describe(error: unknown): string {
    return error instanceof Error ? error.message : "WebRTC negotiation failed.";
  }

  function enqueue(peerId: string, task: () => Promise<void>): Promise<void> {
    const previous = chains.get(peerId) ?? Promise.resolve();
    const next = previous.then(task, task);
    chains.set(peerId, next);
    return next;
  }

  function detach(entry: Entry): void {
    entry.closed = true;
    entry.pc.onicecandidate = null;
    entry.pc.ontrack = null;
    entry.pc.onconnectionstatechange = null;
    entry.pc.oniceconnectionstatechange = null;
    entry.pc.onsignalingstatechange = null;
    try {
      entry.pc.close();
    } catch {
      // Closing an already-closed connection is not an error worth surfacing.
    }
  }

  async function applyRemoteIce(entry: Entry, candidate: unknown): Promise<void> {
    try {
      await entry.pc.addIceCandidate(candidate);
      entry.iceApplied += 1;
      events.patch(entry.peerId, { iceApplied: entry.iceApplied });
    } catch (error) {
      // A candidate can legitimately arrive after teardown, so this is not fatal,
      // but it is counted and kept so a connection that never gets a candidate can
      // be explained instead of failing silently.
      if (entry.closed) return;
      entry.iceRejected += 1;
      events.patch(entry.peerId, {
        iceRejected: entry.iceRejected,
        lastIceError: describe(error),
      });
    }
  }

  async function handleOffer(peerId: string, sdp: string): Promise<void> {
    // Every offer starts a fresh connection. The phone creates a new
    // RTCPeerConnection each time it (re)starts transmitting, so reusing the old
    // one would negotiate against a peer that no longer exists.
    const previous = entries.get(peerId);
    if (previous) {
      detach(previous);
      entries.delete(peerId);
      history.delete(peerId);
      events.stream(peerId, null);
      events.patch(peerId, {
        stats: null,
        lastFrameAt: null,
        trackReceived: false,
        error: null,
        // The old connection's states must not leak into the camera's new one,
        // or a recovered camera would keep showing "Connection failed".
        connectionState: null,
        iceState: null,
        signalingState: null,
        iceApplied: 0,
        iceRejected: 0,
        iceSent: 0,
        iceSendFailed: 0,
        lastIceError: null,
      });
    }

    events.patch(peerId, { offerReceived: true, error: null, stopped: false });

    const iceServers = await bridge.getIceServers();
    const pc = options.createPeerConnection({ iceServers });
    const entry: Entry = {
      peerId,
      pc,
      remoteSet: false,
      pendingIce: orphanIce.get(peerId) ?? [],
      snapshot: null,
      closed: false,
      iceApplied: 0,
      iceRejected: 0,
      iceSent: 0,
      iceSendFailed: 0,
    };
    orphanIce.delete(peerId);
    entries.set(peerId, entry);

    // Every handler checks the entry is still current: a replaced or closed
    // connection must never write state for the camera's newer connection.
    const current = (): boolean => !entry.closed && entries.get(peerId) === entry;

    pc.onicecandidate = (event) => {
      if (!current() || !event.candidate) return;
      // The result is checked: a candidate the signaling layer refused would
      // otherwise vanish and leave the phone with nothing to connect to.
      void bridge.sendWebRtcIce(event.candidate.toJSON(), peerId).then((result) => {
        if (result.ok) {
          entry.iceSent += 1;
          events.patch(peerId, { iceSent: entry.iceSent });
        } else if (current()) {
          entry.iceSendFailed += 1;
          events.patch(peerId, {
            iceSendFailed: entry.iceSendFailed,
            lastIceError: `send: ${result.error ?? "refused"}`,
          });
        }
      });
    };
    pc.ontrack = (event) => {
      if (!current()) return;
      const stream = event.streams[0] ?? options.createStream(event.track, event.streams);
      events.stream(peerId, stream);
      events.patch(peerId, { trackReceived: true });
    };
    pc.onsignalingstatechange = () => {
      if (current()) events.patch(peerId, { signalingState: pc.signalingState });
    };
    pc.onconnectionstatechange = () => {
      if (current()) events.patch(peerId, { connectionState: pc.connectionState });
    };
    pc.oniceconnectionstatechange = () => {
      if (current()) events.patch(peerId, { iceState: pc.iceConnectionState });
    };
    events.patch(peerId, { connectedSince: now() });

    await pc.setRemoteDescription({ type: "offer", sdp });
    if (!current()) return;
    entry.remoteSet = true;

    for (const candidate of entry.pendingIce.splice(0)) {
      await applyRemoteIce(entry, candidate);
    }

    const answer = await pc.createAnswer();
    if (!current()) return;
    await pc.setLocalDescription(answer);
    if (!current()) return;

    const result = await bridge.sendWebRtcAnswer(answer.sdp ?? "", peerId);
    if (!result.ok && current()) {
      throw new Error(result.error ?? "The answer could not reach the camera.");
    }
  }

  async function handleIce(peerId: string, candidate: unknown): Promise<void> {
    const entry = entries.get(peerId);
    if (!entry) {
      const queue = orphanIce.get(peerId) ?? [];
      if (queue.length < MAX_ORPHAN_ICE) queue.push(candidate);
      orphanIce.set(peerId, queue);
      return;
    }
    if (entry.remoteSet) {
      await applyRemoteIce(entry, candidate);
    } else {
      entry.pendingIce.push(candidate);
    }
  }

  function closeCamera(peerId: string): void {
    const entry = entries.get(peerId);
    orphanIce.delete(peerId);
    chains.delete(peerId);
    history.delete(peerId);
    lastChange.delete(peerId);
    if (!entry) return;

    detach(entry);
    entries.delete(peerId);
    events.stream(peerId, null);
    events.closed(peerId);
  }

  function recordStats(peerId: string, stats: CameraStats): void {
    events.stats(peerId, stats);
    if (!options.adaptive) return;

    const samples = history.get(peerId) ?? [];
    samples.push(stats);
    while (samples.length > ADAPT_SAMPLE_WINDOW) samples.shift();
    history.set(peerId, samples);

    const profile = profiles.get(peerId) ?? options.initialProfile ?? "standard";
    const next = decideQualityChange({
      samples,
      profile,
      lastChangeAt: lastChange.get(peerId) ?? null,
      nowMs: now(),
    });
    if (next) {
      profiles.set(peerId, next);
      lastChange.set(peerId, now());
      history.set(peerId, []);
      events.patch(peerId, { profile: next });
      events.qualityRequest(peerId, next);
    }
  }

  return {
    async handleSignal(signal) {
      const peerId = signal.from;
      if (signal.type === "camera-stopped") {
        // The operator stopped this phone. Release only this camera's video
        // connection; its slot, name and every other camera are untouched.
        closeCamera(peerId);
        events.patch(peerId, { stopped: true });
        return;
      }
      if (signal.type === "offer") {
        if (typeof signal.sdp !== "string" || signal.sdp.length === 0) {
          events.patch(peerId, { error: "The camera sent an offer without SDP." });
          return;
        }
        const sdp = signal.sdp;
        await enqueue(peerId, async () => {
          try {
            await handleOffer(peerId, sdp);
          } catch (error) {
            events.patch(peerId, { error: describe(error) });
          }
        });
        return;
      }

      if (signal.type === "ice" && signal.candidate) {
        const candidate = signal.candidate;
        await enqueue(peerId, async () => {
          try {
            await handleIce(peerId, candidate);
          } catch (error) {
            events.patch(peerId, { error: describe(error) });
          }
        });
      }
    },

    sync(liveIds) {
      const live = new Set(liveIds);
      for (const peerId of [...entries.keys()]) {
        if (!live.has(peerId)) closeCamera(peerId);
      }
      for (const peerId of [...orphanIce.keys()]) {
        if (!live.has(peerId)) orphanIce.delete(peerId);
      }
    },

    closeCamera,

    closeAll() {
      for (const peerId of [...entries.keys()]) closeCamera(peerId);
      orphanIce.clear();
      chains.clear();
    },

    async sample() {
      await Promise.allSettled(
        [...entries.values()].map(async (entry) => {
          if (entry.closed) return;
          const report = await entry.pc.getStats();
          if (entry.closed || entries.get(entry.peerId) !== entry) return;

          const collected: StatEntry[] = [];
          report.forEach((value) => collected.push(value));
          const computed = computeStats(entry.snapshot, collected, now());
          if (!computed) return;
          entry.snapshot = computed.snapshot;
          if (computed.stats) recordStats(entry.peerId, computed.stats);
        })
      );
    },

    noteProfile(peerId, profile) {
      profiles.set(peerId, profile);
      lastChange.set(peerId, now());
      history.set(peerId, []);
      events.patch(peerId, { profile });
    },

    peerIds: () => [...entries.keys()],
  };
}
