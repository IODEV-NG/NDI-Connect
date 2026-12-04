import React from "react";

interface KeepAwakeProviderProps {
  children: React.ReactNode;
}

export function KeepAwakeProvider({ children }: KeepAwakeProviderProps) {
  return <>{children}</>;
}

export function useKeepAwake() {
  return {
    enable: async () => {},
    disable: () => {},
    isEnabled: false,
  };
}