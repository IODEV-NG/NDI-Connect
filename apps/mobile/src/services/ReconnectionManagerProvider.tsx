import {
  createContext,
  useContext,
  useState,
  useCallback,
  useRef,
  type ReactNode,
} from 'react';

export interface ReconnectionManagerProviderProps {
  children: ReactNode;
}

export interface ReconnectionState {
  isReconnecting: boolean;
  reconnectAttempt: number;
  maxReconnectAttempts: number;
  reconnectDelay: number;
  reconnectBackoff: boolean;
  reconnectMaxDelay: number;
  lastReconnectAttempt: number | null;
  lastReconnectSuccess: number | null;
  lastReconnectFailure: number | null;
  failedAttempts: number;
  totalReconnectTime: number;
  averageReconnectTime: number;
  reconnectionHistory: ReconnectionEvent[];
}

export interface ReconnectionEvent {
  timestamp: number;
  type: 'attempt' | 'success' | 'failure';
  attemptNumber: number;
  duration?: number;
  error?: string;
}

interface ReconnectionManagerContextValue {
  state: ReconnectionState;
  startReconnection: () => void;
  stopReconnection: () => void;
  reset: () => void;
  onReconnectionAttempt: () => void;
  onReconnectionSuccess: () => void;
  onReconnectionFailure: (error?: string) => void;
  setMaxReconnectAttempts: (max: number) => void;
  setReconnectDelay: (delay: number) => void;
  setReconnectBackoff: (backoff: boolean) => void;
  setReconnectMaxDelay: (maxDelay: number) => void;
  getAttemptCount: () => number;
  getIsReconnecting: () => boolean;
  getLastReconnectionTime: () => number | null;
  getAverageReconnectTime: () => number;
  getReconnectionHistory: () => ReconnectionEvent[];
  clearHistory: () => void;
  clearFailures: () => void;
}

const ReconnectionManagerContext = createContext<ReconnectionManagerContextValue | null>(null);

const initialState: ReconnectionState = {
  isReconnecting: false,
  reconnectAttempt: 0,
  maxReconnectAttempts: 5,
  reconnectDelay: 1000,
  reconnectBackoff: false,
  reconnectMaxDelay: 30000,
  lastReconnectAttempt: null,
  lastReconnectSuccess: null,
  lastReconnectFailure: null,
  failedAttempts: 0,
  totalReconnectTime: 0,
  averageReconnectTime: 0,
  reconnectionHistory: [],
};

