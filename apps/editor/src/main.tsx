import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "@/App";
import { installFocusSource } from "@/lib/focus-source";
import { installFrameProbe } from "@/motion";
import "@/motion/motion.css";
import "./index.css";

// Playwright reads frame timing from `window.__delightFrameProbe`; it only
// watches frames while a test has started it.
installFrameProbe();

// Focus rings follow keyboard use, not every key pressed after a click.
installFocusSource();

const root = document.getElementById("root");
if (!root) throw new Error("Missing root element");
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
