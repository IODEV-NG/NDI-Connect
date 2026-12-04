import {
  createContext,
  useContext,
  useState,
  useCallback,
  useEffect,
  useRef,
  type ReactNode,
} from 'react';

export interface CameraControllerProviderProps {
  children: ReactNode;
}

export interface CameraControllerState {
  localStream: MediaStream | null;
  facingMode: 'user' | 'environment';
  videoDevices: MediaDeviceInfo[];
  selectedDeviceId: string | null;
  supportedConstraints: MediaTrackSupportedConstraints;
  capabilities: MediaTrackCapabilities | null;
  isLoading: boolean;
  error: string | null;
  lastError: string | null;
  constraints: MediaStreamConstraints;
  appliedConstraints: MediaTrackConstraints | null;
  deviceChangeCount: number;
  streamChangeCount: number;
  facingModeChangeCount: number;
  capabilitiesChangeCount: number;
}

interface CameraControllerContextValue {
  state: CameraControllerState;
  startCamera: (options?: { deviceId?: string; facingMode?: 'user' | 'environment' }) => Promise<MediaStream | null>;
  stopCamera: () => void;
  switchCamera: (facingMode?: 'user' | 'environment') => Promise<void>;
  switchToDevice: (deviceId: string) => Promise<void>;
  updateConstraints: (constraints: Partial<MediaStreamConstraints>) => void;
  applyConstraints: (constraints: MediaTrackConstraints) => Promise<void>;
  enumerateDevices: () => Promise<void>;
  getDeviceById: (deviceId: string) => MediaDeviceInfo | null;
  isCameraActive: () => boolean;
  isCameraLoading: () => boolean;
  getCameraError: () => string | null;
  clearCameraError: () => void;
  onDeviceChange: (callback: () => void) => () => void;
  onStreamChange: (callback: (stream: MediaStream | null) => void) => () => void;
  onFacingModeChange: (callback: (facingMode: 'user' | 'environment') => void) => () => void;
  onCapabilitiesChange: (callback: (capabilities: MediaTrackCapabilities) => void) => () => void;
}

const initialState: CameraControllerState = {
  localStream: null,
  facingMode: 'user',
  videoDevices: [],
  selectedDeviceId: null,
  supportedConstraints: {} as MediaTrackSupportedConstraints,
  capabilities: null,
  isLoading: false,
  error: null,
  lastError: null,
  constraints: {
    video: {
      width: { ideal: 1280, min: 640, max: 1920 },
      height: { ideal: 720, min: 480, max: 1080 },
      frameRate: { ideal: 30, min: 15, max: 60 },
      facingMode: 'user',
    },
    audio: false,
  },
  appliedConstraints: null,
  deviceChangeCount: 0,
  streamChangeCount: 0,
  facingModeChangeCount: 0,
  capabilitiesChangeCount: 0,
};

const CameraControllerContext = createContext<CameraControllerContextValue | null>(null);

