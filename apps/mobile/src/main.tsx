import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";
import { ThemeProvider } from "./hooks/ThemeProvider";
import { AssetManagerProvider } from "./services/AssetManagerProvider";
import { StreamManagerProvider } from "./services/StreamManagerProvider";
import { SignalingClientProvider } from "./services/SignalingClientProvider";

const root = document.getElementById("root");

if (!root) {
  throw new Error("Root element not found");
}

ReactDOM.createRoot(root).render(
  <React.StrictMode>
    <ThemeProvider>
      <AssetManagerProvider>
        <StreamManagerProvider>
          <SignalingClientProvider>
            <App />
          </SignalingClientProvider>
        </StreamManagerProvider>
      </AssetManagerProvider>
    </ThemeProvider>
  </React.StrictMode>
);