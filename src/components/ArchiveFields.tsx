import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { BROADCAST_ARCHIVE_DEFAULT, type BroadcastArchive, type Settings } from "../types";
import { Help } from "./Help";

type Status = { active: boolean; folder: string; oldest: number; files: number };

/**
 * Archivo de emisión: grabación continua de lo que sale al aire, en archivos
 * de 30 min, para poder repetir una franja (Eventos › Repetición del archivo).
 */
export function ArchiveFields({ settings, onChange }: { settings: Settings; onChange: (s: Settings) => void }) {
  const a: BroadcastArchive = { ...BROADCAST_ARCHIVE_DEFAULT, ...(settings.broadcastArchive ?? {}) };
  const set = (patch: Partial<BroadcastArchive>) => onChange({ ...settings, broadcastArchive: { ...a, ...patch } });
  const [st, setSt] = useState<Status | null>(null);
  const key = JSON.stringify(a);
  useEffect(() => {
    let alive = true;
    const load = () =>
      void invoke<Status>("archive_status", { config: JSON.parse(key) })
        .then((x) => alive && setSt(x))
        .catch(() => undefined);
    load();
    const t = window.setInterval(load, 10_000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [key]);
  const mbHour = a.codec === "flac" ? 350 : Math.round((a.bitrateKbps * 3600) / 8 / 1000);
  const gb = ((mbHour * a.hours) / 1000).toFixed(1).replace(".", ",");
  const since = st?.oldest ? new Date(st.oldest) : null;
  return (
    <fieldset className="fieldset">
      <legend>Archivo de emisión</legend>
      <Help>
        Graba siempre lo que sale al aire en archivos de media hora cuadrados con el reloj (14:00, 14:30…) y apunta
        qué sonaba en cada momento: cada canción y cada sección de un programa, con su portada. Lo que pasa de las
        horas indicadas se borra solo. Para repetir una franja, crea un evento de audio con la fuente «Repetición del
        archivo de emisión»: al emitirse, se ve lo mismo que se vio en su momento.
      </Help>
      <label className="check-row">
        <input type="checkbox" checked={a.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
        <span>Grabar todo lo que sale al aire</span>
      </label>
      {a.enabled && (
        <>
          <div className="grid2">
            <label className="field">
              <span className="field-label">Conservar</span>
              <select value={a.hours} onChange={(e) => set({ hours: Number(e.target.value) })}>
                {[6, 12, 24, 48, 72, 168, 336, 720].map((h) => (
                  <option key={h} value={h}>
                    {h < 48 ? `${h} horas` : h === 168 ? "1 semana" : h === 336 ? "2 semanas" : h === 720 ? "30 días" : `${h / 24} días`}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field-label">
                Formato <Help>AAC ocupa poco y suena muy bien a 192 kbps; FLAC es sin pérdida pero ocupa unas 6 veces más.</Help>
              </span>
              <select
                value={a.codec === "flac" ? "flac" : String(a.bitrateKbps)}
                onChange={(e) => (e.target.value === "flac" ? set({ codec: "flac" }) : set({ codec: "aac", bitrateKbps: Number(e.target.value) }))}
              >
                <option value="128">AAC 128 kbps</option>
                <option value="192">AAC 192 kbps</option>
                <option value="256">AAC 256 kbps</option>
                <option value="flac">FLAC (sin pérdida)</option>
              </select>
            </label>
          </div>
          <label className="field">
            <span className="field-label">
              Carpeta <Help>Vacía: «Archivo de emisión» dentro de la carpeta de música.</Help>
            </span>
            <input type="text" value={a.folder} placeholder={st?.folder || "Archivo de emisión (en la carpeta de música)"} onChange={(e) => set({ folder: e.target.value })} />
          </label>
          <p className="hint" role="status">
            {st?.active ? "Grabando" : "Arrancando…"}
            {since ? ` · guardado desde el ${since.toLocaleDateString()} a las ${since.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} (${st?.files} archivos)` : ""}
            {` · ocupará unos ${gb} GB`}
          </p>
        </>
      )}
    </fieldset>
  );
}
