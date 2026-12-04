import {
  createContext,
  useContext,
  useState,
  useCallback,
  useEffect,
  useRef,
  type ReactNode,
} from 'react';

declare global {
  interface Navigator {
    readonly connection?: NavigatorConnection;
  }

  interface NavigatorConnection extends EventTarget {
    readonly downlink?: number;
    readonly effectiveType?: 'slow-2g' | '2g' | '3g' | '4g';
    readonly rtt?: number;
    readonly saveData?: boolean;
  }
}

export interface QualityMonitorProviderProps {
  children: ReactNode;
}

export interface QualityStats {
  timestamp: number;
  packetLoss: number;
  jitter: number;
  rtt: number;
  bytesReceived: number;
  bytesSent: number;
  framesReceived: number;
  framesSent: number;
  frameHeight: number;
  frameWidth: number;
  frameRate: number;
  frameWidthActual: number;
  frameHeightActual: number;
  frameRateActual: number;
  quality: number;
  degradation: number;
  lastPacketReceived: number;
  lastPacketSent: number;
  packetsReceived: number;
  packetsSent: number;
  packetsLost: number;
  packetsDiscarded: number;
  packetsRetransmitted: number;
  packetsReordered: number;
  packetsDuplicate: number;
  totalFramesReceived: number;
  totalFramesSent: number;
  totalBytesReceived: number;
  totalBytesSent: number;
  totalPacketsReceived: number;
  totalPacketsSent: number;
  totalPacketsLost: number;
  totalPacketsRetransmitted: number;
  totalPacketsDiscarded: number;
  totalPacketsReordered: number;
  totalPacketsDuplicate: number;
  totalFramesDropped: number;
  totalFramesCorrupted: number;
  totalFramesDecoded: number;
  totalFramesEncoded: number;
  totalFramesRendered: number;
  totalFramesDroppedByDecoding: number;
  totalFramesDroppedByRenderer: number;
  totalFramesDroppedByCapture: number;
  totalFramesDroppedByMuxer: number;
  totalFramesDroppedByDemuxer: number;
  totalFramesDroppedByRendererAdmission: number;
  totalFramesDroppedByDecoder: number;
  totalFramesDroppedByCaptureTimeout: number;
  totalFramesDroppedByRendererTimeout: number;
  totalFramesDroppedByCaptureTooHigh: number;
  totalFramesDroppedByRendererTooHigh: number;
}

interface QualityMonitorContextValue {
  stats: QualityStats;
  lastError: string | null;
  setPeerId: (peerId: string) => void;
  updateStats: (stats: Partial<QualityStats>) => void;
  resetStats: () => void;
  getQuality: () => number;
  getPacketLoss: () => number;
  getJitter: () => number;
  getRtt: () => number;
  isHealthy: () => boolean;
  onQualityChange: (callback: (quality: number) => void) => () => void;
  onPacketLossChange: (callback: (packetLoss: number) => void) => () => void;
  onJitterChange: (callback: (jitter: number) => void) => () => void;
  onRttChange: (callback: (rtt: number) => void) => () => void;
  onDegradationChange: (callback: (degradation: number) => void) => () => void;
}

const QualityMonitorContext = createContext<QualityMonitorContextValue | null>(null);

const initialStats: QualityStats = {
  timestamp: Date.now(),
  packetLoss: 0,
  jitter: 0,
  rtt: 0,
  bytesReceived: 0,
  bytesSent: 0,
  framesReceived: 0,
  framesSent: 0,
  frameHeight: 0,
  frameWidth: 0,
  frameRate: 0,
  frameWidthActual: 0,
  frameHeightActual: 0,
  frameRateActual: 0,
  quality: 100,
  degradation: 0,
  lastPacketReceived: 0,
  lastPacketSent: 0,
  packetsReceived: 0,
  packetsSent: 0,
  packetsLost: 0,
  packetsDiscarded: 0,
  packetsRetransmitted: 0,
  packetsReordered: 0,
  packetsDuplicate: 0,
  totalFramesReceived: 0,
  totalFramesSent: 0,
  totalBytesReceived: 0,
  totalBytesSent: 0,
  totalPacketsReceived: 0,
  totalPacketsSent: 0,
  totalPacketsLost: 0,
  totalPacketsRetransmitted: 0,
  totalPacketsDiscarded: 0,
  totalPacketsReordered: 0,
  totalPacketsDuplicate: 0,
  totalFramesDropped: 0,
  totalFramesCorrupted: 0,
  totalFramesDecoded: 0,
  totalFramesEncoded: 0,
  totalFramesRendered: 0,
  totalFramesDroppedByDecoding: 0,
  totalFramesDroppedByRenderer: 0,
  totalFramesDroppedByCapture: 0,
  totalFramesDroppedByMuxer: 0,
  totalFramesDroppedByDemuxer: 0,
  totalFramesDroppedByRendererAdmission: 0,
  totalFramesDroppedByDecoder: 0,
  totalFramesDroppedByCaptureTimeout: 0,
  totalFramesDroppedByRendererTimeout: 0,
  totalFramesDroppedByCaptureTooHigh: 0,
  totalFramesDroppedByRendererTooHigh: 0,
};

