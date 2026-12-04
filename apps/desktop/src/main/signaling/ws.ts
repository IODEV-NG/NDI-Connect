import { WebSocket, WebSocketServer } from "ws";
import type http from "http";
import type { IncomingMessage } from "http";
import type { ServerOptions } from "ws";
import type { SignalingMessage, Role, PeerInfo, QualityStats, IceCandidateInit } from "@iodev/shared";
import { generateId, now, ttlMs } from "@iodev/shared";

export interface DesktopSignalingOptions {
  port?: number;
  host?: string;
  onPeerJoined?: (peer: PeerInfo) => void;
  onPeerLeft?: (peerId: string) => void;
  onMessage?: (msg: SignalingMessage, ws: WebSocket) => void;
}

export interface DesktopSignalingSession {
  id: string;
  createdAt: number;
  lastActivity: number;
  connections: Set<WebSocket>;
}

export interface DesktopPeer {
  id: string;
  name: string;
  session: DesktopSignalingSession;
  role: Role;
  mediaStream?: MediaStream;
  peerConnection?: RTCPeerConnection;
  qualityStats?: QualityStats;
}

export interface DesktopSignaling {
  sessions: Map<string, DesktopSignalingSession>;
  peers: Map<string, DesktopPeer>;
  desktop: DesktopPeer | null;
  start: (wss: WebSocketServer, server: http.Server) => void;
  stop: () => void;
  getPeer: (id: string) => DesktopPeer | undefined;
  broadcast: (msg: SignalingMessage) => void;
  addPeer: (ws: WebSocket, peer: DesktopPeer) => void;
  removePeer: (ws: WebSocket) => void;
  setDesktop: (ws: WebSocket, peer: DesktopPeer) => void;
  removeDesktop: (ws: WebSocket) => void;
  findSessionByPeerId: (peerId: string) => DesktopSignalingSession | null;
  findPeerBySessionId: (sessionId: string) => DesktopPeer | null;
}

