import { createContext, useContext, useState, useCallback, useMemo } from 'react';

export interface ThemeProviderProps {
  children: React.ReactNode;
}

export type ThemeMode = 'light' | 'dark' | 'system';

interface ThemeState {
  mode: ThemeMode;
  resolvedTheme: 'light' | 'dark';
}

const initialState: ThemeState = {
  mode: 'system',
  resolvedTheme: 'light',
};

const ThemeContext = createContext<{
  state: ThemeState;
  setMode: (mode: ThemeMode) => void;
  resolvedTheme: 'light' | 'dark';
} | null>(null);

export function ThemeProvider({ children }: ThemeProviderProps) {
  const [state, setState] = useState<ThemeState>(initialState);

  const resolvedTheme = state.mode === 'system' ? 'light' : state.mode;

  const setMode = useCallback((mode: ThemeMode) => {
    setState((prev) => ({ ...prev, mode }));
  }, []);

  const value = useMemo(
    () => ({
      state,
      setMode,
      resolvedTheme,
    }),
    [state.mode, resolvedTheme]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return context;
}
