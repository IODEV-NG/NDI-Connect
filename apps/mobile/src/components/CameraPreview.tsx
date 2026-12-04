import { type ReactNode } from 'react';
import './CameraPreview.css';

interface CameraPreviewProps {
  stream: MediaStream | null;
}

export function CameraPreview({ stream }: CameraPreviewProps): ReactNode {
  return (
    <div className="camera-preview-container">
      {stream ? (
        <video
          autoPlay
          playsInline
          muted
          key={stream.id}
          className="camera-preview"
        />
      ) : (
        <div className="camera-placeholder">
          <div className="camera-icon" />
          <p>Camera preview</p>
        </div>
      )}
    </div>
  );
}