export function createDesktopSignaling(opts?: DesktopSignalingOptions): DesktopSignaling {
  const sessions = new Map<string, DesktopSignalingSession>();
  const peers = new Map<string, DesktopPeer>();
  const desktopMap = new Map<string, DesktopPeer>();
  let desktop: DesktopPeer | null = null;
  let serverInstance: http.Server | null = null;
  let wssInstance: WebSocketServer | null = null;

  const lock = { current: false };
  let nextSessionId = 1;
  let nextPeerId = 1000;

  function generateSessionId() {
    return `s-${nextSessionId++}`;
  }

  function generatePeerId() {
    return `p-${nextPeerId++}`;
  }

  function cleanupSession(session: DesktopSignalingSession) {
    for (const ws of session.connections) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.close(1001, "Session expired");
      }
    }
    session.connections.clear();
    sessions.delete(session.id);
  }

  function getPeerForWs(ws: WebSocket): DesktopPeer | undefined {
    for (const peer of peers.values()) {
      if (peer.session.connections.has(ws)) {
        return peer;
      }
    }
    return undefined;
  }

  function addPeer(ws: WebSocket, peer: DesktopPeer) {
    peers.set(peer.id, peer);
    const session = peer.session;
    session.connections.add(ws);
    sessions.set(session.id, session);
    opts?.onPeerJoined?.(peer);
  }

  function removePeer(ws: WebSocket) {
    const peer = getPeerForWs(ws);
    if (!peer) return;
    peer.session.connections.delete(ws);
    if (peer.session.connections.size === 0) {
      cleanupSession(peer.session);
    }
    peers.delete(peer.id);
    opts?.onPeerLeft?.(peer.id);
  }

  function setDesktopPeer(ws: WebSocket, peer: DesktopPeer) {
    if (desktop) {
      desktop.session.connections.delete(ws);
      if (desktop.session.connections.size === 0) {
        cleanupSession(desktop.session);
      }
      peers.delete(desktop.id);
    }
    desktop = peer;
    desktopMap.set(peer.id, peer);
    addPeer(ws, peer);
  }

  function removeDesktopPeer(ws: WebSocket) {
    if (!desktop) return;
    desktop.session.connections.delete(ws);
    if (desktop.session.connections.size === 0) {
      cleanupSession(desktop.session);
    }
    peers.delete(desktop.id);
    desktopMap.delete(desktop.id);
    desktop = null;
  }

  function findSessionByPeerId(peerId: string): DesktopSignalingSession | null {
    const peer = peers.get(peerId);
    if (peer) return peer.session;
    return null;
  }

  function findPeerBySessionId(sessionId: string): DesktopPeer | null {
    for (const peer of peers.values()) {
      if (peer.session.id === sessionId) return peer;
    }
    return null;
  }

  function broadcast(msg: SignalingMessage) {
    const message = JSON.stringify(msg);
    for (const peer of peers.values()) {
      for (const ws of peer.session.connections) {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(message);
        }
      }
    }
    if (desktop) {
      for (const ws of desktop.session.connections) {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(message);
        }
      }
    }
  }

  function start(_wss: WebSocketServer, server: http.Server) {
    serverInstance = server;
    wssInstance = _wss;
    const wss = _wss;

    wss.on("connection", (ws: WebSocket, req: IncomingMessage) => {
      let msgBuffer = "";
      ws.on("message", (data: WebSocket.Data) => {
        msgBuffer += data.toString();
        const lines = msgBuffer.split("\n");
        msgBuffer = lines.pop() ?? "";
        for (const line of lines) {
          if (line.trim()) {
            try {
              const msg: SignalingMessage = JSON.parse(line);
              handleMessage(ws, msg);
            } catch {
              // ignore parse errors
            }
          }
        }
      });

      ws.on("close", () => {
        removePeer(ws);
        removeDesktopPeer(ws);
      });

      ws.on("error", () => {
        removePeer(ws);
        removeDesktopPeer(ws);
      });
    });

    server.on("upgrade", (req: IncomingMessage, socket: NodeJS.Socket, head: Buffer) => {
      const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
      if (url.pathname !== "/signaling" && url.pathname !== "/") {
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit("connection", ws, req);
      });
    });
  }

  function stop() {
    if (wssInstance) {
      wssInstance.close();
      wssInstance = null;
    }
    if (serverInstance) {
      serverInstance.close();
      serverInstance = null;
    }
    for (const session of sessions.values()) {
      for (const ws of session.connections) {
        if (ws.readyState === WebSocket.OPEN) {
          ws.close(1001, "Server stopped");
        }
      }
    }
    sessions.clear();
    peers.clear();
    desktopMap.clear();
    desktop = null;
  }

  function handleMessage(ws: WebSocket, msg: SignalingMessage) {
    const peer = getPeerForWs(ws);
    if (!peer) {
      if (msg.type === "register-desktop") {
        const session = sessions.get(msg.sessionId ?? generateSessionId()) ?? {
          id: msg.sessionId ?? generateSessionId(),
          createdAt: now(),
          lastActivity: now(),
          connections: new Set(),
        };
        const desktopPeer: DesktopPeer = {
          id: msg.desktopId ?? generatePeerId(),
          name: msg.desktopName ?? "Desktop",
          session,
          role: "desktop",
        };
        setDesktopPeer(ws, desktopPeer);
        if (msg.sessionId && sessions.has(msg.sessionId)) {
          sessions.delete(msg.sessionId);
        }
        sessions.set(session.id, session);
        opts?.onMessage?.(msg, ws);
        send(ws, { type: "desktop-registered", sessionId: session.id, desktopId: desktopPeer.id });
        return;
      }
      if (msg.type === "pair") {
        const sessionId = msg.sessionId ?? generateSessionId();
        const session = sessions.get(sessionId) ?? {
          id: sessionId,
          createdAt: now(),
          lastActivity: now(),
          connections: new Set(),
        };
        const mobilePeer: DesktopPeer = {
          id: msg.mobilePeerId ?? generatePeerId(),
          name: msg.mobileName ?? "Mobile",
          session,
          role: "mobile",
        };
        addPeer(ws, mobilePeer);
        if (msg.sessionId && sessions.has(msg.sessionId)) {
          sessions.delete(msg.sessionId);
        }
        sessions.set(session.id, session);
        opts?.onMessage?.(msg, ws);
        send(ws, { type: "paired", sessionId: session.id, mobilePeerId: mobilePeer.id });
        if (desktop) {
          sendToWs(desktop.session.connections, { type: "peer-joined", peer: mobilePeer });
        }
        return;
      }
      send(ws, { type: "error", message: "Not registered" });
      return;
    }

    opts?.onMessage?.(msg, ws);

    switch (msg.type) {
      case "offer":
      case "answer":
      case "ice":
      case "quality":
      case "disconnect-peer":
      case "ping":
      case "pong": {
        if (msg.to) {
          const targetPeer = peers.get(msg.to);
          if (targetPeer) {
            sendToWs(targetPeer.session.connections, msg);
          } else if (msg.to === desktop?.id) {
            sendToWs(desktop.session.connections, msg);
          }
        } else {
          broadcast(msg);
        }
        peer.session.lastActivity = now();
        break;
      }
      default:
        send(ws, { type: "error", message: `Unknown message type: ${msg.type}` });
    }
  }

  function send(ws: WebSocket, msg: SignalingMessage) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }

  function sendToWs(ws: WebSocket | Set<WebSocket>, msg: SignalingMessage) {
    if (ws instanceof Set) {
      const message = JSON.stringify(msg);
      for (const w of ws) {
        if (w.readyState === WebSocket.OPEN) {
          w.send(message);
        }
      }
    } else if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }

  return {
    sessions,
    peers,
    desktop,
    start,
    stop,
    getPeer: (id) => peers.get(id) ?? desktopMap.get(id),
    broadcast,
    addPeer,
    removePeer,
    setDesktop: setDesktopPeer,
    removeDesktop: removeDesktopPeer,
    findSessionByPeerId,
    findPeerBySessionId,
  };
}

