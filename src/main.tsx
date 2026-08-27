import React from "react";
import ReactDOM from "react-dom/client";
import App, { RecorderIndicator } from "./App";
import "./App.css";

const Root = new URLSearchParams(window.location.search).has("recordingIndicator") ? RecorderIndicator : App;

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>,
);