export function ReconnectionManagerProvider({ children }: ReconnectionManagerProviderProps) {
  const [state, setState] = useState<ReconnectionState>(initialState);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const historyRef = useRef<ReconnectionEvent[]>([]);

  const updateState = useCallback((partial: Partial<ReconnectionState>) => {
    setState((prev) => ({ ...prev, ...partial }));
  }, []);

  const onReconnectionAttempt = useCallback(() => {
    setState((prev) => ({
      ...prev,
      lastReconnectAttempt: Date.now(),
      reconnectAttempt: prev.reconnectAttempt + 1,
    }));
  }, []);

  const onReconnectionSuccess = useCallback(() => {
    setState((prev) => ({
      ...prev,
      lastReconnectSuccess: Date.now(),
      reconnectAttempt: prev.reconnectAttempt + 1,
      failedAttempts: 0,
    }));
  }, []);

  const onReconnectionFailure = useCallback((error?: string) => {
    setState((prev) => ({
      ...prev,
      lastReconnectFailure: Date.now(),
      failedAttempts: prev.failedAttempts + 1,
    }));
    if (error !== undefined) {
      const failureEvent: ReconnectionEvent = {
        timestamp: Date.now(),
        type: 'failure',
        attemptNumber: state.reconnectAttempt,
        error,
      };
      historyRef.current = [...historyRef.current, failureEvent];
    }
  }, [state.reconnectAttempt]);

  const setMaxReconnectAttempts = useCallback((max: number) => {
    setState((prev) => ({ ...prev, maxReconnectAttempts: max }));
  }, []);

  const setReconnectDelay = useCallback((delay: number) => {
    setState((prev) => ({ ...prev, reconnectDelay: delay }));
  }, []);

  const setReconnectBackoff = useCallback((backoff: boolean) => {
    setState((prev) => ({ ...prev, reconnectBackoff: backoff }));
  }, []);

  const setReconnectMaxDelay = useCallback((maxDelay: number) => {
    setState((prev) => ({ ...prev, reconnectMaxDelay: maxDelay }));
  }, []);

  const getAttemptCount = useCallback(() => state.reconnectAttempt, [state.reconnectAttempt]);
  const getIsReconnecting = useCallback(() => state.isReconnecting, [state.isReconnecting]);
  const getLastReconnectionTime = useCallback(() => state.lastReconnectSuccess, [state.lastReconnectSuccess]);
  const getAverageReconnectTime = useCallback(() => state.averageReconnectTime, [state.averageReconnectTime]);
  const getReconnectionHistory = useCallback(() => historyRef.current, []);
  const clearHistory = useCallback(() => {
    historyRef.current = [];
  }, []);
  const clearFailures = useCallback(() => {
    setState((prev) => ({ ...prev, failedAttempts: 0 }));
  }, []);

  const startReconnection = useCallback(() => {
    if (state.isReconnecting || state.reconnectAttempt >= state.maxReconnectAttempts) {
      return;
    }

    onReconnectionAttempt();

    const attemptReconnect = async () => {
      updateState({
        reconnectAttempt: state.reconnectAttempt + 1,
        lastReconnectAttempt: Date.now(),
      });

      try {
        await new Promise<void>((resolve) => {
          reconnectTimerRef.current = setTimeout(() => {
            resolve();
          }, state.reconnectDelay);
        });

        onReconnectionSuccess();
      } catch (error) {
        onReconnectionFailure(error instanceof Error ? error.message : 'Unknown error');

        const delay = Math.min(
          state.reconnectDelay * Math.pow(2, state.reconnectAttempt),
          state.reconnectMaxDelay
        );

        reconnectTimerRef.current = setTimeout(() => {
          attemptReconnect();
        }, delay);
      }
    };

    attemptReconnect();
  }, [
    state.isReconnecting,
    state.reconnectAttempt,
    state.maxReconnectAttempts,
    state.reconnectDelay,
    state.reconnectMaxDelay,
    onReconnectionAttempt,
    onReconnectionSuccess,
    onReconnectionFailure,
    updateState,
  ]);

  const stopReconnection = useCallback(() => {
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    setState((prev) => ({ ...prev, isReconnecting: false }));
  }, []);

  const reset = useCallback(() => {
    stopReconnection();
    historyRef.current = [];
    setState(initialState);
  }, [stopReconnection]);

  const value: ReconnectionManagerContextValue = {
    state,
    startReconnection,
    stopReconnection,
    reset,
    onReconnectionAttempt,
    onReconnectionSuccess,
    onReconnectionFailure,
    setMaxReconnectAttempts,
    setReconnectDelay,
    setReconnectBackoff,
    setReconnectMaxDelay,
    getAttemptCount,
    getIsReconnecting,
    getLastReconnectionTime,
    getAverageReconnectTime,
    getReconnectionHistory,
    clearHistory,
    clearFailures,
  };

  return (
    <ReconnectionManagerContext.Provider value={value}>
      {children}
    </ReconnectionManagerContext.Provider>
  );
}

export function useReconnectionManager(): ReconnectionManagerContextValue {
  const context = useContext(ReconnectionManagerContext);
  if (!context) {
    throw new Error('useReconnectionManager must be used within a ReconnectionManagerProvider');
  }
  return context;
}

export { ReconnectionManagerContext };
