import React, { useState } from "react";
import ReactDOM from "react-dom/client";
import App from "../../mobile/src/App";
import "../../mobile/src/index.css";
import { ThemeProvider } from "../../mobile/src/hooks/ThemeProvider";
import { AssetManagerProvider } from "../../mobile/src/services/AssetManagerProvider";
import { StreamManagerProvider } from "../../mobile/src/services/StreamManagerProvider";
import { SignalingClientProvider } from "../../mobile/src/services/SignalingClientProvider";
import ConnectScreen from "./native/ConnectScreen";
import { STORAGE_KEY, loadDesktopAddress } from "./native/address";

// Same provider tree as apps/mobile/src/main.tsx. No service worker is registered:
// the native app loads its files from the APK, not from the desktop.
function Root() {
  const [ready, setReady] = useState(() => loadDesktopAddress() !== null);
  if (!ready) return <ConnectScreen onReady={() => setReady(true)} />;
  const changeDesktop = () => {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
    location.reload();
  };
  return (
    <>
      <ThemeProvider>
      <AssetManagerProvider>
        <StreamManagerProvider>
          <SignalingClientProvider>
            <App />
          </SignalingClientProvider>
        </StreamManagerProvider>
      </AssetManagerProvider>
      </ThemeProvider>
      {/* After the app on purpose: ConnectScreen.css selects it by the screen before it. */}
      <button type="button" className="phone-btn phone-btn--ghost change-desktop" onClick={changeDesktop}>
        Change desktop
      </button>
    </>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Root element not found");
ReactDOM.createRoot(root).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>
);
