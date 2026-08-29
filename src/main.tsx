import React from "react";
import ReactDOM from "react-dom/client";
import App, { RecorderIndicator } from "./App";
import CaptureSelectorWindow from "./CaptureSelectorWindow";
import "./App.css";

const query = new URLSearchParams(window.location.search);
const Root = query.has("recordingIndicator")
  ? RecorderIndicator
  : query.has("captureSelector")
    ? CaptureSelectorWindow
    : App;

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>,
);
