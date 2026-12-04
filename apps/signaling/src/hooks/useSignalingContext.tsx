export interface SignalingOptions {
  useIPC?: boolean;
  defaultIpcPath?: string;
}

const DEFAULT_IPC_PATH = "/var/run/ndisignaling.sock";
const DEFAULT_SIGNALING_OPTIONS: SignalingOptions = {
  useIPC: true,
  defaultIpcPath: DEFAULT_IPC_PATH,
};

export function useSignalingContext(options: SignalingOptions = {}) {
  const merged = { ...DEFAULT_SIGNALING_OPTIONS, ...options };
  return merged;
}

export function useSignalingContextHook() {
  throw new Error("useSignalingContextHook is not wired yet");
}