export function createPeerConnection(
  peer: DesktopPeer
): RTCPeerConnection {
  const pc = new RTCPeerConnection({
    iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
  });

  peer.peerConnection = pc;

  pc.onconnectionstatechange = () => {
    console.log(`Peer ${peer.id} connection state: ${pc.connectionState}`);
  };

  pc.oniceconnectionstatechange = () => {
    console.log(`Peer ${peer.id} ICE state: ${pc.iceConnectionState}`);
  };

  pc.ontrack = (event) => {
    console.log(`Peer ${peer.id} received track: ${event.track.kind}`);
    if (peer.mediaStream) {
      event.streams.forEach((stream) => {
        stream.getTracks().forEach((track) => {
          peer.mediaStream!.addTrack(track);
        });
      });
    }
  };

  pc.onicecandidate = (event) => {
    if (event.candidate) {
      const msg: SignalingMessage = {
        type: "ice",
        from: peer.id,
        candidate: event.candidate.toJSON(),
      };
      broadcast(msg);
    }
  };

  return pc;
}

export function getPeerConnection(peer: DesktopPeer): RTCPeerConnection | undefined {
  return peer.peerConnection;
}

export function getVideoTracks(peer: DesktopPeer): MediaStreamTrack[] {
  const tracks: MediaStreamTrack[] = [];
  if (peer.mediaStream) {
    tracks.push(...peer.mediaStream.getVideoTracks());
  }
  if (peer.peerConnection) {
    tracks.push(...peer.peerConnection.getReceivers().map((r) => r.track));
  }
  return tracks;
}

export function getRtcpStats(peer: DesktopPeer): RTCRtpReceiver[] {
  if (!peer.peerConnection) return [];
  return peer.peerConnection.getReceivers();
}

export function getRtcpStatsV2(peer: DesktopPeer): RTCRtpReceiver[] {
  if (!peer.peerConnection) return [];
  return peer.peerConnection.getReceivers();
}

export function createPeerConnectionForPeer(
  peer: DesktopPeer,
  onTrack?: (event: RTCTrackEvent) => void
): RTCPeerConnection {
  const pc = new RTCPeerConnection({
    iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
  });

  peer.peerConnection = pc;

  pc.onconnectionstatechange = () => {
    console.log(`Peer ${peer.id} connection state: ${pc.connectionState}`);
  };

  pc.oniceconnectionstatechange = () => {
    console.log(`Peer ${peer.id} ICE state: ${pc.iceConnectionState}`);
  };

  pc.ontrack = onTrack ?? ((event) => {
    console.log(`Peer ${peer.id} received track: ${event.track.kind}`);
    if (peer.mediaStream) {
      event.streams.forEach((stream) => {
        stream.getTracks().forEach((track) => {
          peer.mediaStream!.addTrack(track);
        });
      });
    }
  });

  pc.onicecandidate = (event) => {
    if (event.candidate) {
      const msg: SignalingMessage = {
        type: "ice",
        from: peer.id,
        candidate: event.candidate.toJSON(),
      };
      broadcast(msg);
    }
  };

  return pc;
}