import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Help } from "./Help";

const TEXT: Record<string, string> = {
  nocard: "No se ha encontrado una tarjeta NVIDIA: se usará el procesador.",
  waiting: "Se descargará la primera vez que la IA tenga que escuchar algo.",
  downloading: "Descargando (~457 MB). Mientras tanto se usa el procesador.",
  ready: "Instalado. Se usará en la próxima transcripción.",
  working: "Funcionando: la última transcripción se hizo en la gráfica.",
};

/** Transcripción (Whisper) en la tarjeta NVIDIA, con vuelta sola al procesador. */
export default function WhisperGpuField({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  const [[state, detail], setStatus] = useState<[string, string]>(["", ""]);
  useEffect(() => {
    if (!value) return;
    const read = () => void invoke<[string, string]>("whisper_gpu_status").then(setStatus).catch(() => undefined);
    read();
    const t = window.setInterval(read, 5000);
    return () => window.clearInterval(t);
  }, [value]);
  return (
    <>
      <label className="check-field">
        <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} />
        Transcribir con la tarjeta gráfica (NVIDIA){" "}
        <Help>
          Whisper reconoce la voz en la gráfica y deja libre el procesador. Solo actúa si la IA está activada y tiene algo que
          escuchar. La primera vez descarga unos 457 MB (algo más de 1 GB en disco). Si falla, sigue con el procesador.
        </Help>
      </label>
      {value && state === "failed" && (
        <p className="hint update-error">
          No funcionó en la gráfica y se usa el procesador ({detail}). Para reintentarlo, reinicia OmniCaster.
        </p>
      )}
      {value && TEXT[state] && <p className="hint">{TEXT[state]}</p>}
    </>
  );
}
