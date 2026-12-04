import { useEffect, useRef } from "react";

interface VideoSurfaceProps {
  stream: MediaStream | null;
  className?: string;
}

/** Binds a MediaStream to a muted <video>. The stream is owned by the registry. */
export function VideoSurface({ stream, className }: VideoSurfaceProps) {
  const ref = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    video.srcObject = stream;
    if (stream) {
      video.play().catch(() => {
        // Autoplay is permitted in Electron; a rejection only means "not yet".
      });
    }
    return () => {
      video.srcObject = null;
    };
  }, [stream]);

  return <video ref={ref} className={className ?? "video"} autoPlay playsInline muted />;
}
