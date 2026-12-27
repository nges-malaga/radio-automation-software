import React, { Suspense, lazy } from "react";
import ReactDOM from "react-dom/client";
import { installMenuFit } from "./fitMenus";
import { installLinuxSelect } from "./linuxSelect";
import { fitToScreen, toolKind } from "./bridge";
import "./styles.css";
import "./theme-light.css";
import { uiStateRestore, uiStateSave } from "./api";
import { IS_WEB } from "./platform";
import { IS_LINUX, getSettings } from "./api";
import { setMediaTypes } from "./mediaTypes";
import { applyAppearance } from "./appearance";

// Linux (quiosco, VPS): la letra va en la app; la del sistema puede no tener negrita y sale borrosa.
if (IS_LINUX) {
  document.documentElement.classList.add("linux");
  void import("@fontsource-variable/inter/wght.css");
  if (!IS_WEB) installLinuxSelect();
}

// Ventanas secundarias (biblioteca…): los tipos de medio de los ajustes.
if (!IS_WEB)
  void getSettings()
    .then((s) => {
      setMediaTypes(s.mediaTypes);
      applyAppearance(s); // tema y contraste también en las ventanas secundarias
    })
    .catch(() => undefined);

const kind = toolKind();
// Cada ventana carga solo su código (antes todas cargaban el programa entero).
const App = lazy(() => import("./App"));
const SettingsWindow = lazy(() => import("./SettingsWindow").then((m) => ({ default: m.SettingsWindow })));
const MixerWindow = lazy(() => import("./MixerWindow").then((m) => ({ default: m.MixerWindow })));
const LibraryWindow = lazy(() => import("./LibraryWindow").then((m) => ({ default: m.LibraryWindow })));
const VideoOutWindow = lazy(() => import("./VideoOutWindow").then((m) => ({ default: m.VideoOutWindow })));
const ChatWindow = lazy(() => import("./ChatWindow").then((m) => ({ default: m.ChatWindow })));
const AiWindow = lazy(() => import("./AiWindow").then((m) => ({ default: m.AiWindow })));
const LiveCheckWindow = lazy(() => import("./LiveCheckWindow").then((m) => ({ default: m.LiveCheckWindow })));
// Sin el menu contextual del navegador (Atrás, Actualizar, Imprimir...): la
// aplicacion pone los suyos. En los campos de texto se deja (copiar/pegar).
window.addEventListener("contextmenu", (e) => {
  const t = e.target as HTMLElement | null;
  if (t?.closest("input, textarea, [contenteditable='true']")) return;
  e.preventDefault();
});
// En pantallas pequeñas la ventana principal se maximiza para que quepa todo.
if (!kind) void fitToScreen(undefined, true);

// Ventana principal: tras importar una copia se recupera el estado de la
// interfaz (antes de pintar); después se guarda para las próximas copias.
const ready = !kind && !IS_WEB ? uiStateRestore().finally(() => {
  void uiStateSave();
  window.setInterval(() => void uiStateSave(), 10 * 60 * 1000);
}) : Promise.resolve();

void ready.then(() => ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode><Suspense fallback={null}>{kind === "settings" ? <SettingsWindow /> : kind === "mixer" ? <MixerWindow /> : kind === "library" ? <LibraryWindow /> : kind === "videoout" ? <VideoOutWindow /> : kind === "videomon" ? <VideoOutWindow monitor /> : kind === "videonp" ? <VideoOutWindow programOnly /> : kind === "chat" ? <ChatWindow /> : kind === "ai" ? <AiWindow /> : kind === "livecheck" ? <LiveCheckWindow /> : <App />}</Suspense></React.StrictMode>,
));

installMenuFit();