export function CameraControllerProvider({ children }: CameraControllerProviderProps) {
  const [state, setState] = useState<CameraControllerState>(initialState);
  const streamRef = useRef<MediaStream | null>(null);
  const deviceChangeCallbackRef = useRef<(() => void) | null>(null);
  const streamChangeCallbackRef = useRef<((stream: MediaStream | null) => void) | null>(null);
  const facingModeChangeCallbackRef = useRef<((facingMode: 'user' | 'environment') => void) | null>(null);
  const capabilitiesChangeCallbackRef = useRef<((capabilities: MediaTrackCapabilities) => void) | null>(null);

  const enumerateDevices = useCallback(async () => {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const videoDevices = devices.filter((d) => d.kind === 'videoinput');

      setState((prev) => ({
        ...prev,
        videoDevices,
        deviceChangeCount: prev.deviceChangeCount + 1,
      }));

      if (videoDevices.length > 0 && !state.selectedDeviceId) {
        setState((prev) => ({
          ...prev,
          selectedDeviceId: videoDevices[0].deviceId,
        }));
      }

      deviceChangeCallbackRef.current?.();
    } catch (error) {
      console.warn('Failed to enumerate devices:', error);
    }
  }, [state.selectedDeviceId]);

  const applyConstraints = useCallback(async (constraints: MediaTrackConstraints) => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) {
      throw new Error('No video track available');
    }

    try {
      await track.applyConstraints(constraints);
      const capabilities = track.getCapabilities();
      setState((prev) => ({
        ...prev,
        appliedConstraints: constraints,
        capabilities,
        capabilitiesChangeCount: prev.capabilitiesChangeCount + 1,
      }));
      capabilitiesChangeCallbackRef.current?.(capabilities);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to apply constraints';
      setState((prev) => ({
        ...prev,
        error: message,
        lastError: message,
      }));
      throw error;
    }
  }, []);

  const updateConstraints = useCallback((constraints: Partial<MediaStreamConstraints>) => {
    setState((prev) => {
      const prevVideo: MediaTrackConstraints =
        typeof prev.constraints.video === 'object' ? prev.constraints.video : {};
      const nextVideo: MediaTrackConstraints =
        typeof constraints.video === 'object' ? constraints.video : {};
      const newConstraints: MediaStreamConstraints = {
        ...prev.constraints,
        ...constraints,
        video: { ...prevVideo, ...nextVideo },
      };

      return { ...prev, constraints: newConstraints };
    });
  }, []);

  const startCamera = useCallback(
    async (options?: { deviceId?: string; facingMode?: 'user' | 'environment' }): Promise<MediaStream | null> => {
      if (streamRef.current?.active) {
        return streamRef.current;
      }

      setState((prev) => ({ ...prev, isLoading: true, error: null }));

      try {
        const deviceId = options?.deviceId ?? state.selectedDeviceId;
        const facingMode = options?.facingMode ?? state.facingMode;

        const videoConstraints: MediaTrackConstraints & { deviceId?: { exact: string }; facingMode?: 'user' | 'environment' } = {
          width: { ideal: 1280, min: 640, max: 1920 },
          height: { ideal: 720, min: 480, max: 1080 },
          frameRate: { ideal: 30, min: 15, max: 60 },
          facingMode,
        };

        if (deviceId) {
          videoConstraints.deviceId = { exact: deviceId };
        }

        const stream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
          audio: false,
        });

        streamRef.current = stream;

        if (deviceId) {
          setState((prev) => ({
            ...prev,
            selectedDeviceId: deviceId,
          }));
        }

        setState((prev) => ({
          ...prev,
          localStream: stream,
          isLoading: false,
          streamChangeCount: prev.streamChangeCount + 1,
        }));

        streamChangeCallbackRef.current?.(stream);

        return stream;
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Failed to start camera';
        setState((prev) => ({
          ...prev,
          isLoading: false,
          error: message,
          lastError: message,
        }));
        throw error;
      }
    },
    [state.selectedDeviceId, state.facingMode]
  );

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }

    setState((prev) => ({
      ...prev,
      localStream: null,
      isLoading: false,
      streamChangeCount: prev.streamChangeCount + 1,
    }));

    streamChangeCallbackRef.current?.(null);
  }, []);

  const switchCamera = useCallback(
    async (facingMode?: 'user' | 'environment'): Promise<void> => {
      const newFacingMode: 'user' | 'environment' =
        facingMode ?? (state.facingMode === 'user' ? 'environment' : 'user');

      setState((prev) => ({
        ...prev,
        facingMode: newFacingMode,
        facingModeChangeCount: prev.facingModeChangeCount + 1,
      }));

      facingModeChangeCallbackRef.current?.(newFacingMode);

      if (streamRef.current) {
        stopCamera();
        setState((prev) => ({ ...prev, error: null }));
        await startCamera({ facingMode: newFacingMode });
      }
    },
    [state.facingMode, startCamera, stopCamera]
  );

  const switchToDevice = useCallback(
    async (deviceId: string): Promise<void> => {
      setState((prev) => ({ ...prev, selectedDeviceId: deviceId, error: null }));

      if (streamRef.current) {
        stopCamera();
        setState((prev) => ({ ...prev, error: null }));
        await startCamera({ deviceId });
      }
    },
    [startCamera, stopCamera]
  );

  const getDeviceById = useCallback(
    (deviceId: string): MediaDeviceInfo | null => {
      return state.videoDevices.find((d) => d.deviceId === deviceId) ?? null;
    },
    [state.videoDevices]
  );

  const isCameraActive = useCallback(() => {
    return streamRef.current?.active ?? false;
  }, []);

  const isCameraLoading = useCallback(() => {
    return state.isLoading;
  }, [state.isLoading]);

  const getCameraError = useCallback(() => {
    return state.error;
  }, [state.error]);

  const clearCameraError = useCallback(() => {
    setState((prev) => ({ ...prev, error: null }));
  }, []);

  const onDeviceChange = useCallback(
    (callback: () => void) => {
      deviceChangeCallbackRef.current = callback;
      return () => {
        if (deviceChangeCallbackRef.current === callback) {
          deviceChangeCallbackRef.current = null;
        }
      };
    },
    []
  );

  const onStreamChange = useCallback(
    (callback: (stream: MediaStream | null) => void) => {
      streamChangeCallbackRef.current = callback;
      return () => {
        if (streamChangeCallbackRef.current === callback) {
          streamChangeCallbackRef.current = null;
        }
      };
    },
    []
  );

  const onFacingModeChange = useCallback(
    (callback: (facingMode: 'user' | 'environment') => void) => {
      facingModeChangeCallbackRef.current = callback;
      return () => {
        if (facingModeChangeCallbackRef.current === callback) {
          facingModeChangeCallbackRef.current = null;
        }
      };
    },
    []
  );

  const onCapabilitiesChange = useCallback(
    (callback: (capabilities: MediaTrackCapabilities) => void) => {
      capabilitiesChangeCallbackRef.current = callback;
      return () => {
        if (capabilitiesChangeCallbackRef.current === callback) {
          capabilitiesChangeCallbackRef.current = null;
        }
      };
    },
    []
  );

  useEffect(() => {
    enumerateDevices();

    const handleDeviceChange = () => {
      enumerateDevices();
    };

    navigator.mediaDevices.addEventListener('devicechange', handleDeviceChange);

    return () => {
      navigator.mediaDevices.removeEventListener('devicechange', handleDeviceChange);
    };
  }, [enumerateDevices]);

  return (
    <CameraControllerContext.Provider
      value={{
        state,
        startCamera,
        stopCamera,
        switchCamera,
        switchToDevice,
        updateConstraints,
        applyConstraints,
        enumerateDevices,
        getDeviceById,
        isCameraActive,
        isCameraLoading,
        getCameraError,
        clearCameraError,
        onDeviceChange,
        onStreamChange,
        onFacingModeChange,
        onCapabilitiesChange,
      }}
    >
      {children}
    </CameraControllerContext.Provider>
  );
}

export function useCameraController(): CameraControllerContextValue {
  const context = useContext(CameraControllerContext);
  if (!context) {
    throw new Error('useCameraController must be used within a CameraControllerProvider');
  }
  return context;
}

export { CameraControllerContext };
