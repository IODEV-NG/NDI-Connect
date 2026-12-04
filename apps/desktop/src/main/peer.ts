// Peer identity helpers exposed to the renderer via preload.

let peerId: string | null = null;
let sessionId: string | null = null;
let desktopId: string | null = null;

export function getPeerId(): string | null {
  return peerId;
}

export function setPeerId(id: string): void {
  peerId = id;
}

export function getSessionId(): string | null {
  return sessionId;
}

export function setSessionId(id: string): void {
  sessionId = id;
}

export function getDesktopId(): string | null {
  return desktopId;
}

export function setDesktopId(id: string): void {
  desktopId = id;
}

export function initializePeerFromPreload() {
  const channel = "peer-identity";
  const handler = (_event: Electron.IpcRendererEvent, payload: { peerId: string; sessionId: string; desktopId: string }) => {
    setPeerId(payload.peerId);
    setSessionId(payload.sessionId);
    setDesktopId(payload.desktopId);
  };

  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}