import { useEffect, useState } from "react";
import { IconMic } from "../icons";

/** Botón HABLAR: abre los micros y baja la música (Ajustes › Control desde el móvil › Botón HABLAR). */
export function TalkButton({ on, onToggle, title }: { on: boolean; onToggle: (on: boolean) => void; title?: string }) {
  const [wait, setWait] = useState(false);
  useEffect(() => setWait(false), [on]);
  return (
    <button
      type="button"
      className={`mando-talk ${on ? "on" : ""} ${wait ? "wait" : ""}`}
      aria-pressed={on}
      title={title ?? (on ? "Cerrar los micrófonos y subir la música" : "Abrir los micrófonos y bajar la música")}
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
}
