import { createContext, useContext, useState, useMemo } from 'react';

interface AssetManagerState {
  assets: Record<string, string>;
}

const AssetManagerContext = createContext<AssetManagerState>({ assets: {} });

export function AssetManagerProvider({ children }: { children: React.ReactNode }) {
  const [assets] = useState<Record<string, string>>({});

  const value = useMemo(() => ({ assets }), [assets]);

  return (
    <AssetManagerContext.Provider value={value}>
      {children}
    </AssetManagerContext.Provider>
  );
}

export function useAssetManager() {
  return useContext(AssetManagerContext);
}
