import React, { createContext, useContext, useState, useCallback, useEffect, useRef } from "react";

interface StreamManagerState {
  isStreaming: boolean;
  startTime: number | null;
  endTime: number | null;
  duration: number;
  bitrateHistory: number[];
  fpsHistory: number[];
}

interface StreamManagerContextValue {
  state: StreamManagerState;
  startStreaming: () => void;
  stopStreaming: () => void;
  recordBitrate: (bitrate: number) => void;
  recordFps: (fps: number) => void;
}

const StreamManagerContext = createContext<StreamManagerContextValue | null>(null);

export function StreamManagerProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<StreamManagerState>({
    isStreaming: false,
    startTime: null,
    endTime: null,
    duration: 0,
    bitrateHistory: [],
    fpsHistory: [],
  });

  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const startStreaming = useCallback(() => {
    setState((prev) => ({
      ...prev,
      isStreaming: true,
      startTime: Date.now(),
      endTime: null,
      duration: 0,
    }));

    if (timerRef.current) {
      clearInterval(timerRef.current);
    }

    timerRef.current = setInterval(() => {
      setState((prev) => {
        if (!prev.startTime) return prev;
        const duration = Math.floor((Date.now() - prev.startTime) / 1000);
        return { ...prev, duration };
      });
    }, 1000);
  }, []);

  const stopStreaming = useCallback(() => {
    setState((prev) => ({
      ...prev,
      isStreaming: false,
      endTime: Date.now(),
    }));

    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const recordBitrate = useCallback((bitrate: number) => {
    setState((prev) => {
      const history = [...prev.bitrateHistory, bitrate].slice(-100);
      return { ...prev, bitrateHistory: history };
    });
  }, []);

  const recordFps = useCallback((fps: number) => {
    setState((prev) => {
      const history = [...prev.fpsHistory, fps].slice(-100);
      return { ...prev, fpsHistory: history };
    });
  }, []);

  useEffect(() => {
    return () => {
      if (timerRef.current) {
        clearInterval(timerRef.current);
      }
    };
  }, []);

  return (
    <StreamManagerContext.Provider value={{ state, startStreaming, stopStreaming, recordBitrate, recordFps }}>
      {children}
    </StreamManagerContext.Provider>
  );
}

export function useStreamManager() {
  const context = useContext(StreamManagerContext);
  if (!context) {
    throw new Error("useStreamManager must be used within StreamManagerProvider");
  }
  return context;
}