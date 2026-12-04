import { WebSocket } from "ws";
import { broadcast } from "../signaling";
import { getSessionId } from "../peer";
import { registerPeer, unregisterPeer, disconnectPeer, getConnectedPeers, state } from "../peer";

export interface SignalingManagerOptions {
  url: string;
  onMessage: (message: { type: string; [key: string]: unknown }) => void;
  onConnected: () => void;
  onDisconnected: () => void;
  onPeerJoined: (peerId: string) => void;
  onPeerLeft: (peerId: string) => void;
}

export class SignalingManager {
  private ws: WebSocket | null = null;
  private options: SignalingManagerOptions;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempts = 0;
  private maxReconnectAttempts = 10;

  constructor(options: SignalingManagerOptions) {
    this.options = options;
  }

  connect(): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      return;
    }

    const url = this.options.url;
    console.log(`[signaling] Connecting to ${url}...`);

    this.ws = new WebSocket(url);

    this.ws.on("open", () => {
      console.log("[signaling] Connected");
      this.reconnectAttempts = 0;
      this.options.onConnected();
    });

    this.ws.on("message", (data: WebSocket.Data) => {
      try {
        const message = JSON.parse(data.toString()) as { type: string; [key: string]: unknown };
        this.options.onMessage(message);
      } catch (err) {
        console.warn("[signaling] Failed to parse message:", err);
      }
    });

    this.ws.on("close", () => {
      console.log("[signaling] Disconnected");
      this.options.onDisconnected();
      this.scheduleReconnect();
    });

    this.ws.on("error", (err: Error) => {
      console.error("[signaling] Error:", err.message);
    });
  }

  disconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.ws?.close();
    this.ws = null;
  }

  send(message: object): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(message));
    } else {
      console.warn("[signaling] Cannot send message: not connected");
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      console.error("[signaling] Max reconnect attempts reached");
      return;
    }

    this.reconnectAttempts++;
    const delay = Math.min(1000 * Math.pow(2, this.reconnectAttempts - 1), 30000);
    console.log(`[signaling] Reconnecting in ${delay}ms (attempt ${this.reconnectAttempts})`);

    this.reconnectTimer = setTimeout(() => {
      this.connect();
    }, delay);
  }

  getConnectedPeers(): string[] {
    return getConnectedPeers();
  }

  registerPeer(peerId: string, role: "sender" | "receiver"): void {
    const sessionId = getSessionId();
    if (!sessionId) {
      console.warn("[signaling] No active session");
      return;
    }
    registerPeer(peerId, { sessionId, role });
  }

  unregisterPeer(peerId: string): void {
    unregisterPeer(peerId);
  }

  disconnectPeer(peerId: string): void {
    disconnectPeer(peerId);
    this.send({ type: "disconnect-peer", sessionId: getSessionId(), peerId });
  }

  getPairingCode(): string | null {
    return state.pairingCode;
  }
}

// Start the signaling manager
export function startSignaling(port: number): Promise<SignalingManager> {
  return new Promise((resolve, reject) => {
    const url = `ws://localhost:${port}`;
    const manager = new SignalingManager({
      url,
      onMessage: () => {},
      onConnected: () => {},
      onDisconnected: () => {},
      onPeerJoined: () => {},
      onPeerLeft: () => {},
    });
    resolve(manager);
  });
}

// Monitor signaling status changes
export function onSignalingStatusChange(
  getStatus: () => { connected: boolean },
  callback: (connected: boolean) => void
): () => void {
  let lastConnected = getStatus().connected;
  const interval = setInterval(() => {
    const current = getStatus().connected;
    if (current !== lastConnected) {
      lastConnected = current;
      callback(current);
    }
  }, 1000);

  return () => clearInterval(interval);
}