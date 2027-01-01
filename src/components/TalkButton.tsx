import { useEffect, useState } from "react";
import { IconMic } from "../icons";

/** Botón HABLAR: abre los micros y baja la música (Ajustes › Botón HABLAR. Con clic derecho se abren). */
export function TalkButton({ on, onToggle, title, disabled, onSettings }: { on: boolean; onToggle: (on: boolean) => void; title?: string; disabled?: boolean; onSettings?: () => void }) {
  const [wait, setWait] = useState(false);
  useEffect(() => setWait(false), [on]);
  const more = onSettings ? ". Clic derecho: sus ajustes" : "";
  const button = (
    <button
      type="button"
      className={`mando-talk ${on ? "on" : ""} ${wait ? "wait" : ""}`}
      aria-pressed={on}
      disabled={disabled}
      title={(disabled ? "HABLAR está deshabilitado: actívalo con el interruptor de al lado" : title ?? (on ? "Cerrar los micrófonos y subir la música" : "Abrir los micrófonos y bajar la música")) + more}
      onClick={() => {
        setWait(true);
        onToggle(!on);
        window.setTimeout(() => setWait(false), 4000);
      }}
    >
      <IconMic size={22} />
      {on ? "AL AIRE · CERRAR" : "HABLAR"}
    </button>
  );
  // El clic derecho se recoge fuera: un botón deshabilitado no lo recibe.
  return onSettings ? (
    <span className="talk-wrap" onContextMenu={(e) => { e.preventDefault(); onSettings(); }}>
      {button}
    </span>
  ) : (
    button
  );
}

/**
 * Interruptor de HABLAR. Deshabilitado = escena MANUAL: la mezcla se lleva a
 * mano y ni el botón ni el pulsador externo hacen nada. Al habilitarlo se
 * vuelve a la escena HABLAR OFF.
 */
export function TalkEnable({ scene, onRecall }: { scene: string; onRecall: (scene: string) => void }) {
  const on = scene !== "manual";
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      className={`talk-enable ${on ? "switch-on" : ""}`}
      disabled={scene === "on"}
      title={scene === "on" ? "Cierra HABLAR antes de deshabilitarlo" : on ? "Deshabilitar HABLAR y llevar la mezcla a mano (escena MANUAL)" : "Habilitar HABLAR (escena HABLAR OFF)"}
      onClick={() => onRecall(on ? "manual" : "off")}
    >
      <span>{on ? "HABILITADO" : "DESHABILITADO"}</span>
      <span className="switch-track">
        <span className="switch-knob" />
      </span>
    </button>
  );
}
