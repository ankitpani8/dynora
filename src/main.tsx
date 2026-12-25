import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Capacitor } from "@capacitor/core";
import App from "./App";
import "./styles.css";

// One-time carry-over of this device's small preferences from the app's earlier name.
try {
  for (const k of Object.keys(localStorage)) {
    if (k.startsWith("kosh:") && localStorage.getItem("dynora:" + k.slice(5)) === null) localStorage.setItem("dynora:" + k.slice(5), localStorage.getItem(k)!);
  }
} catch { /* storage unavailable */ }

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Offline support on the web. The Android app ships its files inside the APK, so it doesn't need one.
if (!Capacitor.isNativePlatform() && "serviceWorker" in navigator) {
  import("virtual:pwa-register").then(({ registerSW }) => registerSW({ immediate: true })).catch(() => {});
}
