import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles.css";

console.log("[renderer] entry executed");

const container = document.getElementById("root");

if (!container) {
  throw new Error("Root element #root not found");
}

createRoot(container).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

console.log("[renderer] react root rendered");
