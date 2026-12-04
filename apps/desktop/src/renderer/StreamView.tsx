import { useEffect, useRef, useState } from "react";

export interface VideoStats {
  width: number;
  height: number;
  frames: number;
  readyState: number;
}

interface StreamViewProps {
  stream: MediaStream | null;
  connectionState: RTCPeerConnectionState | null;
  iceConnectionState: RTCIceConnectionState | null;
  error: string | null;
  onStats?: (stats: VideoStats) => void;
}

export function StreamView({
  stream,
  connectionState,
  iceConnectionState,
  error,
  onStats,
}: StreamViewProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [stats, setStats] = useState<VideoStats>({ width: 0, height: 0, frames: 0, readyState: 0 });

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    video.srcObject = stream;
    if (stream) {
      video.play().catch(() => {
        // Autoplay is allowed in Electron; a rejection only means no gesture yet.
      });
    }

    return () => {
      video.srcObject = null;
    };
  }, [stream]);

  useEffect(() => {
    if (!stream) return;

    const timer = setInterval(() => {
      const video = videoRef.current;
      if (!video) return;
      const quality = video.getVideoPlaybackQuality?.();
      const next = {
        width: video.videoWidth,
        height: video.videoHeight,
        frames: quality?.totalVideoFrames ?? 0,
        readyState: video.readyState,
      };
      setStats(next);
      onStats?.(next);
      // Renderer console is forwarded to the main process log, which is the
      // only frame-level evidence available without opening devtools.
      console.log(
        `[renderer] stream stats frames=${next.frames} size=${next.width}x${next.height} paused=${video.paused}`
      );
    }, 1000);

    return () => clearInterval(timer);
  }, [stream, onStats]);

  return (
    <section className="stream">
      <video ref={videoRef} autoPlay playsInline muted className="stream-video" />
      <div className="stream-meta">
        <span className="muted">connection: {connectionState ?? "new"}</span>
        <span className="muted">ice: {iceConnectionState ?? "new"}</span>
        <span className="muted">
          {stats.width}×{stats.height}
        </span>
        <span className="muted mono">frames: {stats.frames}</span>
      </div>
      {!stream && <p className="muted">Waiting for the mobile camera…</p>}
      {error && <p className="status status-error">{error}</p>}
    </section>
  );
}
