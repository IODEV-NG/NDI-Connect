import { useCallback, useEffect, useRef, useState } from 'react';

type FacingMode = 'user' | 'environment';

export function useCamera() {
  const [localTrack, setLocalTrack] = useState<MediaStreamTrack | null>(null);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [facingMode, setFacingMode] = useState<FacingMode>('user');
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null);
  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [supportedConstraints, setSupportedConstraints] = useState<MediaTrackSupportedConstraints>({} as MediaTrackSupportedConstraints);
  const [isCameraActive, setIsCameraActive] = useState(false);
  const [isLoading, setIsLoading] = useState(false);

  const localStreamRef = useRef<MediaStream | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  const startRef = useRef<(() => Promise<MediaStream | null>) | null>(null);
  const stopRef = useRef<(() => void) | null>(null);
  const switchCameraRef = useRef<((facingMode?: FacingMode) => Promise<void>) | null>(null);
  const switchToDeviceRef = useRef<((deviceId: string) => void) | null>(null);
  const updateConstraintsRef = useRef<((constraints: Partial<MediaStreamConstraints>) => void) | null>(null);
  const applyConstraintsRef = useRef<((constraints: MediaTrackConstraints) => void) | null>(null);
  const enumerateDevicesRef = useRef<(() => Promise<void>) | null>(null);
  const isCameraActiveRef = useRef<(() => boolean) | null>(null);
  const isCameraLoadingRef = useRef<(() => boolean) | null>(null);
  const getCameraErrorRef = useRef<(() => string | null) | null>(null);
  const clearCameraErrorRef = useRef<(() => void) | null>(null);

  const start = useCallback(async (deviceId?: string, mode?: FacingMode): Promise<MediaStream | null> => {
    if (localStreamRef.current?.active) {
      return localStreamRef.current;
    }

    setIsLoading(true);
    return new Promise((resolve, reject) => {
      const constraints: MediaStreamConstraints = {
        video: {
          deviceId: deviceId ? { exact: deviceId } : undefined,
          facingMode: mode ?? 'user',
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 30 },
        },
        audio: false,
      };
      navigator.mediaDevices
        .getUserMedia(constraints)
        .then((stream) => {
          localStreamRef.current = stream;
          setLocalStream(stream);
          setLocalTrack(stream.getVideoTracks()[0] ?? null);
          setIsCameraActive(true);
          setIsLoading(false);
          resolve(stream);
        })
        .catch((error: unknown) => {
          setIsLoading(false);
          reject(error);
        });
    });
  }, []);

  const stop = useCallback(() => {
    localStreamRef.current?.getTracks().forEach((track) => track.stop());
    localStreamRef.current = null;
    setLocalStream(null);
    setLocalTrack(null);
    setIsCameraActive(false);
  }, []);

  const switchCamera = useCallback(async (mode?: FacingMode): Promise<void> => {
    const nextMode: FacingMode = mode ?? (facingMode === 'user' ? 'environment' : 'user');
    setFacingMode(nextMode);
    stop();
    await start(undefined, nextMode).catch(() => {});
  }, [facingMode, stop, start]);

  const switchToDevice = useCallback((deviceId: string) => {
    setSelectedDeviceId(deviceId);
    stop();
    start(deviceId, facingMode).catch(() => {});
  }, [stop, start, facingMode]);

  const enumerateDevices = useCallback(async () => {
    const devices = await navigator.mediaDevices.enumerateDevices();
    setVideoDevices(devices.filter((device) => device.kind === 'videoinput'));
    const supported = await navigator.mediaDevices.getSupportedConstraints();
    setSupportedConstraints(supported);
  }, []);

  const updateConstraints = useCallback((constraints: Partial<MediaStreamConstraints>) => {
    const nextVideo: MediaTrackConstraints = typeof constraints.video === 'object' ? constraints.video : {};
    const merged: MediaStreamConstraints = {
      video: {
        ...nextVideo,
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 30 },
      },
      audio: false,
    };

    const track = localStreamRef.current?.getVideoTracks()[0];
    if (!track || typeof merged.video !== 'object') return;
    track.applyConstraints(merged.video).catch(() => {});
  }, []);

  const applyConstraints = useCallback((constraints: MediaTrackConstraints) => {
    const track = localStreamRef.current?.getVideoTracks()[0];
    if (!track) return;
    track.applyConstraints(constraints).catch(() => {});
  }, []);

  useEffect(() => {
    enumerateDevices().catch(() => {});

    const handleDeviceChange = () => {
      enumerateDevices().catch(() => {});
    };

    navigator.mediaDevices.addEventListener('devicechange', handleDeviceChange);
    return () => {
      navigator.mediaDevices.removeEventListener('devicechange', handleDeviceChange);
    };
  }, [enumerateDevices]);

  useEffect(() => {
    cleanupRef.current = () => {
      stop();
    };

    return cleanupRef.current;
  }, [stop]);

  startRef.current = start;
  stopRef.current = stop;
  switchCameraRef.current = switchCamera;
  switchToDeviceRef.current = switchToDevice;
  updateConstraintsRef.current = updateConstraints;
  applyConstraintsRef.current = applyConstraints;
  enumerateDevicesRef.current = enumerateDevices;
  isCameraActiveRef.current = () => isCameraActive;
  isCameraLoadingRef.current = () => isLoading;
  getCameraErrorRef.current = () => null;
  clearCameraErrorRef.current = () => {};

  return {
    localStream,
    localTrack,
    localStreamRef,
    facingMode,
    selectedDeviceId,
    videoDevices,
    supportedConstraints,
    isCameraActive,
    isLoading,
    start,
    stop,
    switchCamera,
    switchToDevice,
    enumerateDevices,
    updateConstraints,
    applyConstraints,
    cleanup: cleanupRef.current,
    startRef,
    stopRef,
    switchCameraRef,
    switchToDeviceRef,
    updateConstraintsRef,
    applyConstraintsRef,
    enumerateDevicesRef,
    isCameraActiveRef,
    isCameraLoadingRef,
    getCameraErrorRef,
    clearCameraErrorRef,
    deviceId: selectedDeviceId,
    deviceLabel: null,
    isCurrentDevice: false,
  };
}
