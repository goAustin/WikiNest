import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./components/App";
import { LocaleProvider } from "./i18n";
import "./styles.css";

// Note: no StrictMode. The prototype's chat-pane width snap and streaming
// animation relied on stable single renders; double-invoke dev mode would
// reintroduce the re-render churn the design explicitly worked around.
ReactDOM.createRoot(document.getElementById("root")!).render(
  <LocaleProvider><App /></LocaleProvider>,
);
