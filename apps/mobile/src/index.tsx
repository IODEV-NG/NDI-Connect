import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";
import { ThemeProvider } from "./hooks/ThemeProvider";
import { AssetManagerProvider } from "./services/AssetManagerProvider";
import { StreamManagerProvider } from "./services/StreamManagerProvider";

const rootEl = document.getElementById("root");

if (!rootEl) {
  throw new Error("Root element #root not found");
}

ReactDOM.createRoot(rootEl).render(
  <React.StrictMode>
    <ThemeProvider>
      <AssetManagerProvider>
        <StreamManagerProvider>
          <App />
        </StreamManagerProvider>
      </AssetManagerProvider>
    </ThemeProvider>
  </React.StrictMode>
);