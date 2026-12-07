import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { IS_LINUX } from "../api";

/**
 * Botones de ventana propios (la barra de Windows esta oculta): minimizar,
 * maximizar/restaurar y cerrar, al estilo de las apps de Windows 11.
 * En la ventana principal la X minimiza (no se puede cerrar la emisora por
 * descuido); se cierra de verdad desde Ajustes › Mantenimiento.
 * En Linux (quiosco, sin barra de tareas) una ventana minimizada no se puede
 * recuperar: la principal no lleva botones y las demás solo cerrar/maximizar.
 */
export function WindowControls() {
  const [maximized, setMaximized] = useState(false);
  const [full, setFull] = useState(false);
  // En la principal la X no cierra la emisora: la manda a la barra de tareas.
  const isMain = (() => {
    try {
      return getCurrentWindow().label === "main";
    } catch {
      return false;
    }
  })();

  useEffect(() => {
    let off: (() => void) | undefined;
    let alive = true;
    try {
      const win = getCurrentWindow();
      const sync = () => {
        void win
          .isMaximized()
          .then((m) => alive && setMaximized(m))
          .catch(() => undefined);
        void win
          .isFullscreen()
          .then((f) => alive && setFull(f))
          .catch(() => undefined);
      };
      sync();
      void win
        .onResized(sync)
        .then((fn) => {
          if (alive) off = fn;
          else fn();
        })
        .catch(() => undefined);
    } catch {
      /* fuera de Tauri (navegador) */
    }
    return () => {
      alive = false;
      off?.();
    };
  }, []);

  const act =
    (fn: (w: ReturnType<typeof getCurrentWindow>) => Promise<void>) => () => {
      try {
        void fn(getCurrentWindow()).catch(() => undefined);
      } catch {
        /* fuera de Tauri */
      }
    };

  // Pantalla completa (también con F11): solo la ventana principal.
  const toggleFull = () => {
    try {
      const w = getCurrentWindow();
      void w
        .isFullscreen()
        .then((f) => w.setFullscreen(!f).then(() => setFull(!f)))
        .catch(() => undefined);
    } catch {
      /* fuera de Tauri */
    }
  };
  useEffect(() => {
    if (!isMain) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "F11") {
        e.preventDefault();
        toggleFull();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isMain]);

  if (IS_LINUX && isMain) return null;

  return (
    <div className="win-controls">
      {isMain && (
        <button
          type="button"
          className="win-btn"
          title={full ? "Salir de pantalla completa (F11)" : "Pantalla completa (F11)"}
          aria-label={full ? "Salir de pantalla completa" : "Pantalla completa"}
          onClick={toggleFull}
        >
          <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.1">
            {full ? <path d="M4 0.5v3.5H0.5M8 0.5v3.5h3.5M4 11.5V8H0.5M8 11.5V8h3.5" /> : <path d="M0.5 4V0.5H4M11.5 4V0.5H8M0.5 8v3.5H4M11.5 8v3.5H8" />}
          </svg>
        </button>
      )}
      {!IS_LINUX && (
        <button
          type="button"
          className="win-btn"
          title="Minimizar"
          aria-label="Minimizar"
          onClick={act((w) => w.minimize())}
        >
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <path d="M0 5h10" stroke="currentColor" strokeWidth="1" />
          </svg>
        </button>
      )}
      <button
        type="button"
        className="win-btn"
        title={maximized ? "Restaurar" : "Maximizar"}
        aria-label={maximized ? "Restaurar" : "Maximizar"}
        onClick={act((w) => w.toggleMaximize())}
      >
        {maximized ? (
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <path
              d="M2.5 0.5h7v7M0.5 2.5h7v7h-7z"
              fill="none"
              stroke="currentColor"
              strokeWidth="1"
            />
          </svg>
        ) : (
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <rect
              x="0.5"
              y="0.5"
              width="9"
              height="9"
              fill="none"
              stroke="currentColor"
              strokeWidth="1"
            />
          </svg>
        )}
      </button>
      <button
        type="button"
        className="win-btn win-close"
        title={
          isMain
            ? "Ocultar en la barra de tareas (para cerrar OmniCaster: Ajustes › Mantenimiento)"
            : "Cerrar"
        }
        aria-label={isMain ? "Ocultar en la barra de tareas" : "Cerrar"}
        onClick={act((w) => w.close())}
      >
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path
            d="M0 0l10 10M10 0L0 10"
            stroke="currentColor"
            strokeWidth="1"
          />
        </svg>
      </button>
    </div>
  );
}
