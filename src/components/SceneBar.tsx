import { useEffect, useState } from "react";
import type { ConsoleScene, TalkScene } from "../types";
import { Help } from "./Help";

const HELP = [
  "Una escena recuerda el volumen (fader) y el MUTE de los canales del Recall Scope. Puedes crear las que quieras.",
  "Elige una en la lista y pulsa RECALL para llamarla: la consola pasa a esos niveles con fundido.",
  "También puede poner un preset en los efectos de cualquier canal o bus: se elige dentro de cada efecto, en «Escenas».",
  "Lo que muevas se guarda solo en la escena activa, salvo que esté protegida.",
  "HABLAR OFF y HABLAR ON son las del botón HABLAR: al pulsarlo se pasa de una a otra. HABLAR ON siempre abre sus micros. MANUAL deshabilita el botón: la mezcla se lleva a mano.",
];

/** Lista de escenas de la consola y botón de llamada (RECALL). */
export function SceneBar({
  scenes,
  scene,
  onRecall,
  onNew,
}: {
  scenes: ConsoleScene[];
  scene: TalkScene;
  onRecall: (id: TalkScene) => void;
  /** Guardar la mezcla actual como escena nueva */
  onNew?: (name: string) => void;
}) {
  const [sel, setSel] = useState(scene);
  const [name, setName] = useState<string | null>(null);
  // Al cambiar la activa (HABLAR, otra ventana, una acción), la lista la sigue.
  useEffect(() => setSel(scene), [scene]);
  const chosen = scenes.find((x) => x.id === sel) ?? scenes.find((x) => x.id === scene);
  const same = chosen?.id === scene;
  const save = () => {
    const n = (name ?? "").trim();
    if (n) onNew?.(n);
    setName(null);
  };
  return (
    <span className="scene-bar" role="group" aria-label="Escenas de la consola">
      <span className="scene-label">
        ESCENA <Help>{HELP}</Help>
      </span>
      {name === null ? (
        <>
          <select
            className={`scene-sel ${same ? "active" : ""} ${scene === "on" ? "talk" : ""}`}
            aria-label="Escena"
            title={`Escena activa: ${scenes.find((x) => x.id === scene)?.name ?? ""}`}
            value={chosen?.id ?? ""}
            onChange={(e) => setSel(e.target.value)}
          >
            {scenes.map((x) => (
              <option key={x.id} value={x.id}>
                {x.id === scene ? "● " : ""}
                {x.name}
                {x.protect ? " (protegida)" : ""}
              </option>
            ))}
          </select>
          <button
            type="button"
            className={`scene-recall ${same ? "" : "ready"}`}
            disabled={!chosen || (same && !chosen.protect)}
            title={same ? (chosen?.protect ? "Volver a los niveles guardados" : "Es la escena activa") : `Llamar a la escena «${chosen?.name}»`}
            onClick={() => chosen && onRecall(chosen.id)}
          >
            RECALL
          </button>
          {onNew && (
            <button type="button" className="scene-new" title="Guardar la mezcla actual como escena nueva" aria-label="Nueva escena" onClick={() => setName("")}>
              +
            </button>
          )}
        </>
      ) : (
        <>
          <input
            className="scene-name"
            autoFocus
            maxLength={40}
            value={name}
            placeholder="Nombre de la escena"
            aria-label="Nombre de la escena nueva"
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") save();
              if (e.key === "Escape") setName(null);
            }}
          />
          <button type="button" className="scene-recall ready" disabled={!name.trim()} onClick={save}>
            STORE
          </button>
          <button type="button" className="scene-new" aria-label="Cancelar" title="Cancelar" onClick={() => setName(null)}>
            ✕
          </button>
        </>
      )}
    </span>
  );
}

/** Gestión de escenas (Ajustes): crear, renombrar, proteger y borrar. */
export function SceneManager({ scenes, scene, act }: { scenes: ConsoleScene[]; scene: TalkScene; act: (what: string, ...a: unknown[]) => void }) {
  return (
    <div className="scene-list">
      {scenes.map((x) => {
        const fixed = x.id === "off" || x.id === "on";
        const on = x.id === scene;
        return (
          <div key={x.id} className={`scene-row ${on ? "on" : ""}`}>
            <button type="button" className={`scene-recall ${on ? "" : "ready"}`} disabled={on && !x.protect} title={`Llamar a la escena «${x.name}»`} onClick={() => act("scene", x.id)}>
              {on ? "ACTIVA" : "RECALL"}
            </button>
            {fixed ? (
              <span className="scene-row-name">{x.name}</span>
            ) : (
              <input
                key={x.name}
                className="scene-row-name"
                aria-label="Nombre de la escena"
                maxLength={40}
                defaultValue={x.name}
                onBlur={(e) => {
                  const n = e.target.value.trim();
                  if (n && n !== x.name) act("scene-rename", x.id, n);
                  else e.target.value = x.name;
                }}
                onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
              />
            )}
            <label className="scene-protect">
              <input type="checkbox" checked={!!x.protect} onChange={(e) => act("scene-protect", x.id, e.target.checked)} /> Protegida
            </label>
            <button
              type="button"
              className="scene-new"
              disabled={fixed || on || x.id === "manual"}
              aria-label={`Borrar ${x.name}`}
              title={fixed || x.id === "manual" ? "Es del botón HABLAR: no se puede borrar" : on ? "Es la activa: llama antes a otra" : "Borrar la escena"}
              onClick={() => act("scene-delete", x.id)}
            >
              ✕
            </button>
          </div>
        );
      })}
      <button type="button" className="btn btn-sm" onClick={() => act("scene-new", `Escena ${scenes.length + 1}`)}>
        + Nueva escena con la mezcla actual
      </button>
    </div>
  );
}
