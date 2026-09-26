import React from "react";
import ReactDOM from "react-dom/client";
import "./design-system/fonts.css";
import "./design-system/tokens.css";
import App from "./App";
import "./styles.css";
import "./design-system/adapter.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
