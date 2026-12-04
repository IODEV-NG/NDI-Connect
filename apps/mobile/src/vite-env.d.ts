/// <reference types="vite/client" />

interface ImportMetaEnv {
  /**
   * WebSocket URL of the signaling server, e.g. ws://192.168.1.20:8787/signaling.
   * When unset, the app derives it from the page host (see SignalingClientProvider).
   */
  readonly VITE_SIGNALING_URL?: string;
  /**
   * Optional ICE server override as a JSON array, e.g.
   * [{"urls":"stun:stun.example.com:19302"}]. When unset the app reads the
   * desktop's /ice-config endpoint.
   */
  readonly VITE_ICE_SERVERS?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
