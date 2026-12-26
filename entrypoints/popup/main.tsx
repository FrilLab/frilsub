import React from "react";
import ReactDOM from "react-dom/client";
import { getUiLanguage, initializeUiLocale } from "../../lib/ui-locale";
import App from "./App";
import "./style.css";

const root = document.getElementById("root");
if (!root) throw new Error("Popup root element is missing");
void initializeUiLocale().then(() => {
  document.documentElement.lang = getUiLanguage();
  ReactDOM.createRoot(root).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
});
