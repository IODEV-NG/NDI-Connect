import { useState, useRef, useEffect, useCallback } from 'react';
import { VideoStats } from '../components/VideoStats';
import { Watermark } from '../components/Watermark';
import { ConnectionStatus } from '../components/ConnectionStatus';
import './CameraScreen.css';

interface CameraScreenProps {
  onStopPairing: () => void;
  onStartTransmission: () => void;
  onStopTransmission: () => void;
  isTransmitting: boolean;
  isPaired: boolean;
  isConnected: boolean;
  status: string;
  error: string | null;
  stream: MediaStream | null;
  facingMode: 'user' | 'environment';
  videoDevices: MediaDeviceInfo[];
  hasActiveStream: boolean;
  isActive: boolean;
  selectedDeviceId: string | null;
  start: () => Promise<void>;
  stop: () => void;
  switchCamera: () => Promise<void>;
  switchToFront: () => void;
  switchToBack: () => void;
  setConstraints: (constraints: Partial<MediaStreamConstraints>) => void;
  enumerateDevices: () => Promise<void>;
}

const STATUS_TYPE: Record<string, 'idle' | 'pairing' | 'paired' | 'connecting' | 'connected' | 'sending' | 'error'> = {
  idle: 'idle',
  pairing: 'pairing',
  paired: 'paired',
  connecting: 'connecting',
  connected: 'connected',
  sending: 'sending',
  error: 'error',
};

export function CameraScreen({
  onStopPairing,
  onStartTransmission,
  onStopTransmission,
  isTransmitting,
  isPaired,
  isConnected,
  status,
  error,
  stream,
  facingMode,
  videoDevices,
  hasActiveStream,
  selectedDeviceId,
  start,
  stop,
  switchCamera,
  setConstraints,
  enumerateDevices,
}: CameraScreenProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [showCameraSelector, setShowCameraSelector] = useState(false);

  const statusType = STATUS_TYPE[status] ?? 'idle';

  useEffect(() => {
    const video = videoRef.current;
    if (video && stream) {
      video.srcObject = stream;
      video.play().catch(() => {
        // Autoplay may be blocked; user interaction should resolve this
      });
    }
  }, [stream]);

  useEffect(() => {
    const handleDeviceChange = async () => {
      await enumerateDevices();
    };

    navigator.mediaDevices.addEventListener('devicechange', handleDeviceChange);
    return () => {
      navigator.mediaDevices.removeEventListener('devicechange', handleDeviceChange);
    };
  }, [enumerateDevices]);

  const handleSwitchCamera = useCallback(async () => {
    await switchCamera();
  }, [switchCamera]);

  const handleSelectDevice = useCallback(
    async (deviceId: string) => {
      setConstraints({ video: { deviceId: { exact: deviceId } } });
      setShowCameraSelector(false);
    },
    [setConstraints]
  );

  const handleStopPairing = useCallback(() => {
    stop();
    onStopPairing();
  }, [stop, onStopPairing]);

  const renderDeviceSelector = () => {
    if (!showCameraSelector) return null;

    return (
      <div className="device-selector-overlay">
        <div className="device-selector">
          <h3>Select Camera</h3>
          <ul className="device-list">
            {videoDevices.map((device) => (
              <li key={device.deviceId}>
                <button
                  className={`device-item ${selectedDeviceId === device.deviceId ? 'device-item--selected' : ''}`}
                  onClick={() => handleSelectDevice(device.deviceId)}
                >
                  <span className="device-icon">
                    {device.label.toLowerCase().includes('back') ||
                    device.label.toLowerCase().includes('rear') ? (
                      <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M3 8l9 6 9-6M3 8v10a2 2 0 002 2h14a2 2 0 002-2V8" />
                      </svg>
                    ) : (
                      <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14" />
                        <path d="M3 8l9 6 9-6" />
                        <path d="M3 8v10a2 2 0 002 2h14a2 2 0 002-2V8" />
                      </svg>
                    )}
                  </span>
                  <span className="device-label">
                    {device.label || `Camera ${videoDevices.indexOf(device) + 1}`}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <button className="btn btn-secondary close-btn" onClick={() => setShowCameraSelector(false)}>
            Cancel
          </button>
        </div>
      </div>
    );
  };

  if (!stream || !hasActiveStream) {
    return (
      <div className="camera-screen">
        <div className="camera-preview-container camera-preview-container--loading">
          <div className="loading-spinner">
            <div className="spinner-ring" />
            <div className="spinner-ring" />
            <div className="spinner-ring" />
          </div>
        </div>
        <p className="loading-text">Starting camera...</p>

        {error && (
          <div className="error-banner">
            <p>{error}</p>
            <button className="btn-link" onClick={start}>
              Retry
            </button>
          </div>
        )}

        <div className="controls">
          <button className="btn btn-secondary" onClick={handleStopPairing}>
            Disconnect
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="camera-screen">
      <ConnectionStatus status={statusType} />

      <div className="camera-preview-container">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className="camera-preview"
          onClick={() => setShowCameraSelector(!showCameraSelector)}
        />

        <Watermark visible={isTransmitting} position="top-right" />

        {isTransmitting && <div className="live-badge">* LIVE</div>}

        <div className={`connection-indicator connection-indicator--${statusType}`}>
          <span className="connection-dot" />
          <span>{statusType === 'sending' ? 'Transmitting' : statusType}</span>
        </div>

        <div className="camera-label">
          <span>{facingMode === 'environment' ? 'Rear Camera' : 'Front Camera'}</span>
          <span className="device-name">
            {videoDevices.find((d) => d.deviceId === selectedDeviceId)?.label || ''}
          </span>
        </div>

        <button
          className="device-selector-trigger"
          onClick={() => setShowCameraSelector(!showCameraSelector)}
        >
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M3 8l9 6 9-6M3 8v10a2 2 0 002 2h14a2 2 0 002-2V8" />
          </svg>
          <span>Cameras</span>
        </button>

        {renderDeviceSelector()}
      </div>

      <div className="controls">
        <button
          className="btn btn-secondary"
          onClick={handleStopPairing}
          disabled={isTransmitting}
        >
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4M16 17l5-5-5-5M21 12H9" />
          </svg>
          Disconnect
        </button>

        <button
          className={`btn ${isTransmitting ? 'btn-danger' : 'btn-primary'}`}
          onClick={() => {
            if (isTransmitting) {
              onStopTransmission();
            } else {
              onStartTransmission();
            }
          }}
          disabled={!isConnected}
        >
          {isTransmitting ? (
            <>
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M18.364 5.636a9 9 0 11-12.728 0 9 9 0 0112.728 0z" />
                <path d="M12 9v4M12 17h.01" />
              </svg>
              Stop Transmission
            </>
          ) : (
            <>
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M3 8l9 6 9-6M3 8v10a2 2 0 002 2h14a2 2 0 002-2V8" />
              </svg>
              Start Transmission
            </>
          )}
        </button>

        <button
          className="btn btn-secondary camera-switch-btn"
          onClick={handleSwitchCamera}
          disabled={!isPaired && !isConnected}
        >
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M3 8l9 6 9-6M3 8v10a2 2 0 002 2h14a2 2 0 002-2V8" />
          </svg>
          <span>{facingMode === 'environment' ? 'Front' : 'Rear'}</span>
        </button>
      </div>

      <VideoStats />

      <div className="status-info">
        {isConnected && !isTransmitting && <p>Ready to transmit</p>}
        {isTransmitting && <p className="text-live">Transmitting live video</p>}
      </div>
    </div>
  );
}
