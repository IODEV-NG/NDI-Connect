import { type ReactNode } from 'react';
import './VideoStats.css';

interface VideoStatsProps {
  bitrate?: number;
  fps?: number;
  packetLoss?: number;
  rtt?: number;
  resolution?: string;
  droppedFrames?: number;
}

export function VideoStats({
  bitrate = 0,
  fps = 0,
  packetLoss = 0,
  rtt = 0,
  resolution = '1280x720',
  droppedFrames = 0,
}: VideoStatsProps): ReactNode {
  const formatBitrate = (bps: number) => {
    if (bps >= 1000000) return `${(bps / 1000000).toFixed(1)} Mbps`;
    if (bps >= 1000) return `${(bps / 1000).toFixed(0)} Kbps`;
    return `${bps} bps`;
  };

  const isHealthGood = () => {
    return (
      fps >= 25 &&
      bitrate >= 1000000 &&
      packetLoss < 1 &&
      rtt < 100
    );
  };

  const isHealthWarning = () => {
    return (
      fps >= 15 &&
      bitrate >= 500000 &&
      packetLoss < 5 &&
      rtt < 250
    );
  };

  const healthClass = isHealthGood()
    ? 'video-stats--healthy'
    : isHealthWarning()
      ? 'video-stats--warning'
      : 'video-stats--critical';

  return (
    <div className={`video-stats ${healthClass}`}>
      <div className="video-stats__row">
        <span className="video-stats__label">Bitrate</span>
        <span className="video-stats__value">{formatBitrate(bitrate)}</span>
      </div>
      <div className="video-stats__row">
        <span className="video-stats__label">FPS</span>
        <span className="video-stats__value">{fps.toFixed(0)}</span>
      </div>
      <div className="video-stats__row">
        <span className="video-stats__label">Packet Loss</span>
        <span className="video-stats__value">{packetLoss.toFixed(1)}%</span>
      </div>
      <div className="video-stats__row">
        <span className="video-stats__label">RTT</span>
        <span className="video-stats__value">{rtt.toFixed(0)} ms</span>
      </div>
      <div className="video-stats__row">
        <span className="video-stats__label">Resolution</span>
        <span className="video-stats__value">{resolution}</span>
      </div>
      {droppedFrames > 0 && (
        <div className="video-stats__row">
          <span className="video-stats__label">Dropped</span>
          <span className="video-stats__value">{droppedFrames}</span>
        </div>
      )}
    </div>
  );
}