export function QualityMonitorProvider({ children }: QualityMonitorProviderProps) {
  const [stats, setStats] = useState<QualityStats>(initialStats);
  const [lastError, setLastError] = useState<string | null>(null);
  const peerIdRef = useRef<string | null>(null);
  const qualityCallbackRef = useRef<((quality: number) => void) | null>(null);
  const packetLossCallbackRef = useRef<((packetLoss: number) => void) | null>(null);
  const jitterCallbackRef = useRef<((jitter: number) => void) | null>(null);
  const rttCallbackRef = useRef<((rtt: number) => void) | null>(null);
  const degradationCallbackRef = useRef<((degradation: number) => void) | null>(null);

  const updateStats = useCallback((partial: Partial<QualityStats>) => {
    setStats((prev) => ({
      ...prev,
      ...partial,
      timestamp: Date.now(),
    }));
  }, []);

  const setPeerId = useCallback((peerId: string) => {
    peerIdRef.current = peerId;
  }, []);

  const resetStats = useCallback(() => {
    setStats(initialStats);
    setLastError(null);
  }, []);

  const getQuality = useCallback(() => {
    return stats.quality;
  }, [stats.quality]);

  const getPacketLoss = useCallback(() => {
    return stats.packetLoss;
  }, [stats.packetLoss]);

  const getJitter = useCallback(() => {
    return stats.jitter;
  }, [stats.jitter]);

  const getRtt = useCallback(() => {
    return stats.rtt;
  }, [stats.rtt]);

  const isHealthy = useCallback(() => {
    return stats.packetLoss < 0.05 && stats.jitter < 50 && stats.rtt < 500;
  }, [stats.packetLoss, stats.jitter, stats.rtt]);

  const onQualityChange = useCallback(
    (callback: (quality: number) => void) => {
      qualityCallbackRef.current = callback;
      return () => {
        if (qualityCallbackRef.current === callback) {
          qualityCallbackRef.current = null;
        }
      };
    },
    []
  );

  const onPacketLossChange = useCallback(
    (callback: (packetLoss: number) => void) => {
      packetLossCallbackRef.current = callback;
      return () => {
        if (packetLossCallbackRef.current === callback) {
          packetLossCallbackRef.current = null;
        }
      };
    },
    []
  );

  const onJitterChange = useCallback(
    (callback: (jitter: number) => void) => {
      jitterCallbackRef.current = callback;
      return () => {
        if (jitterCallbackRef.current === callback) {
          jitterCallbackRef.current = null;
        }
      };
    },
    []
  );

  const onRttChange = useCallback(
    (callback: (rtt: number) => void) => {
      rttCallbackRef.current = callback;
      return () => {
        if (rttCallbackRef.current === callback) {
          rttCallbackRef.current = null;
        }
      };
    },
    []
  );

  const onDegradationChange = useCallback(
    (callback: (degradation: number) => void) => {
      degradationCallbackRef.current = callback;
      return () => {
        if (degradationCallbackRef.current === callback) {
          degradationCallbackRef.current = null;
        }
      };
    },
    []
  );

  useEffect(() => {
    if (stats.packetLoss !== 0 && qualityCallbackRef.current) {
      qualityCallbackRef.current(stats.quality);
    }
    if (stats.packetLoss !== 0 && packetLossCallbackRef.current) {
      packetLossCallbackRef.current(stats.packetLoss);
    }
    if (stats.jitter !== 0 && jitterCallbackRef.current) {
      jitterCallbackRef.current(stats.jitter);
    }
    if (stats.rtt !== 0 && rttCallbackRef.current) {
      rttCallbackRef.current(stats.rtt);
    }
    if (stats.degradation !== 0 && degradationCallbackRef.current) {
      degradationCallbackRef.current(stats.degradation);
    }
  }, [stats]);

  useEffect(() => {
    const connection = navigator.connection;
    if (!connection) {
      return;
    }

    const reportConnectionQuality = (): void => {
      setStats((prev) => ({
        ...prev,
        degradation: (connection.downlink ?? 0) * 10,
      }));
    };

    reportConnectionQuality();
    connection.addEventListener('change', reportConnectionQuality);
    return () => {
      connection.removeEventListener('change', reportConnectionQuality);
    };
  }, []);

  return (
    <QualityMonitorContext.Provider
      value={{
        stats,
        lastError,
        setPeerId,
        updateStats,
        resetStats,
        getQuality,
        getPacketLoss,
        getJitter,
        getRtt,
        isHealthy,
        onQualityChange,
        onPacketLossChange,
        onJitterChange,
        onRttChange,
        onDegradationChange,
      }}
    >
      {children}
    </QualityMonitorContext.Provider>
  );
}

export function useQualityMonitor(): QualityMonitorContextValue {
  const context = useContext(QualityMonitorContext);
  if (!context) {
    throw new Error('useQualityMonitor must be used within a QualityMonitorProvider');
  }
  return context;
}

export { QualityMonitorContext };
