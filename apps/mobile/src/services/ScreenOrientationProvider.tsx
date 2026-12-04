import React from "react";

interface ScreenOrientationProviderProps {
  children: React.ReactNode;
}

export function ScreenOrientationProvider({ children }: ScreenOrientationProviderProps) {
  return <>{children}</>;
}

export function useScreenOrientation() {
  return {
    lock: () => Promise.resolve(),
    unlock: () => {},
    onChange: () => {},
    isLocked: false,
  };
}