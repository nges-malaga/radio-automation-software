import React from "react";
import ReactDOM from "react-dom/client";
import { installMenuFit } from "../fitMenus";
import { MandoApp } from "./MandoApp";
import "../styles.css";
import "../theme-light.css";
import "./mando.css";

// Sin menú contextual del navegador ni zoom con dos dedos (es una mesa, no una web).
window.addEventListener("contextmenu", (e) => {
  const t = e.target as HTMLElement | null;
  if (!t?.closest("input, textarea")) e.preventDefault();
});
document.addEventListener("gesturestart", (e) => e.preventDefault());

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <MandoApp />
  </React.StrictMode>,
);

installMenuFit();
