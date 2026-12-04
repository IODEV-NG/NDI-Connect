import {
  createContext,
  useContext,
  useCallback,
  useReducer,
  type ReactNode,
} from 'react';

export type SharedConnectionStatus =
  | 'idle'
  | 'connecting'
  | 'paired'
  | 'connected'
  | 'sending'
  | 'receiving'
  | 'stopped'
  | 'error';

export interface SharedSession {
  id: string | null;
  peerId: string | null;
  peerName: string | null;
  connectedAt: number | null;
  disconnectedAt: number | null;
}

export interface SharedState {
  status: SharedConnectionStatus;
  session: SharedSession;
  pairingCode: string | null;
  isPaired: boolean;
  isConnected: boolean;
  isSending: boolean;
  isReceiving: boolean;
  isStopped: boolean;
  error: string | null;
}

export interface SharedStateContextValue {
  state: SharedState;
  setStatus: (status: SharedConnectionStatus) => void;
  getStatus: () => SharedConnectionStatus;
  setError: (error: string | null) => void;
  getError: () => string | null;
  setSession: (session: SharedSession) => void;
  getSession: () => SharedSession;
  setPairingCode: (code: string | null) => void;
  getPairingCode: () => string | null;
  setIsPaired: (value: boolean) => void;
  getIsPaired: () => boolean;
  setIsConnected: (value: boolean) => void;
  getIsConnected: () => boolean;
  setIsSending: (value: boolean) => void;
  getIsSending: () => boolean;
  setIsReceiving: (value: boolean) => void;
  getIsReceiving: () => boolean;
  setIsStopped: (value: boolean) => void;
  getIsStopped: () => boolean;
  startPairing: () => void;
  completePairing: () => void;
  startTransmitting: () => void;
  stopTransmitting: () => void;
  disconnect: () => void;
  reset: () => void;
}

type SharedStateAction =
  | { type: 'setStatus'; status: SharedConnectionStatus }
  | { type: 'setSession'; session: SharedSession }
  | { type: 'setPairingCode'; code: string | null }
  | { type: 'setPaired' }
  | { type: 'setUnpaired' }
  | { type: 'setConnected' }
  | { type: 'setDisconnected' }
  | { type: 'setSending' }
  | { type: 'setReceiving' }
  | { type: 'setStopped' }
  | { type: 'setError'; error: string | null }
  | { type: 'reset' };

const initialState: SharedState = {
  status: 'idle',
  session: { id: null, peerId: null, peerName: null, connectedAt: null, disconnectedAt: null },
  pairingCode: null,
  isPaired: false,
  isConnected: false,
  isSending: false,
  isReceiving: false,
  isStopped: true,
  error: null,
};

function sharedStateReducer(state: SharedState, action: SharedStateAction): SharedState {
  switch (action.type) {
    case 'setStatus': {
      return { ...state, status: action.status };
    }
    case 'setSession': {
      return { ...state, session: action.session };
    }
    case 'setPairingCode': {
      return { ...state, pairingCode: action.code };
    }
    case 'setPaired': {
      return { ...state, isPaired: true, status: state.status === 'idle' ? 'paired' : state.status };
    }
    case 'setUnpaired': {
      return { ...state, isPaired: false, status: 'idle' };
    }
    case 'setConnected': {
      return { ...state, isConnected: true, isStopped: false, status: 'connected' };
    }
    case 'setDisconnected': {
      return { ...state, isConnected: false, isPaired: false, status: 'idle' };
    }
    case 'setSending': {
      return { ...state, isSending: true, isReceiving: false, isStopped: false, status: 'sending' };
    }
    case 'setReceiving': {
      return { ...state, isReceiving: true, isSending: false, isStopped: false, status: 'receiving' };
    }
    case 'setStopped': {
      return { ...state, isSending: false, isReceiving: false, isStopped: true, status: 'stopped' };
    }
    case 'setError': {
      return { ...state, error: action.error, status: 'error' };
    }
    case 'reset': {
      return initialState;
    }
    default: {
      return state;
    }
  }
}

export interface SharedStateProviderProps {
  children: ReactNode;
}

const SharedStateContext = createContext<SharedStateContextValue | null>(null);

export function SharedStateProvider({ children }: SharedStateProviderProps) {
  const [state, dispatch] = useReducer(sharedStateReducer, initialState);

  const setStatus = useCallback((status: SharedConnectionStatus) => {
    dispatch({ type: 'setStatus', status });
  }, []);

  const getStatus = useCallback(() => state.status, [state.status]);

  const setError = useCallback((error: string | null) => {
    dispatch({ type: 'setError', error });
  }, []);

  const getError = useCallback(() => state.error, [state.error]);

  const setSession = useCallback((session: SharedSession) => {
    dispatch({ type: 'setSession', session });
  }, []);

  const getSession = useCallback(() => state.session, [state.session]);

  const setPairingCode = useCallback((code: string | null) => {
    dispatch({ type: 'setPairingCode', code });
  }, []);

  const getPairingCode = useCallback(() => state.pairingCode, [state.pairingCode]);

  const setIsPaired = useCallback((value: boolean) => {
    dispatch({ type: value ? 'setPaired' : 'setUnpaired' });
  }, []);

  const getIsPaired = useCallback(() => state.isPaired, [state.isPaired]);

  const setIsConnected = useCallback((value: boolean) => {
    dispatch({ type: value ? 'setConnected' : 'setDisconnected' });
  }, []);

  const getIsConnected = useCallback(() => state.isConnected, [state.isConnected]);

  const setIsSending = useCallback((value: boolean) => {
    dispatch({ type: value ? 'setSending' : 'setStopped' });
  }, []);

  const getIsSending = useCallback(() => state.isSending, [state.isSending]);

  const setIsReceiving = useCallback((value: boolean) => {
    dispatch({ type: value ? 'setReceiving' : 'setStopped' });
  }, []);

  const getIsReceiving = useCallback(() => state.isReceiving, [state.isReceiving]);

  const setIsStopped = useCallback((value: boolean) => {
    dispatch({ type: value ? 'setStopped' : 'setConnected' });
  }, []);

  const getIsStopped = useCallback(() => state.isStopped, [state.isStopped]);

  const startPairing = useCallback(() => {
    dispatch({ type: 'setPaired' });
  }, []);

  const completePairing = useCallback(() => {
    dispatch({ type: 'setConnected' });
  }, []);

  const startTransmitting = useCallback(() => {
    dispatch({ type: 'setSending' });
  }, []);

  const stopTransmitting = useCallback(() => {
    dispatch({ type: 'setStopped' });
  }, []);

  const disconnect = useCallback(() => {
    dispatch({ type: 'setDisconnected' });
  }, []);

  const reset = useCallback(() => {
    dispatch({ type: 'reset' });
  }, []);

  const value: SharedStateContextValue = {
    state,
    setStatus,
    getStatus,
    setError,
    getError,
    setSession,
    getSession,
    setPairingCode,
    getPairingCode,
    setIsPaired,
    getIsPaired,
    setIsConnected,
    getIsConnected,
    setIsSending,
    getIsSending,
    setIsReceiving,
    getIsReceiving,
    setIsStopped,
    getIsStopped,
    startPairing,
    completePairing,
    startTransmitting,
    stopTransmitting,
    disconnect,
    reset,
  };

  return (
    <SharedStateContext.Provider value={value}>
      {children}
    </SharedStateContext.Provider>
  );
}

export function useSharedState(): SharedStateContextValue {
  const context = useContext(SharedStateContext);
  if (!context) {
    throw new Error('useSharedState must be used within a SharedStateProvider');
  }
  return context;
}

export { SharedStateContext };
